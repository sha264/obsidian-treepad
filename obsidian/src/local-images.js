// @ts-check
// Checks of a static PNG, JPEG or WebP before anything decodes it, shared by the hosts that show local images.
/** @type {Readonly<Record<string, string>>} */
export const RASTER_TYPES={png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp'};
/** @typedef {{bytes: number, edge: number, pixels: number}} RasterLimits */
/** @type {Readonly<RasterLimits>} */
export const DEFAULT_RASTER_LIMITS={bytes:4*1024*1024,edge:4096,pixels:8_000_000};
/** @type {WeakMap<Blob, [number, number]>} */
const sizes=new WeakMap();
/** The pixels a blob of `rasterBlob` has, as its header says (before a rotation by EXIF). @param {Blob} blob */
export const rasterSize=blob=>sizes.get(blob)??null;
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
  return Object.hasOwn(RASTER_TYPES,path.split('.').pop()?.toLowerCase()??'')?path:null;
}
/** @param {number} width @param {number} height @param {RasterLimits} limits */
function bounded(width,height,{edge,pixels}) {
  return width>0&&height>0&&width<=edge&&height<=edge&&width*height<=pixels;
}
/** @param {Uint8Array} bytes @param {DataView} view @param {RasterLimits} limits @returns {[number, number] | null} */
function jpegDimensions(bytes,view,limits) {
  if(bytes[0]!==255||bytes[1]!==216)return null;
  let offset=2;
  /** @type {[number, number] | null} */
  let found=null;
  while(offset<bytes.length){
    if(bytes[offset++]!==255)return null;
    while(bytes[offset]===255)offset++;
    const marker=bytes[offset++];
    if(marker===218)return found; // entropy-coded scan starts, the decoder validates actual scan data
    if(marker===217||marker===216||offset+2>bytes.length)return null;
    const len=view.getUint16(offset);
    if(len<2||offset+len>bytes.length)return null;
    if((marker>=192&&marker<=207)&&![196,200,204].includes(marker)){
      if(found||![192,193,194].includes(marker)||len<8)return null;
      found=[view.getUint16(offset+5),view.getUint16(offset+3)];
      if(!bounded(...found,limits))return null;
    }
    offset+=len;
  }
  return null;
}
/**
 * @param {Uint8Array} bytes @param {DataView} view @param {(offset: number, expected: number[]) => boolean} matches
 * @param {RasterLimits} limits @returns {[number, number] | null}
 */
function webpDimensions(bytes,view,matches,limits) {
  if(!matches(0,[82,73,70,70])||!matches(8,[87,69,66,80])||view.getUint32(4,true)+8!==bytes.length)return null;
  let offset=12;
  /** @type {[number, number] | null} */
  let canvas=null;
  /** @type {[number, number] | null} */
  let found=null;
  while(offset+8<=bytes.length){
    const size=view.getUint32(offset+4,true), at=offset+8;
    if(size+(size%2)>bytes.length-at)return null;
    if(matches(offset,[65,78,73,77])||matches(offset,[65,78,77,70]))return null;
    if(matches(offset,[86,80,56,88])){
      if(offset!==12||size!==10||bytes[at]&2)return null;
      /** @param {number} i */
      const dim=i=>1+bytes[i]+256*bytes[i+1]+65536*bytes[i+2];
      canvas=[dim(at+4),dim(at+7)];
      if(!bounded(...canvas,limits))return null;
    }
    const lossy=matches(offset,[86,80,56,32]), lossless=matches(offset,[86,80,56,76]);
    if(lossy||lossless){
      if(found)return null;
      /** @type {[number, number]} */
      let dim;
      if(lossy){
        if(size<10||bytes[at]&1||!matches(at+3,[157,1,42]))return null;
        dim=[view.getUint16(at+6,true)&16383,view.getUint16(at+8,true)&16383];
      }else{
        if(size<5||bytes[at]!==47)return null;
        const packed=view.getUint32(at+1,true);
        if(packed>>>29)return null;
        dim=[1+(packed&16383),1+((packed>>>14)&16383)];
      }
      if(!bounded(...dim,limits)||(canvas&&canvas.some((value,i)=>value!==dim[i])))return null;
      found=dim;
    }
    offset=at+size+(size%2);
  }
  return offset===bytes.length?found:null;
}
/**
 * @param {DataView} view @param {(offset: number, expected: number[]) => boolean} matches
 * @param {RasterLimits} limits @returns {[number, number] | null}
 */
function pngDimensions(view,matches,limits) {
  if(view.byteLength<33||!matches(0,[137,80,78,71,13,10,26,10])||view.getUint32(8)!==13||
     !matches(12,[73,72,68,82]))return null;
  const width=view.getUint32(16),height=view.getUint32(20);
  if(!bounded(width,height,limits))return null;
  // Bound frames before decode: reject APNG and malformed chunk lengths.
  for(let offset=8;offset+12<=view.byteLength;){
    if(matches(offset+4,[97,99,84,76]))return null;
    const length=view.getUint32(offset);
    if(length>view.byteLength-offset-12)return null;
    if(matches(offset+4,[73,69,78,68]))return length===0?[width,height]:null;
    offset+=length+12;
  }
  return null;
}
/** @param {ArrayBuffer} buffer @param {string} extension @param {RasterLimits} [limits] @returns {Blob | null} */
export function rasterBlob(buffer,extension,limits=DEFAULT_RASTER_LIMITS){
  const mime=Object.hasOwn(RASTER_TYPES,extension)?RASTER_TYPES[extension]:null;
  if(!mime||buffer.byteLength<12||buffer.byteLength>limits.bytes)return null;
  const bytes=new Uint8Array(buffer);
  /** @param {number} offset @param {number[]} expected */
  const matches=(offset,expected)=>expected.every((v,i)=>bytes[offset+i]===v);
  const view=new DataView(buffer);
  const size=mime==='image/jpeg'?jpegDimensions(bytes,view,limits)
    :mime==='image/webp'?webpDimensions(bytes,view,matches,limits):pngDimensions(view,matches,limits);
  if(!size)return null;
  const blob=new Blob([buffer],{type:mime});
  sizes.set(blob,size);
  return blob;
}
