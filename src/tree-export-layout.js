import {displayedTreeImages,treeImageTargets} from './tree-raster-export.js';

/** A color an SVG viewer without CSS Color 4 reads too: Obsidian mixes its translucent fills in OKLCH. */
function plainColor(value, metrics) {
  if (!/^okl(?:ch|ab)\(/.test(value)) return value;
  metrics.clearRect(0, 0, 1, 1);
  metrics.fillStyle = value;
  metrics.fillRect(0, 0, 1, 1);
  const [red, green, blue, alpha] = metrics.getImageData(0, 0, 1, 1).data;
  return `rgba(${red}, ${green}, ${blue}, ${Number((alpha / 255).toFixed(3))})`;
}

function measureLabel(label, stageRect, zoom, metrics, range, segmenter, includePhotos=false) {
  // The text in the SVG of a formula or diagram is in units of its own (measureDrawings).
  const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT,
    node => node.parentElement.closest('svg') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT);
  const lines = [];
  for (let textNode = walker.nextNode(); textNode; textNode = walker.nextNode()) {
    const parent = textNode.parentElement;
    // Each word of code is placed on its own: the PDF's font is not monospaced, and its indents would not line up.
    const code = Boolean(parent.closest('pre'));
    const style = getComputedStyle(parent);
    const photoSlot = parent.closest('.tree-markdown-image-slot');
    // Once a thumbnail is shown, the normal export used by other hosts must
    // not measure its invisible fallback. Raster export deliberately keeps it
    // to cover a photo that becomes unavailable during the guarded read.
    if (!includePhotos && photoSlot && style.visibility === 'hidden') continue;
    const size = parseFloat(style.fontSize);
    const bold = Number(style.fontWeight) >= 600;
    const italic = style.fontStyle !== 'normal';
    const color = style.color;
    // A highlight is behind all of its text, bold or linked too.
    const highlight = parent.closest('mark');
    const fill = [style, ...highlight ? [getComputedStyle(highlight)] : []]
      .map(({backgroundColor}) => backgroundColor).find(color => color !== 'rgba(0, 0, 0, 0)');
    const background = fill ? plainColor(fill, metrics) : null;
    // Links keep their underline in the PDF and PNG; Obsidian's tags, shown in the tag color, have none.
    const underline = Boolean(parent.closest('.tp-link'));
    // An external link opens from the PDF too: its address as the browser normalized it (ASCII, percent-encoded).
    // Internal links have no address outside the app.
    const href = parent.closest('a.tp-link[data-link-kind=external]')?.href ?? null;
    const strike = Boolean(parent.closest('del'));
    const font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    metrics.font = font;
    const {fontBoundingBoxAscent, fontBoundingBoxDescent} = metrics.measureText('あ');
    const baselineOffset = (fontBoundingBoxAscent - fontBoundingBoxDescent) / 2;
    let line;
    for (const {segment, index} of segmenter.segment(textNode.data)) {
      range.setStart(textNode, index);
      range.setEnd(textNode, index + segment.length);
      // Safari on iOS 26 gives the first character of a line an empty box at the end of the line before as well.
      const rect = Array.from(range.getClientRects()).find(({width}) => width);
      if (!rect) continue;
      if (code && !segment.trim()) {
        line = undefined;
        continue;
      }
      const left = (rect.left - stageRect.left) / zoom;
      const right = (rect.right - stageRect.left) / zoom;
      const top = (rect.top - stageRect.top) / zoom;
      if (!line || Math.abs(line.top - top) > 1) {
        const height = rect.height / zoom;
        line = {left, right, top, height, baseline: top + height / 2 + baselineOffset,
          font, size, bold, italic, color, background, underline, strike, href, segments: [],
          ...includePhotos&&{photoSlot}};
        lines.push(line);
      }
      line.left = Math.min(line.left, left);
      line.right = Math.max(line.right, right);
      line.segments.push({text: segment, left, right});
    }
  }
  return lines;
}

// Checkboxes as the tree shows them: where each is, whether it is checked, and its accent color (the fill of a
// checked box). The PDF and PNG draw them themselves (drawTask), as a native control has no text to measure.
function measureTasks(area, stageRect, zoom) {
  return Array.from(area.querySelectorAll('.node-task'), checkbox => {
    const rect = checkbox.getBoundingClientRect();
    const y = (rect.top - stageRect.top) / zoom;
    if (!rect.width) return null;
    const accent = getComputedStyle(checkbox).accentColor;
    return {x: (rect.left - stageRect.left) / zoom, y, size: Math.min(rect.width, rect.height) / zoom,
      checked: checkbox.checked, color: accent === 'auto' ? getComputedStyle(area).color : accent};
  }).filter(Boolean);
}

// The boxes of a body as filled rectangles: the background of code and table headings, the line beside a quote, rules,
// and the borders of table cells.
function measureShapes(area, stageRect, zoom, metrics) {
  const shapes = [];
  const add = (x, y, w, h, color) => {
    if (w > 0 && h > 0) shapes.push({x, y, w, h, color: plainColor(color, metrics)});
  };
  for (const element of area.querySelectorAll('pre, blockquote, .callout, .callout-content, .tp-diagram, .tp-rule, th, td')) {
    const rect = element.getBoundingClientRect(), style = getComputedStyle(element);
    const x = (rect.left - stageRect.left) / zoom, y = (rect.top - stageRect.top) / zoom;
    const w = rect.width / zoom, h = rect.height / zoom;
    if (style.backgroundColor !== 'rgba(0, 0, 0, 0)') add(x, y, w, h, style.backgroundColor);
    const left = parseFloat(style.borderLeftWidth) || 0;
    if (left) add(x, y, left, h, style.borderLeftColor);
    if (element.matches('th, td')) {
      // Cells share their borders, so each draws its left and top one, and the last column and row close the table.
      add(x, y, w, 1, style.borderTopColor);
      if (!element.nextElementSibling) add(x + w - 1, y, 1, h, style.borderRightColor);
      if (!element.parentElement.nextElementSibling) add(x, y + h - 1, w, 1, style.borderBottomColor);
    }
  }
  return shapes;
}

const numbers = (element, ...names) => names.map(name => Number(element.getAttribute(name)) || 0);
/** A shape of an SVG as path data. */
function pathData(element) {
  switch (element.localName) {
    case 'path': return element.getAttribute('d') ?? '';
    case 'line': {
      const [x1, y1, x2, y2] = numbers(element, 'x1', 'y1', 'x2', 'y2');
      return `M ${x1} ${y1} L ${x2} ${y2}`;
    }
    case 'rect': {
      const [x, y, width, height] = numbers(element, 'x', 'y', 'width', 'height');
      // The corners can be set by CSS too; one that is not set is as the other.
      const {rx, ry} = getComputedStyle(element), [horizontal, vertical] = [rx, ry].map(radius => parseFloat(radius));
      const h = Math.min((horizontal || vertical) || 0, width / 2), v = Math.min((vertical || horizontal) || 0, height / 2);
      if (h && v) {
        const corner = (toX, toY) => `A ${h} ${v} 0 0 1 ${toX} ${toY}`;
        return `M ${x + h} ${y} H ${x + width - h} ${corner(x + width, y + v)} V ${y + height - v} ${corner(x + width - h, y + height)}
          H ${x + h} ${corner(x, y + height - v)} V ${y + v} ${corner(x + h, y)} Z`;
      }
      return `M ${x} ${y} H ${x + width} V ${y + height} H ${x} Z`;
    }
    case 'circle': case 'ellipse': {
      const [x, y, r, horizontal, vertical] = numbers(element, 'cx', 'cy', 'r', 'rx', 'ry'), rx = horizontal || r, ry = vertical || r;
      return `M ${x - rx} ${y} A ${rx} ${ry} 0 1 0 ${x + rx} ${y} A ${rx} ${ry} 0 1 0 ${x - rx} ${y} Z`;
    }
    default: return `M ${(element.getAttribute('points') ?? '').trim()}${element.localName === 'polygon' ? ' Z' : ''}`;
  }
}

const opacityOf = (element, root) => {
  let opacity = 1;
  for (let at = element; at !== root.parentElement; at = at.parentElement) opacity *= Number(getComputedStyle(at).opacity);
  return opacity;
};
/** The color of a fill or stroke, or null for none. A gradient (the links of a Sankey diagram) is one color in between. */
function paintOf(paint, svg) {
  if (!paint || paint === 'none') return null;
  const gradient = /^url\(["']?#([^"')]+)/.exec(paint);
  if (!gradient) return paint;
  const stops = [...svg.querySelectorAll(`[id="${CSS.escape(gradient[1])}"] stop`)].map(stop => getComputedStyle(stop).stopColor);
  return stops.length ? `color-mix(in srgb, ${stops[0]}, ${stops.at(-1)})` : null;
}

/**
 * The text of an SVG `text` element as lines of a label, one for each part with a style of its own, and each character
 * with its place. Turned text has an `angle` at the `x` and `y` of its start.
 */
function measureSvgText(element, matrix, svg, segmenter) {
  const scale = Math.hypot(matrix.a, matrix.b), turned = Math.abs(matrix.b) > 1e-6 * scale;
  // Spaces that a browser leaves out are no characters of the element; they are not counted here either.
  const all = element.textContent, count = element.getNumberOfChars(), exact = count === all.length;
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT), lines = [];
  let from = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = exact ? node.data : node.data.replace(/\s+/g, ' '), first = from;
    from += text.length;
    if (!text.trim() || first >= count) continue;
    const parent = node.parentElement, style = getComputedStyle(parent);
    const opacity = opacityOf(parent, svg) * Number(style.fillOpacity), color = paintOf(style.fill, svg);
    if (!color) continue;
    const origin = element.getStartPositionOfChar(first), place = matrix.transformPoint(origin);
    const [left, baseline] = turned ? [0, 0] : [place.x, place.y];
    const at = point => left + (point.x - origin.x) * scale, last = count - 1;
    const segments = Array.from(segmenter.segment(text), ({segment, index}) => ({text: segment,
      left: at(element.getStartPositionOfChar(Math.min(first + index, last))),
      right: at(element.getEndPositionOfChar(Math.min(first + index + segment.length - 1, last)))}));
    const size = parseFloat(parent.getAttribute('font-size') ?? style.fontSize) * scale;
    const decoration = parent.closest('[text-decoration]')?.getAttribute('text-decoration') ?? '';
    lines.push({left, right: segments.at(-1).right, top: baseline - size, height: size * 1.25, baseline,
      font: `${style.fontStyle} ${style.fontWeight} ${size}px ${style.fontFamily}`, size, bold: Number(style.fontWeight) >= 600,
      italic: style.fontStyle !== 'normal', color: opacity < 1 ? `color-mix(in srgb, ${color} ${opacity * 100}%, transparent)` : color,
      background: null, underline: decoration.includes('underline'), strike: decoration.includes('line-through'), href: null, segments,
      turn: turned ? {x: place.x, y: place.y, angle: Math.atan2(matrix.b, matrix.a)} : null});
  }
  return lines;
}

/**
 * The formulas (MathJax) and diagrams (Pele), drawn as SVG, as paths with the matrix that puts each into the layout, and
 * their text (for a formula what the math font lacks, such as Japanese) as lines like those of a label.
 */
function measureDrawings(area, stageRect, zoom, segmenter) {
  const paths = [], lines = [];
  for (const svg of area.querySelectorAll('.tp-math mjx-container > svg, .tp-diagram > svg, .callout-icon > svg, .callout-fold > svg')) {
    const box = svg.getBoundingClientRect(), view = svg.getAttribute('viewBox') ? svg.viewBox.baseVal : null;
    if (!box.width) continue;
    const scale = view ? box.width / view.width / zoom : 1;
    const left = (box.left - stageRect.left) / zoom - (view?.x ?? 0) * scale, top = (box.top - stageRect.top) / zoom - (view?.y ?? 0) * scale;
    const layout = new DOMMatrix([scale, 0, 0, scale, left, top]);
    // Both matrices hold the zoom and place of the tree on the screen, which this takes out again.
    const fromScreen = DOMMatrix.fromMatrix(svg.getScreenCTM()).inverse();
    const matrixOf = element => layout.multiply(fromScreen).multiply(DOMMatrix.fromMatrix(element.getScreenCTM()));
    for (const element of svg.querySelectorAll('path, line, rect, circle, ellipse, polygon, polyline, text')) {
      if (element.closest('defs')) continue;
      const matrix = matrixOf(element);
      if (element.localName === 'text') {
        lines.push(...measureSvgText(element, matrix, svg, segmenter));
        continue;
      }
      const style = getComputedStyle(element);
      const width = parseFloat(style.strokeWidth) || 0;
      const stroke = width ? paintOf(style.stroke, svg) : null, fill = paintOf(style.fill, svg);
      if (!stroke && !fill || style.visibility === 'hidden') continue;
      // The middle of a tall bracket is drawn through a window of its own.
      const view = element.parentElement.closest('svg');
      let clip = null;
      if (view !== svg && getComputedStyle(view).overflowX === 'hidden' && view.getAttribute('viewBox')) {
        const {x, y, width: w, height: h} = view.viewBox.baseVal, window = matrixOf(view);
        const a = window.transformPoint({x, y}), b = window.transformPoint({x: x + w, y: y + h});
        clip = {x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y)};
      }
      const dash = style.strokeDasharray === 'none' ? [] : style.strokeDasharray.split(/[ ,]+/).map(parseFloat);
      const opacity = opacityOf(element, svg);
      paths.push({d: pathData(element), matrix: [matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f],
        fill, fillOpacity: opacity * Number(style.fillOpacity), stroke, strokeOpacity: opacity * Number(style.strokeOpacity),
        width, dash, round: style.strokeLinecap === 'round', clip});
    }
  }
  return {paths, lines};
}

/**
 * The checkbox of a task as paths in its own box (0 to size), shared by the PDF and the PNG: a rounded square, white
 * with a grey border, or filled with the accent color and a white check mark when checked.
 * @param {{size: number, checked: boolean, color: string}} task
 */
export function taskShapes({size, checked, color}) {
  const radius = size * .2, inset = .5;
  const square = `M ${radius} ${inset} H ${size - radius} Q ${size - inset} ${inset} ${size - inset} ${radius}
    V ${size - radius} Q ${size - inset} ${size - inset} ${size - radius} ${size - inset}
    H ${radius} Q ${inset} ${size - inset} ${inset} ${size - radius} V ${radius} Q ${inset} ${inset} ${radius} ${inset} Z`;
  return checked
    ? {square, fill: color, border: color,
      check: {path: `M ${size * .22} ${size * .52} L ${size * .42} ${size * .72} L ${size * .78} ${size * .3}`,
        color: '#fff', width: size * .13}}
    : {square, fill: '#fff', border: '#767676', check: null};
}

export function measureTreeForExport(stage, nodes, zoom, included = null, includePhotos=false, imageScope=null) {
  const metrics = document.createElement('canvas').getContext('2d');
  if (!metrics) throw new Error('Text metrics are unavailable');
  const range = document.createRange();
  const segmenter = new Intl.Segmenter();
  const stageRect = stage.getBoundingClientRect();
  const paths = Array.from(stage.querySelectorAll('.wires path'));
  // Tree DOM writes one wire in the same order as each non-root view node. Do not raster-crop unrelated wires.
  const selectedWires = included ? nodes.filter(node=>node.parent).flatMap((node,index)=>
    included.has(node) && included.has(node.parent) ? [paths[index]] : []).filter(Boolean) : paths;
  const wires = selectedWires.map(wire => ({
    path: wire.getAttribute('d'),
    color: wire.getAttribute('stroke'),
    width: Number(wire.getAttribute('stroke-width'))
  }));
  const boxes = (included ? nodes.filter(node=>included.has(node)) : nodes).map(({element, x, y, w, h, source}) => {
    const label = element.querySelector('.label');
    const shown = label && !label.hidden;
    const body = element.querySelector('.node-body');
    const drawings = [...shown ? [label] : [], ...body ? [body] : []].map(area => measureDrawings(area, stageRect, zoom, segmenter));
    const photoSlots=includePhotos?[...element.querySelectorAll('.tree-markdown-image-slot')].flatMap(slot=>{
      const target=treeImageTargets.get(slot),r=slot.getBoundingClientRect(),visible=displayedTreeImages.get(slot);
      const displayed=visible&&visible.scope===imageScope&&visible.image.isConnected&&visible.image.complete&&visible.image.naturalWidth>0?visible.blob:null;
      return target&&r.width&&r.height?[{slot,target,displayed,x:(r.left-stageRect.left)/zoom,y:(r.top-stageRect.top)/zoom,
        w:r.width/zoom,h:r.height/zoom}]:[];
    }):null;
    return {x, y, w, h, ...photoSlots&&{photoSlots}, radius: source.type === 'virtual' && !shown ? 4 : 6,
      color: getComputedStyle(element).getPropertyValue('--node-background').trim(),
      shapes: body ? measureShapes(body, stageRect, zoom, metrics) : [],
      tasks: [...shown ? measureTasks(label, stageRect, zoom) : [], ...body ? measureTasks(body, stageRect, zoom) : []],
      paths: drawings.flatMap(({paths}) => paths),
      lines: [...drawings.flatMap(({lines}) => lines), ...label ? measureLabel(label, stageRect, zoom, metrics, range, segmenter,includePhotos) : [],
        ...body ? measureLabel(body, stageRect, zoom, metrics, range, segmenter,includePhotos) : []]};
  });
  return {wires, boxes};
}
