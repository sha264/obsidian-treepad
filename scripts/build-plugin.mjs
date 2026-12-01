import {build} from 'esbuild';
import {copyFile,mkdir,readFile,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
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
  await mkdir(output,{recursive:true});
  const result=await build({...pluginBuildOptions(root,output),metafile:true});
  const notices=await browserNotices(root,Object.keys(result.metafile.inputs));
  const main=join(output,'main.js');
  await writeFile(main,`/*!\n${notices.replaceAll('*/','* /')}\n*/\n${await readFile(main,'utf8')}`);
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
