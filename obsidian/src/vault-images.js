// @ts-check
// The images a note shows, found the way Obsidian finds them: Markdown images (`![](a.png)`) and embeds (`![[a.png]]`,
// given as the same percent-encoded destination by tree-dom.js). Only files of the vault: nothing here reads a URL.
import {RASTER_TYPES,rasterBlob,rasterSize} from './local-images.js';
import {THUMBNAIL_WIDTH} from '../../src/local-image-preview.js';

/** @typedef {import('obsidian').App} App */
/** @typedef {import('obsidian').TFile} TFile */
/** @typedef {{getLinkpath: (linktext: string) => string, isFile: (file: unknown) => file is TFile}} VaultFiles */

/**
 * What cameras and screens make: iPhone photos have 12 or 24 million pixels (48 in the largest setting, 8064 × 6048),
 * a 5K screen 5120 × 2880, and a screenshot of a whole page is long. A photo of 48 million pixels takes about 200 MB
 * while it is decoded, which Obsidian's own editor needs for it too.
 */
export const VAULT_IMAGE_LIMITS=Object.freeze({bytes:16*1024*1024,edge:16384,pixels:50_000_000});
// Larger images are decoded straight to a small size, where the browser can.
const LARGE_PIXELS=8_000_000;

/** @param {{extension: string}} file */
export const isVaultImage=file=>Object.hasOwn(RASTER_TYPES,file.extension.toLowerCase());

/**
 * The link path of a Markdown destination, or null for anything but a path to an image: an address (`https:`, `file:`,
 * `//host`), another kind of file, or text that is no path.
 * @param {string} target @param {VaultFiles['getLinkpath']} getLinkpath
 */
export function vaultImagePath(target,getLinkpath){
  let path=target;
  // `100%.png` is not an escape: Obsidian takes it as written.
  try {path=decodeURIComponent(target)} catch {/* as written */}
  path=getLinkpath(path.trim());
  if(/^(?:[a-z][a-z\d+.-]+:|\/\/)/i.test(path)||/[\\\p{Cc}]/u.test(path))return null;
  const extension=/\.([^./]+)$/.exec(path)?.[1].toLowerCase()??'';
  return Object.hasOwn(RASTER_TYPES,extension)?path:null;
}

/**
 * The image file a destination in a note means, as Obsidian resolves it, or null when the tree cannot show one.
 * @param {App} app @param {TFile | null} source @param {string} target @param {VaultFiles} files
 */
export function findVaultImage(app,source,target,{getLinkpath,isFile}){
  const path=source&&vaultImagePath(target,getLinkpath);
  if(!path||app.vault.getFileByPath(source.path)!==source)return null;
  const file=app.metadataCache.getFirstLinkpathDest(path,source.path);
  if(!isFile(file)||app.vault.getFileByPath(file.path)!==file||!isVaultImage(file))return null;
  const {size}=file.stat;
  return Number.isSafeInteger(size)&&size>0&&size<=VAULT_IMAGE_LIMITS.bytes?file:null;
}

/**
 * @param {App} app @param {TFile | null} source @param {string} target @param {VaultFiles} files
 * @param {(file: TFile, max: number) => Promise<ArrayBuffer | null>} read
 * @param {((bytes: number) => boolean) | null} admit
 * @returns {Promise<Blob | null>}
 */
export async function readVaultImage(app,source,target,files,read,admit = null){
  const file=findVaultImage(app,source,target,files);
  if(!file||!source)return null;
  const {mtime,size}=file.stat;
  if(admit&&!admit(size))return null;
  try {
    const data=await read(file,size);
    // The note or the image can change or go while it is read.
    if(!data||data.byteLength!==size||app.vault.getFileByPath(source.path)!==source||
       app.vault.getFileByPath(file.path)!==file||file.stat.mtime!==mtime)return null;
    return rasterBlob(data,file.extension.toLowerCase(),VAULT_IMAGE_LIMITS);
  } catch {return null}
}

/** Decodes an image of `readVaultImage` for a thumbnail. @param {Blob} blob */
export function decodeVaultImage(blob){
  const [width,height]=rasterSize(blob)??[0,0];
  if(width*height<=LARGE_PIXELS)return createImageBitmap(blob);
  // Only the width, so that a photo rotated by its EXIF keeps its proportions. A large image has at least 488 pixels on
  // each side (LARGE_PIXELS / VAULT_IMAGE_LIMITS.edge), so this never enlarges one.
  return createImageBitmap(blob,{resizeWidth:THUMBNAIL_WIDTH,resizeQuality:'high'});
}
