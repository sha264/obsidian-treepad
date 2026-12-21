const PNG='image/png', SVG='image/svg+xml';
// No text/file/raster fallback: when writing is unavailable leave the clipboard alone.
export function imageClipboard(view, mime=PNG) {
  if(mime!==PNG&&mime!==SVG)return null;
  const clipboard=view?.navigator.clipboard, Item=view?.ClipboardItem;
  const policy=view?.document.permissionsPolicy??view?.document.featurePolicy;
  if(typeof clipboard?.write!=='function'||typeof Item!=='function'||
      policy?.allowsFeature?.('clipboard-write')===false)return null;
  const supported=Item.supports?.(mime);
  if(mime===SVG ? supported!==true : supported===false)return null;
  return {clipboard,Item};
}

// In WebKit in particular, the clipboard call must happen during the gesture.
function writeTreeImageClipboard(view, mime, produce) {
  const api=imageClipboard(view,mime);
  if(!api)return Promise.reject(Error('Image clipboard unavailable'));
  const content=Promise.resolve().then(produce).then(blob=>{
    if(blob?.type!==mime||!blob.size)throw Error('Missing image');
    return blob;
  });
  void content.catch(()=>{}); // A platform can reject without ever requesting the item data.
  try {
    return api.clipboard.write([new api.Item({[mime]:content})]);
  }catch(error){return Promise.reject(error);}
}
export const writeTreePngClipboard=(view,produce)=>writeTreeImageClipboard(view,PNG,produce);
export const writeTreeSvgClipboard=(view,produce)=>writeTreeImageClipboard(view,SVG,produce);

// Browsers have no universal device-kind API. The host's coarse-pointer layout
// covers most phones; these conventional mobile identity signals cover landscape
// and iPad's desktop UA without treating a narrow mouse/keyboard window as mobile.
export function desktopWebImageClipboard(navigator, compactTouch) {
  return !compactTouch&&!navigator.userAgentData?.mobile&&
    !/Android|iPad|iPhone|iPod/i.test(navigator.userAgent)&&
    !(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
}
