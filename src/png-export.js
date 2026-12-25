import {taskShapes} from './tree-export-layout.js';
import {drawingPng} from './drawing-image.js';

const PIXELS_PER_LAYOUT_PIXEL = 2;
const MAX_IMAGE_EDGE = 4096;

function drawLabel(context, line) {
  context.save();
  if (line.turn) {
    context.translate(line.turn.x, line.turn.y);
    context.rotate(line.turn.angle);
  }
  const width = line.right - line.left;
  if (line.background) {
    context.fillStyle = line.background;
    context.fillRect(line.left, line.top, width, line.height);
  }
  context.font = line.font;
  context.fillStyle = line.color;
  context.fillText(line.segments.map(segment => segment.text).join(''), line.left, line.baseline, width);

  if (line.underline) context.fillRect(line.left, line.baseline + 2, width, 1);
  if (line.strike) context.fillRect(line.left, line.baseline - line.size * .3, width, 1);
  context.restore();
}

function drawTask(context, task) {
  const {square, fill, border, check} = taskShapes(task);
  context.save();
  context.translate(task.x, task.y);
  const shape = new Path2D(square);
  context.fillStyle = fill;
  context.fill(shape);
  context.strokeStyle = border;
  context.lineWidth = 1;
  context.stroke(shape);
  if (check) {
    context.strokeStyle = check.color;
    context.lineWidth = check.width;
    context.lineCap = 'round';
    context.lineJoin = 'round';
    context.stroke(new Path2D(check.path));
  }
  context.restore();
}

/** A path of a formula or diagram (measureDrawings in tree-export-layout.js). */
function drawPath(context, {d, matrix, fill, fillOpacity, stroke, strokeOpacity, width, dash, round, clip}) {
  context.save();
  if (clip) {
    context.beginPath();
    context.rect(clip.x, clip.y, clip.w, clip.h);
    context.clip();
  }
  context.transform(...matrix);
  const path = new Path2D(d);
  if (fill) {
    context.globalAlpha = fillOpacity;
    context.fillStyle = fill;
    context.fill(path);
  }
  if (stroke) {
    context.globalAlpha = strokeOpacity;
    context.strokeStyle = stroke;
    context.lineWidth = width;
    context.lineCap = round ? 'round' : 'butt';
    context.setLineDash(dash);
    context.stroke(path);
  }
  context.restore();
}

/**
 * @param {{wires: any[], boxes: any[]}} layout
 * @param {{width: number, height: number, x?: number, y?: number}} bounds
 * @returns {Promise<{content: Blob}>}
 */
export async function createTreePng({wires, boxes, standaloneDrawing}, {width, height, x = 0, y = 0}) {
  if (standaloneDrawing) return {content: await drawingPng(standaloneDrawing, document, {background: '#fff'})};
  const scale = Math.min(PIXELS_PER_LAYOUT_PIXEL, MAX_IMAGE_EDGE / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.min(MAX_IMAGE_EDGE, Math.ceil(width * scale));
  canvas.height = Math.min(MAX_IMAGE_EDGE, Math.ceil(height * scale));
  const context = canvas.getContext('2d', {alpha: false});
  if (!context) throw new Error('PNG drawing is unavailable');

  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.scale(scale, scale);
  if (x || y) context.translate(-x, -y);
  for (const wire of wires) {
    context.strokeStyle = wire.color;
    context.lineWidth = wire.width;
    context.stroke(new Path2D(wire.path));
  }
  for (const box of boxes) {
    if (box.drawCard !== false) {
      context.fillStyle = box.color;
      context.beginPath();
      context.roundRect(box.x, box.y, box.w, box.h, box.radius);
      context.fill();
    }
    for (const shape of box.shapes) {
      context.fillStyle = shape.color;
      context.fillRect(shape.x, shape.y, shape.w, shape.h);
    }
    for (const task of box.tasks) drawTask(context, task);
    for (const path of box.paths) drawPath(context, path);
    for (const photo of box.photos??[]) {
      const bitmap=await createImageBitmap(new Blob([photo.bytes],{type:'image/png'}));
      try{context.drawImage(bitmap,photo.x,photo.y,photo.w,photo.h);}finally{bitmap.close();}
    }
    for (const line of box.lines) drawLabel(context, line);
  }

  /** @type {Blob | null} */
  const content = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
  if (!content) throw new Error('PNG encoding failed');
  return {content};
}
