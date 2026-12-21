import {build} from 'esbuild';
import {copyFile,mkdir,writeFile} from 'node:fs/promises';
import {basename,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {browserNotices} from './licenses.mjs';
import {copyPluginFonts,pluginBuildOptions} from './plugin-build-options.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const source=join(root,'obsidian');

if(process.argv.includes('--release')){
  // The community plugin store installs only main.js, manifest.json and styles.css, so the notices go inside
  // main.js; the PDF fonts are attached to the same release and downloaded on first use.
  // `--out <dir>` writes elsewhere, such as the repository root that the public build checks.
  const outIndex=process.argv.indexOf('--out');
  const output=outIndex>0?resolve(process.argv[outIndex+1]):join(source,'release');
  const {entryPoints, ...options} = pluginBuildOptions(root, output);
  // Only minify the release JavaScript; the stylesheet and development package keep their existing output.
  // Keep names used by third-party code and diagnostics; no property mangling or runtime indirection.
  const builds = await Promise.all([
    build({...options, entryPoints:{main:entryPoints.main}, minify:true, keepNames:true, metafile:true, write:false}),
    build({...options, entryPoints:{styles:entryPoints.styles}, metafile:true, write:false})
  ]);
  const outputs = builds.flatMap(result => result.outputFiles);
  const main = outputs.find(file => basename(file.path) === 'main.js');
  const styles = outputs.find(file => basename(file.path) === 'styles.css');
  if (outputs.length !== 2 || !main || !styles) throw new Error('Unexpected Obsidian release build outputs');
  const notices=await browserNotices(root,builds.flatMap(result => Object.keys(result.metafile.inputs)));
  const bundled=Buffer.from(`/*!\n${notices.replaceAll('*/','* /')}\n*/\n${main.text}`);
  // Count the final UTF-8 bytes, notices included, against the decimal 5 MB Sync Standard limit.
  // Fail before writing any release artifact.
  const maximumReleaseBytes=5_000_000;
  if (bundled.length>=maximumReleaseBytes) {
    throw new Error(`Obsidian main.js is ${bundled.length} bytes (must be under ${maximumReleaseBytes} for Sync Standard)`);
  }
  console.log(`Obsidian main.js: ${bundled.length} bytes (limit: under ${maximumReleaseBytes})`);
  await mkdir(output,{recursive:true});
  await Promise.all([writeFile(main.path,bundled),writeFile(styles.path,styles.contents)]);
  await copyFile(join(source,'manifest.json'),join(output,'manifest.json'));
  console.log(`Created the community plugin release files in ${output}`);
}else{
  const output=join(source,'dist');
  const packageOutput=join(root,'treepad');
  await Promise.all([mkdir(output,{recursive:true}),mkdir(packageOutput,{recursive:true})]);
  const result=await build({...pluginBuildOptions(root,output),metafile:true});
  const notices=await browserNotices(root,Object.keys(result.metafile.inputs));
  await writeFile(join(output,'THIRD_PARTY_NOTICES.txt'),notices);
  await copyFile(join(source,'manifest.json'),join(output,'manifest.json'));
  await Promise.all(['main.js','manifest.json','styles.css','THIRD_PARTY_NOTICES.txt'].map(file=>copyFile(join(output,file),join(packageOutput,file))));
  await Promise.all([output,packageOutput].map(directory=>copyPluginFonts(root,directory)));
  console.log('Created obsidian/dist and installable treepad folder');
}
