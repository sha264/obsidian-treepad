// @ts-check
// Only for an opt-in host resolver. No network, absolute paths, or external URLs.
const LIMIT=4*1024*1024;
/** @type {Readonly<Record<string, string>>} */
const TYPES={png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp'};
const MAX_EDGE=4096, MAX_PIXELS=8_000_000;
/** Backslash, colon, query, fragment, brackets, and the C0 controls and DEL. */
const forbidden=/** @param {string} path */ path=>{
  for(const character of path){
    const code=character.charCodeAt(0);
    if(code<0x20||code===0x7f||'\\:?#[]'.includes(character))return true;
  }
  return false;
};
/** @param {unknown} raw @returns {string | null} */
export function safeImagePath(raw){
  if(typeof raw!=='string'||raw.length>1024)return null;
  let path;
  try {path=decodeURIComponent(raw)} catch {return null}
  if(path.startsWith('./'))path=path.slice(2);
  if(!path||forbidden(path)||path.startsWith('/')||
     path.split('/').some(segment=>!segment||segment==='..'||segment==='.'))return null;
  return Object.hasOwn(TYPES,path.split('.').pop()?.toLowerCase()??'')?path:null;
}
/** @param {number} width @param {number} height */
function bounded(width,height) {
  return width>0&&height>0&&width<=MAX_EDGE&&height<=MAX_EDGE&&width*height<=MAX_PIXELS;
}
/** @param {Uint8Array} bytes @param {DataView} view */
function jpegDimensions(bytes,view) {
  if(bytes[0]!==255||bytes[1]!==216)return false;
  let offset=2, found=false;
  while(offset<bytes.length){
    if(bytes[offset++]!==255)return false;
    while(bytes[offset]===255)offset++;
    const marker=bytes[offset++];
    if(marker===218)return found; // entropy-coded scan starts, the decoder validates actual scan data
    if(marker===217||marker===216||offset+2>bytes.length)return false;
    const len=view.getUint16(offset);
    if(len<2||offset+len>bytes.length)return false;
    if((marker>=192&&marker<=207)&&![196,200,204].includes(marker)){
      if(found||![192,193,194].includes(marker)||len<8||
        !bounded(view.getUint16(offset+5),view.getUint16(offset+3)))return false;
      found=true;
    }
    offset+=len;
  }
  return false;
}
/** @param {Uint8Array} bytes @param {DataView} view @param {(offset: number, expected: number[]) => boolean} matches */
function webpDimensions(bytes,view,matches) {
  if(!matches(0,[82,73,70,70])||!matches(8,[87,69,66,80])||view.getUint32(4,true)+8!==bytes.length)return false;
  let offset=12, found=false;
  /** @type {[number, number] | null} */
  let canvas=null;
  while(offset+8<=bytes.length){
    const size=view.getUint32(offset+4,true), at=offset+8;
    if(size+(size%2)>bytes.length-at)return false;
    if(matches(offset,[65,78,73,77])||matches(offset,[65,78,77,70]))return false;
    if(matches(offset,[86,80,56,88])){
      if(offset!==12||size!==10||bytes[at]&2)return false;
      /** @param {number} i */
      const dim=i=>1+bytes[i]+256*bytes[i+1]+65536*bytes[i+2];
      canvas=[dim(at+4),dim(at+7)];
      if(!bounded(...canvas))return false;
    }
    const lossy=matches(offset,[86,80,56,32]), lossless=matches(offset,[86,80,56,76]);
    if(lossy||lossless){
      if(found)return false;
      /** @type {[number, number]} */
      let dim;
      if(lossy){
        if(size<10||bytes[at]&1||!matches(at+3,[157,1,42]))return false;
        dim=[view.getUint16(at+6,true)&16383,view.getUint16(at+8,true)&16383];
      }else{
        if(size<5||bytes[at]!==47)return false;
        const packed=view.getUint32(at+1,true);
        if(packed>>>29)return false;
        dim=[1+(packed&16383),1+((packed>>>14)&16383)];
      }
      if(!bounded(...dim)||(canvas&&canvas.some((value,i)=>value!==dim[i])))return false;
      found=true;
    }
    offset=at+size+(size%2);
  }
  return found&&offset===bytes.length;
}
/** @param {ArrayBuffer} buffer @param {string} extension @returns {Blob | null} */
export function rasterBlob(buffer,extension){
  const mime=Object.hasOwn(TYPES,extension)?TYPES[extension]:null;
  if(!mime||buffer.byteLength<12||buffer.byteLength>LIMIT)return null;
  const bytes=new Uint8Array(buffer);
  /** @param {number} offset @param {number[]} expected */
  const matches=(offset,expected)=>expected.every((v,i)=>bytes[offset+i]===v);
  const view=new DataView(buffer);
  if(mime==='image/jpeg')return jpegDimensions(bytes,view)?new Blob([buffer],{type:mime}):null;
  if(mime==='image/webp')return webpDimensions(bytes,view,matches)?new Blob([buffer],{type:mime}):null;
  if(buffer.byteLength<33||!matches(0,[137,80,78,71,13,10,26,10])||view.getUint32(8)!==13||
     !matches(12,[73,72,68,82]))return null;
  const width=view.getUint32(16),height=view.getUint32(20);
  if(!bounded(width,height))return null;
  // Bound frames before decode: reject APNG and malformed chunk lengths.
  for(let offset=8;offset+12<=view.byteLength;){
    if(matches(offset+4,[97,99,84,76]))return null;
    const length=view.getUint32(offset);
    if(length>view.byteLength-offset-12)return null;
    if(matches(offset+4,[73,69,78,68]))return length===0?new Blob([buffer],{type:mime}):null;
    offset+=length+12;
  }
  return null;
}
/**
 * @param {import('obsidian').App} app @param {import('obsidian').TFile | null} source @param {string} raw
 * @param {(file: unknown) => file is import('obsidian').TFile} isFile
 * @param {((file: import('obsidian').TFile, max: number) => Promise<ArrayBuffer | null>) | null} readContained
 * @param {((bytes: number) => boolean) | null} admit
 * @returns {Promise<Blob | null>}
 */
export async function readVaultImage(app,source,raw,isFile,readContained = null,admit = null){
  if(!readContained)return null; // Vault indexing alone is not a containment guarantee.
  const path=safeImagePath(raw);
  if(!path||!source||app.vault.getFileByPath(source.path)!==source)return null;
  const file=app.metadataCache.getFirstLinkpathDest(path,source.path);
  if(!isFile(file)||app.vault.getFileByPath(file.path)!==file||file.stat.size>LIMIT||
      !Object.hasOwn(TYPES,file.extension.toLowerCase()))return null;
  const stamp=file.stat.mtime, size=file.stat.size;
  if(!Number.isSafeInteger(size)||size<=0||(admit&&!admit(size)))return null;
  try {
    const data=await readContained(file,size);
    if(!data||app.vault.getFileByPath(source.path)!==source||app.vault.getFileByPath(file.path)!==file||file.stat.mtime!==stamp)return null;
    return rasterBlob(data,file.extension.toLowerCase());
  } catch {return null}
}
