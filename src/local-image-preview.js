export const THUMBNAIL_WIDTH=320;
export const THUMBNAIL_HEIGHT=200;
// iOS has OffscreenCanvas from 16.4; before it, a canvas element that is never in the page does the same.
function rasterCanvas(width,height){
 if(typeof OffscreenCanvas==='function')return new OffscreenCanvas(width,height);
 const canvas=document.createElement('canvas');
 canvas.width=width;canvas.height=height;
 return canvas;
}
/** The canvas as a file. WebKit does not encode WebP and gives a PNG instead, as the standard says. */
function canvasBlob(canvas,options){
 if(canvas.convertToBlob)return canvas.convertToBlob(options);
 return new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(new Error('The image could not be encoded')),
  options.type,options.quality));
}
export async function makeTreeThumbnail(blob,{decode=createImageBitmap,makeCanvas=rasterCanvas}={}){
 if(!(blob instanceof Blob)||typeof decode!=='function')return null;
 let bitmap;
 try{
  bitmap=await decode(blob);
  const scale=Math.min(1,THUMBNAIL_WIDTH/bitmap.width,THUMBNAIL_HEIGHT/bitmap.height);
  const width=Math.max(1,Math.round(bitmap.width*scale)),height=Math.max(1,Math.round(bitmap.height*scale));
  const canvas=makeCanvas(width,height);
  canvas.getContext('2d').drawImage(bitmap,0,0,width,height);
  const result=await canvasBlob(canvas,{type:'image/webp',quality:0.8});
  return result.size<=300*1024?result:null;
 } catch {return null}
 finally{bitmap?.close()}
}

export function createNearImageLoader(root,{Observer=globalThis.IntersectionObserver,parallel=2,
 now=()=>performance.now(),setWake=setTimeout,clearWake=clearTimeout}={}){
 const jobs=new Map();
 let active=0,stopped=false;
 let wake=null,wakeAt=Infinity,pumpScheduled=false;
 function clearRetry(){
  if(wake!==null)clearWake(wake);
  wake=null;wakeAt=Infinity;
 }
 function pauseUntil(when){
  if(wake!==null&&wakeAt<=when)return;
  clearRetry();wakeAt=when;
  wake=setWake(()=>{
   wake=null;wakeAt=Infinity;pump();
  },Math.max(1,Math.ceil(when-now())));
 }
 function schedulePump(){
  if(pumpScheduled||stopped||wake!==null)return;
  pumpScheduled=true;
  queueMicrotask(()=>{pumpScheduled=false;pump()});
 }
 if(!Observer)return {observe(){},reset(){},stop(){}};
 const observer=new Observer(records=>{
  let left=false;
  for(const record of records){
   const job=jobs.get(record.target);
   if(!job)continue;
   if(job.near!==record.isIntersecting){
    job.near=record.isIntersecting;
    job.revision++;
    if(!job.near){job.leave();job.finished=false;job.retryAt=0;left=true;}
   }
  }
  if(left){
   let near=false;
   for(const job of jobs.values())if(job.near){near=true;if(job.deferred)job.finished=false;}
   if(!near)clearRetry();
  }
  pump();
 },{root,rootMargin:'240px 240px'});
 function pump(){
  if(stopped||wake!==null||active>=parallel)return;
  for(const [target,job] of jobs)if(!target.isConnected){
   observer.unobserve(target);jobs.delete(target);job.leave();
  }
  const time=now();
  const waiting=[...jobs.values()].filter(j=>j.near&&!j.running&&!j.finished);
  const available=waiting.filter(j=>j.retryAt<=time);
  if(!available.length){
   if(waiting.length)pauseUntil(waiting.reduce((first,j)=>Math.min(first,j.retryAt),Infinity));
   return;
  }
  const r=root.getBoundingClientRect();
  const distance=target=>{
   const b=target.getBoundingClientRect();
   return Math.hypot(Math.max(r.left-b.right,b.left-r.right,0),Math.max(r.top-b.bottom,b.top-r.bottom,0));
  };
  const sorted=available.map(j=>[distance(j.target),j]).sort((a,b)=>a[0]-b[0]);
  for(const [,job] of sorted){
   if(stopped||active>=parallel)break;
   const revision=job.revision;
   job.running=true;active++;
   const current=()=>!stopped&&jobs.get(job.target)===job&&job.near&&job.target.isConnected&&job.revision===revision;
   Promise.resolve().then(()=>current()?job.enter(current):null).catch(()=>{}).then(result=>{
    job.running=false;active--;job.finished=current();job.deferred=result===false;
    const delay=Number.isFinite(result?.retryAfter)&&result.retryAfter>0?result.retryAfter:0;
    if(delay&&current()){
      job.finished=false;job.retryAt=now()+delay;
      // All reads share a throughput gate. Pause new work immediately rather
      // than trying every near card and scheduling a timer per failed request.
      pauseUntil(job.retryAt);
    }
    schedulePump();
   });
  }
 }
 function reset(){
   observer.disconnect();clearRetry();for(const job of jobs.values())job.leave();jobs.clear();
 }
 return {
  reset,
  observe(target,enter,leave){
   if(stopped)return;
   jobs.set(target,{target,enter,leave,near:false,running:false,finished:false,revision:0,retryAt:0});observer.observe(target);
  },
  stop(){
   stopped=true;reset();
  }
 };
}

/** Convert the displayed thumbnail, or a newly resolved source, to a safe self-contained export raster. */
export async function normalizeTreeExportPhoto(source,displayed){
    const thumb=displayed?source:await makeTreeThumbnail(source);
    if(!thumb)return null;
    const image=await createImageBitmap(thumb);
    try{
      const canvas=rasterCanvas(image.width,image.height);
      canvas.getContext('2d').drawImage(image,0,0);
      const png=await canvasBlob(canvas,{type:'image/png'});
      return png.type==='image/png'?{width:image.width,height:image.height,bytes:new Uint8Array(await png.arrayBuffer())}:null;
    }finally{image.close();}
}
