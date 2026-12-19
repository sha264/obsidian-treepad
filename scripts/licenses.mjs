import {readFile,readdir} from 'node:fs/promises';
import {isAbsolute,join} from 'node:path';

const MIT_TERMS=`Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

const ISC_TERMS=`Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.`;

function packageLocation(root,input){
  const normalized=input.replaceAll('\\','/');
  const marker='node_modules/';
  const markerIndex=normalized.lastIndexOf(marker);
  if(markerIndex<0)return null;
  const prefix=normalized.slice(0,markerIndex+marker.length);
  const rest=normalized.slice(markerIndex+marker.length);
  const parts=rest.split('/');
  const name=parts[0]?.startsWith('@')?parts.slice(0,2).join('/'):parts[0];
  if(!name)return null;
  const directory=isAbsolute(prefix)?join(prefix,name):join(root,prefix,name);
  return {name,directory};
}

async function readLicense(directory,license,manifest){
  const files=await readdir(directory);
  const licenseFile=files.find(file=>/^licen[cs]e(?:\..+)?$/i.test(file));
  if(licenseFile)return readFile(join(directory,licenseFile),'utf8');
  // Firebase's npm tarballs omit the license. Keep a copy from the upstream SDK repository.
  if(license==='Apache-2.0'&&manifest.repository?.url==='git+https://github.com/firebase/firebase-js-sdk.git'){
    return readFile(new URL('../assets/licenses/firebase-js-sdk.txt',import.meta.url),'utf8');
  }
  // MathJax's font packages omit the license; they are of the same project and license as MathJax itself.
  if(license==='Apache-2.0'&&manifest.name.startsWith('@mathjax/')){
    return readFile(join(directory,'..','src','LICENSE'),'utf8');
  }
  if(license==='MIT'){
    const readmeFile=files.find(file=>/^readme(?:\..+)?$/i.test(file));
    const readme=readmeFile?await readFile(join(directory,readmeFile),'utf8'):'';
    const copyright=readme.split(/\r?\n/).find(line=>/^copyright\b/i.test(line.trim()))?.trim();
    if(copyright)return `${copyright}\n\n${MIT_TERMS}`;
    if(manifest.name==='@pdf-lib/fontkit'){
      const authors=[manifest.author,...manifest.contributors].map(person=>person.split(' <')[0]);
      return `Attribution from the package metadata: ${authors.join(', ')}\n\n${MIT_TERMS}`;
    }
  }
  // y-partyserver publishes no license file; its package metadata names the ISC license and the author.
  if(license==='ISC'&&manifest.name==='y-partyserver'){
    const author=typeof manifest.author==='string'?manifest.author:manifest.author?.name;
    return `Attribution from the package metadata: Copyright (c) ${author.split(' <')[0]}\n\n${ISC_TERMS}`;
  }
  throw new Error(`License file not found: ${directory}`);
}

export async function thirdPartyNotices(root,inputs){
  const packages=new Map();
  for(const input of inputs){
    const location=packageLocation(root,input);
    if(!location||packages.has(location.directory))continue;
    const manifest=JSON.parse(await readFile(join(location.directory,'package.json'),'utf8'));
    const license=manifest.license||manifest.licenses?.map(item=>typeof item==='string'?item:item.type).filter(Boolean).join(' OR ')||'UNKNOWN';
    packages.set(location.directory,{name:manifest.name||location.name,version:manifest.version||'unknown',license,text:await readLicense(location.directory,license,manifest)});
  }
  const sorted=[...packages.values()].sort((a,b)=>a.name.localeCompare(b.name));
  const sections=sorted.map(pkg=>`${'='.repeat(72)}\n${pkg.name}@${pkg.version}\nLicense: ${pkg.license}\n${'='.repeat(72)}\n${pkg.text.trim()}\n`);
  const fontkit=sorted.find(pkg=>pkg.name==='@pdf-lib/fontkit');
  if(fontkit){
    // The published fontkit bundle already contains these dependencies, so esbuild cannot list them individually.
    const bundledNotices=await readFile(new URL(`../assets/licenses/fontkit-${fontkit.version}.txt`,import.meta.url),'utf8');
    sections.push(`${bundledNotices.trim()}\n`);
  }
  return `Treepad Third-Party Notices\n\nThis distribution bundles the following third-party packages.\nTheir copyright and license notices are reproduced below.\n\n${sections.join('\n')}`;
}

export async function browserNotices(root, inputs) {
  const packageNotices = await thirdPartyNotices(root, inputs);
  const fontNotices = await Promise.all(['NotoSansJP', 'NotoSansSC', 'NotoSansTC', 'NotoEmoji'].map(async font => {
    const license = await readFile(join(root, 'assets', 'pdf-fonts', `${font}-OFL.txt`), 'utf8');
    const separator = '='.repeat(72);
    return `${separator}\n${font} (static Regular instance)\nLicense: OFL-1.1\n${separator}\n${license.trim()}\n`;
  }));
  return packageNotices + '\n' + fontNotices.join('\n');
}

export async function htmlWithLicenses(root, html, notices) {
  const [japaneseTerms, englishTerms] = await Promise.all(
    ['LICENSE.txt', 'LICENSE.en.txt'].map(name => readFile(join(root, name), 'utf8'))
  );
  const escapeTerms = terms => terms.trim().replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const escapedNotices = notices.replace(/<\/script/gi, '<\\/script');
  return html
    .replace('<!-- __LICENSE_TERMS__ -->', () => escapeTerms(japaneseTerms))
    .replace('<!-- __LICENSE_TERMS_EN__ -->', () => escapeTerms(englishTerms))
    .replace('</body>', () =>
      `<script type="text/plain" id="treepad-third-party-licenses">\n${escapedNotices}\n</script>\n</body>`);
}
