// Convert only an inert SVG returned by drawingSvg in the rendering document.
// Never navigate to it or insert it as active markup: the browser decodes it as an image.
export async function drawingPng(svg, document, {background} = {}) {
  const view = document.defaultView;
  if (svg.length > 4 * 1024 * 1024) throw new Error('Drawing is too large');
  const image = new view.Image();
  await new Promise((resolve, reject) => {
    image.onload = resolve;
    image.onerror = () => reject(new Error('Drawing image could not be decoded'));
    image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  });
  const {naturalWidth: width, naturalHeight: height} = image;
  if (!(width > 0 && height > 0)) throw new Error('Drawing has no size');
  const maxEdge = 4096;
  const scale = Math.min(2, maxEdge / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.min(maxEdge, Math.ceil(width * scale)));
  canvas.height = Math.max(1, Math.min(maxEdge, Math.ceil(height * scale)));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas is unavailable');
  if (background) {
    context.fillStyle = background;
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return await new Promise((resolve, reject) => canvas.toBlob(
    result => result ? resolve(result) : reject(new Error('PNG could not be encoded')), 'image/png'));
}
