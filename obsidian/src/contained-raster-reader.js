// @ts-check
// Desktop-only policy for ordinary existing local vaults, not a hostile-mount sandbox.
// Host must supply its known local Vault base and path from a verified existing TFile.
/**
 * @template F
 * @param {typeof import('node:fs').promises} fs @param {typeof import('node:path')} path
 * @param {typeof import('node:fs').constants} constants @param {string} basePath @param {(file: F) => string} pathForFile
 * @returns {((file: F, max: number, admitPayload?: ((bytes: number) => boolean) | null) => Promise<ArrayBuffer | null>) | null}
 */
export function createContainedRasterReader(fs,path,constants,basePath,pathForFile){
  const {O_RDONLY,O_NOFOLLOW,O_NONBLOCK}=constants;
  if(!Number.isInteger(O_NOFOLLOW)||!Number.isInteger(O_NONBLOCK))return null;
  /** @param {string} root @param {string} file */
  const below=(root,file)=>{
    const rel=path.relative(root,file);
    return rel&&rel!=='..'&&!rel.startsWith('..'+path.sep)&&!path.isAbsolute(rel);
  };
  /** @param {import('node:fs').Stats} a @param {import('node:fs').Stats} b */
  const same=(a,b)=>a.dev===b.dev&&a.ino===b.ino;
  return async (file,max,admitPayload)=>{
    /** @type {import('node:fs/promises').FileHandle | undefined} */
    let fd;
    try{
      if(!Number.isSafeInteger(max)||max<1)return null;
      const root=await fs.realpath(basePath);
      const target=pathForFile(file);
      if(!below(path.resolve(basePath),target))return null;
      const physical=await fs.realpath(target);
      if(!below(root,physical))return null;
      // Reject alias paths beneath the Vault root, including in-Vault symlinks.
      if(physical!==path.join(root,path.relative(path.resolve(basePath),target)))return null;
      const pre=await fs.lstat(physical);
      if(!pre.isFile()||pre.size>max)return null;
      fd=await fs.open(physical,O_RDONLY|O_NOFOLLOW|O_NONBLOCK);
      const opened=await fd.stat();
      if(!opened.isFile()||!same(pre,opened)||opened.size>max)return null;
      if(await fs.realpath(basePath)!==root||await fs.realpath(target)!==physical)return null;
      const checked=await fs.lstat(physical);
      if(!checked.isFile()||!same(checked,opened))return null;
      if(admitPayload){
        const latest=await fd.stat();
        if(!latest.isFile()||!same(latest,opened)||latest.size!==opened.size||latest.mtimeMs!==opened.mtimeMs)return null;
        if(!admitPayload(latest.size+1))return null;
      }
      const bytes=new Uint8Array(opened.size+1);
      let offset=0;
      while(offset<bytes.length){
        const {bytesRead}=await fd.read(bytes,offset,bytes.length-offset,offset);
        if(!bytesRead)break;
        offset+=bytesRead;
      }
      const final=await fd.stat();
      if(offset!==opened.size||final.size!==opened.size||final.mtimeMs!==opened.mtimeMs)return null;
      return bytes.slice(0,offset).buffer;
    }catch{return null}
    finally{await fd?.close().catch(()=>{})}
  };
}
