import {taskShapes} from './tree-export-layout.js';

const PIXELS_PER_LAYOUT_PIXEL = 2;
const MAX_IMAGE_EDGE = 4096;

function drawLabel(context, line) {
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

/**
 * @param {{wires: any[], boxes: any[]}} layout
 * @param {{width: number, height: number}} bounds
 * @returns {Promise<{content: Blob}>}
 */
export async function createTreePng({wires, boxes}, {width, height}) {
  const scale = Math.min(PIXELS_PER_LAYOUT_PIXEL, MAX_IMAGE_EDGE / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.min(MAX_IMAGE_EDGE, Math.ceil(width * scale));
  canvas.height = Math.min(MAX_IMAGE_EDGE, Math.ceil(height * scale));
  const context = canvas.getContext('2d', {alpha: false});
  if (!context) throw new Error('PNG drawing is unavailable');

  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.scale(scale, scale);
  for (const wire of wires) {
    context.strokeStyle = wire.color;
    context.lineWidth = wire.width;
    context.stroke(new Path2D(wire.path));
  }
  for (const box of boxes) {
    context.fillStyle = box.color;
    context.beginPath();
    context.roundRect(box.x, box.y, box.w, box.h, box.radius);
    context.fill();
    if (box.task) drawTask(context, box.task);
    for (const line of box.lines) drawLabel(context, line);
  }

  /** @type {Blob | null} */
  const content = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
  if (!content) throw new Error('PNG encoding failed');
  return {content};
}
