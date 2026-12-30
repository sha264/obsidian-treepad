export const IMAGE_CAPACITY=Symbol('image-capacity');
export function photoRetryAfter(milliseconds){return {retryAfter:Math.max(1,Math.ceil(milliseconds))}}
export function imageRetryDelay(result){
 return result===undefined?250:typeof result?.retryAfter==='number'?result.retryAfter:0;
}

// Host resolver returns an already validated raster. Conservative decoded budget:
// each in-flight or loaded unique result reserves the maximum per-image pixels.
export function createImageBudget(read, {maxRequests=24, maxParallel=2, maxImages=4, maxLoadedBytes=16*1024*1024,evict=null,rolling=false}={}){
  let active=0, images=0, loaded=0, stopped=false;
  const cache=new Map(),seen=new Set(),held=new Map(),queue=[];
  let attempts=0;
  const perRead=4*1024*1024;
  function freeThumb(){
    if(!evict)return false;
    for(const [key,entry] of cache){
      if(!entry.settled||held.has(key))continue;
      cache.delete(key);images--;loaded-=entry.blob.size;evict(entry.blob);
      return true;
    }
    return false;
  }
  function pump(){
    while(!stopped&&active<maxParallel&&queue.length){
      const pending=queue.shift();
      const {key,done}=pending;
      if(cache.get(key)!==pending){done(null);continue;}
      while((images+active>=maxImages||loaded+(active+1)*perRead>maxLoadedBytes)&&freeThumb()){}
      if(images+active>=maxImages||loaded+(active+1)*perRead>maxLoadedBytes){
        if(active){queue.unshift(pending);return}
        if(evict)cache.delete(key);
        done(rolling?IMAGE_CAPACITY:null);continue;
      }
      if(!rolling&&attempts>=maxRequests*2){done(null);continue}
      attempts++;active++;
      Promise.resolve().then(()=>stopped?null:read(key)).catch(()=>null).then(blob=>{
        active--;
        if(stopped||cache.get(key)!==pending){done(null)}
        else if(rolling&&imageRetryDelay(blob)){cache.delete(key);done(blob)}
        else if(!(blob instanceof Blob)||blob.size>perRead){
          pending.settled=false;pending.negative=true;done(null);
          if(rolling){
            const negatives=[...cache.entries()].filter(([,entry])=>entry.negative);
            while(negatives.length>maxRequests)cache.delete(negatives.shift()[0]);
          }
        }
        else {pending.settled=true;pending.blob=blob;images++;loaded+=blob.size;done(blob)}
        pump();
      });
    }
  }
  return {
    retain(key){held.set(key,(held.get(key)??0)+1)},
    release(key){
      const count=held.get(key)??0;
      if(count<=1)held.delete(key);else held.set(key,count-1);
    },
    get(key,revision){
      if(stopped)return Promise.resolve(null);
      const old=cache.get(key);
      if(old&&(old.settled||old.revision===revision))return old.promise;
      if(rolling&&queue.length+active>=maxRequests)return Promise.resolve(undefined);
      if(!rolling){
        if((!seen.has(key)&&seen.size>=maxRequests)||attempts>=maxRequests*2)return Promise.resolve(null);
        seen.add(key);
      }
      let done;const promise=new Promise(resolve=>{done=resolve});
      const pending={key,done,promise,revision,settled:false};
      cache.set(key,pending);queue.push(pending);pump();return promise;
    },
    stop(){stopped=true; while(queue.length)queue.shift().done(null);cache.clear();held.clear()}
  };
}

// One owned object URL and one decode promise per retained Blob. The element cap
// is independent of unique assets; a browser may decode separate elements separately.
export function createImagePresentation({limit=8, makeURL=blob=>URL.createObjectURL(blob),
  revokeURL=url=>URL.revokeObjectURL(url), decode=async url=>{const image=new Image();image.src=url;await image.decode()}}={}){
 const urls=new Map(),visible=new Set();
 let stopped=false;
 return {
  async claim(blob,placeholder){
   for(const el of visible)if(!el.isConnected)visible.delete(el);
   if(stopped||!placeholder.isConnected||visible.size>=limit)return null;
   visible.add(placeholder);
   let entry=urls.get(blob);
   if(!entry){
    const url=makeURL(blob);
    entry={url,ready:Promise.resolve().then(()=>stopped?false:decode(url).then(()=>true)).catch(()=>false)};
    urls.set(blob,entry);
   }
   if(!await entry.ready||stopped||!placeholder.isConnected){visible.delete(placeholder);return null}
   return {url:entry.url,cancel(){visible.delete(placeholder)},commit(element){visible.delete(placeholder);visible.add(element)}};
  },
  evict(blob){
   const entry=urls.get(blob);
   if(entry){revokeURL(entry.url);urls.delete(blob)}
  },
  stop(){
   stopped=true;for(const {url} of urls.values())revokeURL(url);
   urls.clear();visible.clear();
  }
 };
}

/** Runs at most `limit` tasks at a time, in the order they came. */
export function createTurns(limit){
 const waiting=[];
 let active=0;
 return async task=>{
  if(active<limit)active++;
  else await new Promise(resolve=>waiting.push(resolve));
  // A task that ends hands its place to the next one.
  try{return await task()}finally{const next=waiting.shift();if(next)next();else active--}
 };
}

// Replenishing admission bound, shared by one view across note switches.
export function createImageByteRate({limit=16*1024*1024,windowMs=1000,maxStarts=16,now=()=>performance.now()}={}){
 const accepted=[];
 let consumed=0;
 function prune(t){
  while(accepted.length&&t-accepted[0][0]>=windowMs)consumed-=accepted.shift()[1];
 }
 const admit=size=>{
  const t=now();prune(t);
  if(!Number.isSafeInteger(size)||size<1||accepted.length>=maxStarts||consumed+size>limit)return false;
  accepted.push([t,size]);consumed+=size;return true;
 };
 admit.retryAfter=size=>{
  if(!Number.isSafeInteger(size)||size<1||size>limit)return null;
  const t=now();prune(t);
  let free=limit-consumed,remaining=accepted.length;
  for(const [start,bytes] of accepted){
   if(remaining<maxStarts&&free>=size)break;
   free+=bytes;remaining--;
   if(remaining<maxStarts&&free>=size)return Math.max(1,start+windowMs-t);
  }
  return 1;
 };
 return admit;
}
