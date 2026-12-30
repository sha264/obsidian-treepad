// Private renderer descriptors: never serialize a Markdown image target.
export const treeImageTargets=new WeakMap();
export const displayedTreeImages=new WeakMap();
class TreeRasterExportError extends Error {
 constructor(message){super(message);this.name='TreeRasterExportError';}
}
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const png64=bytes=>{
 let encoded='';
 for(let i=0;i<bytes.length;i+=8192)encoded+=String.fromCharCode(...bytes.subarray(i,i+8192));
 return btoa(encoded);
};

/**
 * Resolve only placeholders present in the already measured, pinned export scope.
 * @template {{layout: {boxes: any[]}} | null} S
 * @param {S} snapshot
 * @param {{read: ((target: any) => Promise<any>) | null, normalize: (blob: any, displayed: boolean) => Promise<any>,
 *   current: () => boolean, maxCount?: number, maxBytes?: number, timeout?: number, now?: () => number, pause?: (ms: number) => Promise<unknown>}} options
 * @returns {Promise<S>}
 */
export async function attachTreeExportRasters(snapshot, {read, normalize, current, maxCount=24, maxBytes=1_250_000, timeout=8000, now=()=>performance.now(), pause=delay}){
 if(!snapshot||!read)return snapshot;
 const pictures=snapshot.layout.boxes.flatMap(box=>box.photoSlots??[]);
 if(!pictures.length)return snapshot;
 if(pictures.length>maxCount)throw new TreeRasterExportError('Too many images to export');
 const deadline=now()+timeout,cache=new Map();let transferred=0;
 for(const photo of pictures){
  if(!current()||now()>=deadline)throw new TreeRasterExportError('Image export expired');
  const key=photo.displayed??photo.target;
  let normalized=cache.get(key);
  if(!cache.has(key)){
   let blob=photo.displayed;
   while(!photo.displayed){
    if(!current()||now()>=deadline)throw new TreeRasterExportError('Image export expired');
    blob=await read(photo.target);
    if(!current()||now()>=deadline)throw new TreeRasterExportError('Image export expired');
    if(!blob?.retryAfter)break;
    await pause(Math.min(1000,Math.max(75,blob.retryAfter)));
   }
   // A returned null is a definitive unavailable/blocked source, not a timeout.
   try{normalized=blob?await normalize(blob,Boolean(photo.displayed)):null;}
   catch{throw new TreeRasterExportError('Readable image could not be rendered');}
   if(blob&&!normalized)throw new TreeRasterExportError('Readable image could not be rendered');
   cache.set(key,normalized);
  }
  if(normalized){
   transferred+=normalized.bytes.length;
   if(transferred>maxBytes)throw new TreeRasterExportError('Export image size limit');
   const scale=Math.min(photo.w/normalized.width,photo.h/normalized.height);
   const width=normalized.width*scale,height=normalized.height*scale;
   photo.content={x:photo.x+(photo.w-width)/2,y:photo.y+(photo.h-height)/2,w:width,h:height,...normalized,base64:png64(normalized.bytes)};
  }
 }
 if(!current()||now()>=deadline)throw new TreeRasterExportError('Image export expired');
 for(const box of snapshot.layout.boxes){
  const slots=box.photoSlots??[];
  const drawn=new Set(slots.filter(slot=>slot.content).map(slot=>slot.slot));
  if(drawn.size)box.lines=box.lines.filter(line=>!drawn.has(line.photoSlot));
  box.photos=slots.flatMap(slot=>slot.content?[slot.content]:[]);
  delete box.photoSlots;
  for(const line of box.lines)delete line.photoSlot;
 }
 return snapshot;
}
