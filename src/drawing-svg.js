/**
 * Saves one drawn Mermaid diagram or formula of a tree as an SVG file of its own (docs/SPEC.md#本文のブロック, #355), in
 * both versions. The file is made from the drawing on the page: the colors, fonts and line widths it has there, which come
 * from the tree's style sheet and CSS variables, are written into its elements, so it looks the same when opened alone.
 * The node's frame, the wires, the background and other nodes are not in it, and neither are links, scripts, style
 * sheets or anything else that would load or run.
 */

const svgNamespace = 'http://www.w3.org/2000/svg';
/** The drawings that can be saved: a Mermaid diagram that was drawn, and a formula (a formula that could not be drawn is code). */
export const drawingSelector = '.tp-diagram[data-diagram="drawn"], .tp-math';

// Properties that children inherit: written where an element's value differs from the one it inherits.
const inherited = ['fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-dasharray',
  'stroke-dashoffset', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'paint-order', 'font-family', 'font-size',
  'font-style', 'font-weight', 'text-anchor', 'dominant-baseline', 'letter-spacing', 'word-spacing', 'visibility', 'direction'];
// What a file shows for an inherited property that it leaves out. The drawing's font is always written.
const initial = {fill: '#000000', 'fill-opacity': '1', 'fill-rule': 'nonzero', stroke: 'none', 'stroke-width': '1',
  'stroke-opacity': '1', 'stroke-dasharray': 'none', 'stroke-dashoffset': '0', 'stroke-linecap': 'butt', 'stroke-linejoin': 'miter',
  'stroke-miterlimit': '4', 'paint-order': 'normal', 'font-style': 'normal', 'font-weight': '400', 'text-anchor': 'start',
  'dominant-baseline': 'auto', 'letter-spacing': 'normal', 'word-spacing': '0', visibility: 'visible', direction: 'ltr'};
// Properties that are not inherited, with the value they have when the attribute is left out. Only a hidden element
// needs `display`.
const own = {opacity: '1', 'stop-color': '#000000', 'stop-opacity': '1'};
// Elements that are never drawn by themselves, whose computed `display` says nothing.
const undrawn = new Set(['title', 'desc', 'metadata', 'defs', 'linearGradient', 'radialGradient', 'stop', 'marker', 'clipPath',
  'mask', 'pattern', 'symbol', 'filter']);
const lengths = new Set(['stroke-width', 'stroke-dasharray', 'stroke-dashoffset', 'font-size', 'letter-spacing', 'word-spacing', 'rx', 'ry']);
// The SVG elements a file keeps: shapes, text, groups, and the paint servers, markers, clips and masks they refer to.
// Anything else (scripts, styles, links, images, foreign content, animations, filters, fonts) is removed with its content;
// a link is unwrapped first, so its text stays.
export const keptElements = new Set(['svg', 'g', 'defs', 'title', 'desc', 'path', 'line', 'rect', 'circle', 'ellipse', 'polygon',
  'polyline', 'text', 'tspan', 'textPath', 'use', 'symbol', 'linearGradient', 'radialGradient', 'stop', 'marker', 'clipPath',
  'mask', 'pattern']);
// The attributes a file keeps: geometry, references inside it, and presentation (written by writeStyles). Event
// handlers, classes, styles, `data-*`, ARIA and the like describe the page rather than the drawing.
export const keptAttributes = new Set(['id', 'xmlns', 'xml:space', 'viewBox', 'preserveAspectRatio', 'x', 'y', 'x1', 'y1', 'x2', 'y2',
  'cx', 'cy', 'r', 'rx', 'ry', 'fx', 'fy', 'fr', 'width', 'height', 'd', 'points', 'pathLength', 'transform', 'dx', 'dy', 'rotate',
  'textLength', 'lengthAdjust', 'startOffset', 'method', 'spacing', 'side', 'href', 'xlink:href', 'offset', 'gradientUnits',
  'gradientTransform', 'spreadMethod', 'markerWidth', 'markerHeight', 'markerUnits', 'refX', 'refY', 'orient', 'clipPathUnits',
  'maskUnits', 'maskContentUnits', 'patternUnits', 'patternContentUnits', 'patternTransform', 'clip-path', 'clip-rule', 'mask',
  'marker-start', 'marker-mid', 'marker-end', 'overflow', 'display', 'opacity', 'stop-color', 'stop-opacity', ...inherited]);

/**
 * Whether a context menu event comes from the keyboard (the context menu key, Shift+F10) rather than a pointer. Its
 * target is then the focused node, and it has no pointer position of its own.
 * @param {MouseEvent} event
 */
export function fromKeyboard(event) {
  const type = /** @type {PointerEvent} */ (event).pointerType;
  return type === undefined ? event.button !== 2 && !event.buttons : type === '';
}

/**
 * The drawings that a context menu on `target` can save. With a pointer: the diagram or formula under it, or the only one
 * in a node that shows nothing else (a Mermaid block or a block formula, pressed beside the drawing); never one under a
 * button or a field. From the keyboard: every drawing of the focused node, in order, so a formula in a paragraph can be
 * chosen without a pointer.
 * @param {Element} target @param {boolean} keyboard
 * @returns {{element: Element, kind: 'diagram' | 'formula'}[]}
 */
export function drawingsAt(target, keyboard = false) {
  const found = element => ({element, kind: /** @type {'diagram' | 'formula'} */ (element.matches('.tp-diagram') ? 'diagram' : 'formula')});
  const node = target.closest('.node');
  if (keyboard) {
    if (!node || target.closest('input, textarea, [contenteditable="true"]')) return [];
    return [...node.querySelectorAll(drawingSelector)].filter(drawingSvgElement).map(found);
  }
  // A node's buttons (its toolbar can lie over a neighbour) and editors are not the drawing.
  if (target.closest('button, input, textarea, [contenteditable="true"]')) return [];
  let element = target.closest(drawingSelector);
  if (!element) {
    const body = node?.querySelector('.node-body');
    const label = node?.querySelector('.label');
    if (!body || label && !label.hidden && label.textContent.trim()) return [];
    const drawings = body.querySelectorAll(drawingSelector);
    if (drawings.length !== 1) return [];
    const rest = /** @type {Element} */ (body.cloneNode(true));
    for (const drawing of rest.querySelectorAll(drawingSelector)) drawing.remove();
    if (rest.textContent.trim() || rest.querySelector('img, input, table, hr')) return [];
    element = drawings[0];
  }
  return drawingSvgElement(element) ? [found(element)] : [];
}

/** @param {Element} element */
function drawingSvgElement(element) {
  return element.matches('.tp-diagram') ? element.querySelector(':scope > svg') : element.querySelector('mjx-container > svg');
}

/**
 * A drawing of the page (from drawingAt) as the text of a standalone SVG file.
 * @param {Element} element @returns {string}
 */
export function drawingSvg(element) {
  const live = /** @type {SVGSVGElement} */ (drawingSvgElement(element));
  if (!live) throw new Error('No drawing');
  const copy = /** @type {SVGSVGElement} */ (live.cloneNode(true));
  const context = {canvas: element.ownerDocument.createElement('canvas').getContext('2d')};
  writeStyles(live, copy, null, context);
  clean(copy);
  // Measure a standalone Mermaid file without the on-screen zoom paint hint.
  const mark = element.matches('.tp-diagram') && !element.hasAttribute('data-measuring-drawing');
  if (mark) element.setAttribute('data-measuring-drawing', '');
  try {
    frame(live, copy);
  } finally {
    if (mark) element.removeAttribute('data-measuring-drawing');
  }
  copy.setAttribute('xmlns', svgNamespace);
  const label = element.getAttribute('aria-label');
  if (label && !copy.querySelector(':scope > title')) {
    const title = copy.ownerDocument.createElementNS(svgNamespace, 'title');
    title.textContent = label;
    copy.prepend(title);
  }
  return '<?xml version="1.0" encoding="UTF-8"?>\n' + new XMLSerializer().serializeToString(copy) + '\n';
}

/**
 * Writes the computed style of `live` and its children onto `copy` as presentation attributes, which need no style
 * sheet. `parent` holds the values `copy` inherits in the file. A link is unwrapped later, so its children inherit from
 * its parent.
 * @param {Element} live @param {Element} copy @param {Record<string, string> | null} parent @param {{canvas: CanvasRenderingContext2D | null}} context
 */
function writeStyles(live, copy, parent, context) {
  const unwrapped = live.localName === 'a';
  let values = parent;
  if (!unwrapped) {
    const style = getComputedStyle(live);
    values = {};
    for (const name of inherited) values[name] = value(style, name);
    const fill = paint(values.fill, context), stroke = paint(values.stroke, context);
    values.fill = fill.paint;
    values['fill-opacity'] = multiply(values['fill-opacity'], fill.alpha);
    values.stroke = stroke.paint;
    values['stroke-opacity'] = multiply(values['stroke-opacity'], stroke.alpha);
    for (const name of [...inherited, ...Object.keys(own), 'display', 'rx', 'ry', 'overflow']) copy.removeAttribute(name);
    for (const name of inherited) if (values[name] !== (parent ? parent[name] : initial[name])) copy.setAttribute(name, values[name]);
    if (style.display === 'none' && !undrawn.has(live.localName) && !live.closest('defs')) copy.setAttribute('display', 'none');
    for (const [name, fallback] of Object.entries(own)) {
      if (name.startsWith('stop') && live.localName !== 'stop') continue;
      let current = value(style, name);
      if (name === 'stop-color') {
        const color = paint(current, context);
        current = color.paint;
        if (color.alpha !== 1) copy.setAttribute('stop-opacity', multiply(value(style, 'stop-opacity'), color.alpha));
      }
      if (current !== fallback && !(name === 'stop-opacity' && copy.hasAttribute(name))) copy.setAttribute(name, current);
    }
    // References to clips, masks and markers, as attributes that point inside the drawing (clean drops any other).
    for (const name of ['clip-path', 'mask', 'marker-start', 'marker-mid', 'marker-end']) {
      copy.removeAttribute(name);
      const reference = value(style, name);
      if (reference && reference !== 'none') copy.setAttribute(name, paint(reference, context).paint);
    }
    // Rounded corners can come from CSS (`rx: var(…)`), which the attribute then has to carry.
    if (live.localName === 'rect' || live.localName === 'ellipse') {
      for (const name of ['rx', 'ry']) {
        const radius = value(style, name);
        if (radius !== 'auto') copy.setAttribute(name, radius);
      }
    }
    // A nested drawing (a part of a formula) clips to its box unless the page lets it overflow.
    if (live.localName === 'svg' && parent && style.overflow === 'visible') copy.setAttribute('overflow', 'visible');
  }
  for (let index = 0; index < live.children.length; index++) {
    writeStyles(live.children[index], copy.children[index], values, context);
  }
}

/** @param {CSSStyleDeclaration} style @param {string} name */
function value(style, name) {
  const text = style.getPropertyValue(name).trim();
  return lengths.has(name) ? text.replace(/(-?[\d.]+(?:e-?\d+)?)px\b/g, '$1') : text;
}

/** @param {string} opacity @param {number} alpha */
function multiply(opacity, alpha) {
  if (alpha === 1) return opacity;
  return String(Math.round(Number(opacity || 1) * alpha * 1000) / 1000);
}

/**
 * A paint as an SVG 1.1 value (a hex color, `none` or a reference to an element of the drawing) and the alpha of its
 * color, which goes into the opacity, since some programs do not read `rgba()` or `color()` in SVG.
 * @param {string} text @param {{canvas: CanvasRenderingContext2D | null}} context
 * @returns {{paint: string, alpha: number}}
 */
function paint(text, context) {
  if (!text || text === 'none') return {paint: 'none', alpha: 1};
  const reference = /^url\(["']?[^#"')]*#([^"')]+)["']?\)/.exec(text);
  if (reference) return {paint: `url(#${reference[1]})`, alpha: 1};
  const color = parseColor(text) ?? parseColor(normalized(text, context));
  if (!color) return {paint: text, alpha: 1};
  const hex = '#' + color.slice(0, 3).map(part => Math.round(Math.min(255, Math.max(0, part))).toString(16).padStart(2, '0')).join('');
  return color[3] === 0 ? {paint: 'none', alpha: 1} : {paint: hex, alpha: Math.round(color[3] * 1000) / 1000};
}

/** A color in another notation, as the canvas writes it. */
function normalized(text, context) {
  if (!context.canvas) return '';
  context.canvas.fillStyle = '#000000';
  context.canvas.fillStyle = text;
  return String(context.canvas.fillStyle);
}

/** `rgb()`, `rgba()`, `color(srgb …)` and `#rrggbb` as red, green and blue from 0 to 255 and alpha from 0 to 1. */
function parseColor(text) {
  let match = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(text);
  if (match) return [Number(match[1]), Number(match[2]), Number(match[3]), alphaOf(match[4])];
  match = /^color\(srgb\s+(-?[\d.e-]+)\s+(-?[\d.e-]+)\s+(-?[\d.e-]+)(?:\s*\/\s*([\d.]+%?))?\s*\)$/.exec(text);
  if (match) return [Number(match[1]) * 255, Number(match[2]) * 255, Number(match[3]) * 255, alphaOf(match[4])];
  match = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(text);
  if (match) return [parseInt(match[1], 16), parseInt(match[2], 16), parseInt(match[3], 16), 1];
  return null;
}

/** @param {string | undefined} text */
const alphaOf = text => text === undefined ? 1 : text.endsWith('%') ? Number(text.slice(0, -1)) / 100 : Number(text);

/**
 * Leaves only what draws (keptElements, keptAttributes), and only references that are resolved inside the file: a
 * `url(#…)` or `#…` that names no element of the file, or any other URL, is removed with its attribute.
 * @param {Element} root
 */
function clean(root) {
  for (const link of [...root.querySelectorAll('a')].reverse()) link.replaceWith(...link.childNodes);
  for (const element of [...root.querySelectorAll('*')]) {
    if (element.namespaceURI !== svgNamespace || !keptElements.has(element.localName)) element.remove();
  }
  const elements = [root, ...root.querySelectorAll('*')];
  const ids = new Set(elements.map(element => element.id).filter(Boolean));
  for (const element of elements) {
    for (const {name, value: text} of [...element.attributes]) {
      const references = [...text.matchAll(/url\(\s*['"]?([^'")]*)['"]?\s*\)/gi)].map(match => match[1]);
      if (name === 'href' || name === 'xlink:href') references.push(text);
      const outside = references.some(reference => !reference.startsWith('#') || !ids.has(reference.slice(1)));
      if (!keptAttributes.has(name) || outside || /\bvar\(|javascript:|expression\(/i.test(text)) element.removeAttribute(name);
    }
  }
}

/**
 * Sizes the file to the drawing, in the size it has in the tree at 100%. The box of every shape and text is taken with
 * the width of its line (its joins and caps included) and the markers at its ends, in the drawing's own units, and added
 * to the drawing's box, so nothing that reaches past it is cut off. A margin of 1px is left around it.
 * @param {SVGSVGElement} live @param {SVGSVGElement} copy
 */
function frame(live, copy) {
  const style = getComputedStyle(live);
  const width = parseFloat(style.width) || live.getBoundingClientRect().width;
  const height = parseFloat(style.height) || live.getBoundingClientRect().height;
  const view = live.getAttribute('viewBox') ? live.viewBox.baseVal : null;
  const box = view && view.width && view.height ? {x: view.x, y: view.y, width: view.width, height: view.height} : {x: 0, y: 0, width, height};
  const unit = box.width / width || 1;
  let left = box.x, top = box.y, right = box.x + box.width, bottom = box.y + box.height;
  for (const [x, y] of contentCorners(live)) {
    left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x); bottom = Math.max(bottom, y);
  }
  const margin = unit;
  left -= margin; top -= margin; right += margin; bottom += margin;
  const round = number => String(Math.round(number * 1000) / 1000);
  copy.setAttribute('viewBox', [left, top, right - left, bottom - top].map(round).join(' '));
  copy.setAttribute('width', round((right - left) / unit));
  copy.setAttribute('height', round((bottom - top) / unit));
  copy.removeAttribute('preserveAspectRatio');
  copy.removeAttribute('x');
  copy.removeAttribute('y');
}

/**
 * The corners of what each shape and text of a drawing paints, in the units of the drawing's `viewBox`.
 * @param {SVGSVGElement} live @returns {[number, number][]}
 */
function contentCorners(live) {
  const toDrawing = live.getScreenCTM()?.inverse();
  if (!toDrawing) return [];
  const corners = [];
  for (const element of /** @type {NodeListOf<SVGGraphicsElement>} */ (live.querySelectorAll('path, line, rect, circle, ellipse, polygon, polyline, text, use'))) {
    if (element.closest('defs, marker, clipPath, mask, pattern, symbol')) continue;
    const style = getComputedStyle(element);
    if (style.display === 'none' || style.visibility !== 'visible') continue;
    let shape, matrix;
    try {
      shape = element.getBBox();
      matrix = element.getScreenCTM();
    } catch {
      continue;
    }
    if (!matrix) continue;
    const reach = paintedReach(element, style, live);
    if (!shape.width && !shape.height && !reach) continue;
    const toLive = toDrawing.multiply(matrix);
    for (const [x, y] of [[shape.x - reach, shape.y - reach], [shape.x + shape.width + reach, shape.y - reach],
      [shape.x - reach, shape.y + shape.height + reach], [shape.x + shape.width + reach, shape.y + shape.height + reach]]) {
      const point = new DOMPoint(x, y).matrixTransform(toLive);
      corners.push([point.x, point.y]);
    }
  }
  return corners;
}

/**
 * How far a shape paints past its geometry, in its own units: half its line, which a miter join can lengthen up to the
 * miter limit and a square cap by √2, or the size of a marker at its ends, whichever is larger.
 * @param {Element} element @param {CSSStyleDeclaration} style @param {Element} live
 */
function paintedReach(element, style, live) {
  const line = style.stroke && style.stroke !== 'none' ? parseFloat(style.strokeWidth) || 0 : 0;
  const join = style.strokeLinejoin.startsWith('miter') ? Math.max(1, parseFloat(style.strokeMiterlimit) || 4) : 1;
  const cap = style.strokeLinecap === 'square' ? Math.SQRT2 : 1;
  let reach = line / 2 * Math.max(join, cap);
  for (const name of ['marker-start', 'marker-mid', 'marker-end']) {
    const id = /url\(\s*['"]?[^#'")]*#([^'")]+)/.exec(style.getPropertyValue(name))?.[1];
    const marker = id && [...live.querySelectorAll('marker')].find(each => each.id === id);
    if (!marker) continue;
    const size = (name => parseFloat(marker.getAttribute(name) ?? '3') || 3);
    const scale = marker.getAttribute('markerUnits') === 'userSpaceOnUse' ? 1 : Math.max(line, 1);
    reach = Math.max(reach, Math.hypot(size('markerWidth'), size('markerHeight')) * scale);
  }
  return reach;
}

/**
 * The tree's own menu for a drawing, opened by a right click (or the context menu key) where the host has no menu of
 * its own (the Web version; Obsidian shows its native menu). It has one item per action. The arrow keys move between
 * them; Escape closes it and returns to the node, Tab and Shift+Tab close it and go on from the node; a press elsewhere,
 * focus leaving it or the tree moving close it too.
 * @param {HTMLElement} viewport @param {HTMLElement} menu @param {AbortSignal} signal
 */
export function createDrawingMenu(viewport, menu, signal, {preferBounded=false}={}) {
  const document = viewport.ownerDocument;
  /** @type {Element | null} */
  let returnTo = null;
  /** @typedef {{label: string, run: () => void, children?: Array<{label: string, run: () => void}>}} MenuItem */
  /** @type {Map<HTMLButtonElement, MenuItem>} */
  let actions = new Map();
  /** @type {HTMLButtonElement | null} */
  let parentButton = null;
  /** @type {HTMLElement | null} */
  let submenu = null;
  const menuGap = 4;
  let origin = {left:0,top:0}, formatMenu = false;

  function positionRoot() {
    const bounds=viewport.getBoundingClientRect();
    const gap=formatMenu?menuGap:6;
    if(formatMenu){
      menu.style.maxWidth=Math.max(1,bounds.width-gap*2)+'px';
      menu.style.maxHeight=Math.max(1,bounds.height-gap*2)+'px';
      menu.classList.toggle('drawing-menu-scroll',menu.scrollHeight>menu.clientHeight);
    }else{
      menu.style.maxWidth='';menu.style.maxHeight='';
      menu.classList.remove('drawing-menu-scroll');
    }
    const clamp=(x,size,room)=>Math.max(gap,Math.min(x,room-size-gap));
    menu.style.transform='translate('+clamp(origin.left-bounds.left,menu.offsetWidth,bounds.width)+'px,'+
      clamp(origin.top-bounds.top,menu.offsetHeight,bounds.height)+'px)';
  }

  function closeSubmenu(focusParent = false) {
    const trigger = parentButton;
    const previous = submenu;
    parentButton = null;
    submenu = null;
    if (!previous) return;
    trigger?.setAttribute('aria-expanded', 'false');
    if (focusParent) trigger?.focus({preventScroll: true});
    for (const item of previous.querySelectorAll('button')) actions.delete(item);
    previous.remove();
    if(menu.classList.contains('drawing-menu-inline')){
      menu.classList.remove('drawing-menu-inline');
      if(!menu.hidden)positionRoot();
    }
  }

  function close(returnFocus = false) {
    if (menu.hidden) return;
    menu.hidden = true;
    closeSubmenu();
    menu.replaceChildren();
    actions = new Map();
    const previous = returnTo;
    returnTo = null;
    if (returnFocus && previous instanceof HTMLElement && previous.isConnected) previous.focus({preventScroll: true});
  }

  /** @param {MenuItem} item */
  function makeButton(item) {
    const button = document.createElement('button');
    button.type = 'button';
    if(formatMenu)button.tabIndex = -1;
    button.setAttribute('role', 'menuitem');
    button.textContent = item.label;
    if (item.children?.length) {
      button.setAttribute('aria-haspopup', 'menu');
      button.setAttribute('aria-expanded', 'false');
    }
    actions.set(button, item);
    return button;
  }

  /** @param {HTMLButtonElement} trigger @param {MenuItem} item */
  function openSubmenu(trigger, item) {
    if (!item.children?.length) return;
    if (parentButton === trigger) {
      /** @type {HTMLElement | null} */ (submenu?.firstElementChild)?.focus({preventScroll: true});
      return;
    }
    closeSubmenu();
    const popup = document.createElement('div');
    popup.className = 'drawing-menu drawing-submenu';
    popup.setAttribute('role', 'menu');
    popup.setAttribute('aria-label', item.label);
    popup.replaceChildren(...item.children.map(makeButton));
    menu.append(popup);
    parentButton = trigger;
    submenu = popup;
    trigger.setAttribute('aria-expanded', 'true');
    const bounds=viewport.getBoundingClientRect(), box=menu.getBoundingClientRect();
    const fitsRight=bounds.right-box.right>=popup.offsetWidth+menuGap*2;
    const fitsLeft=box.left-bounds.left>=popup.offsetWidth+menuGap*2;
    if(!menu.classList.contains('drawing-menu-scroll') && (fitsRight||fitsLeft) && popup.offsetHeight+menuGap*2<=bounds.height){
      popup.style.left=(fitsRight?box.width+menuGap:-(popup.offsetWidth+menuGap))+'px';
      popup.style.top=Math.max(bounds.top-box.top+menuGap,
        Math.min(trigger.offsetTop-4,bounds.bottom-box.top-popup.offsetHeight-menuGap))+'px';
    }else{
      // If neither side fits without overlapping the root, expand directly below the trigger.
      menu.classList.add('drawing-menu-inline');
      popup.classList.add('drawing-submenu-inline');
      trigger.after(popup);
      positionRoot();
    }
    /** @type {HTMLElement | null} */ (popup.firstElementChild)?.focus({preventScroll:!(menu.classList.contains('drawing-menu-inline')||menu.classList.contains('drawing-menu-scroll'))});
  }

  /**
   * @param {MouseEvent} event @param {Element} anchor where the menu opens from the keyboard (the node)
   * @param {MenuItem[]} items @param {Element | null} opener where Escape and Tab go from: the node
   */
  function open(event, anchor, items, opener) {
    close();
    returnTo = opener ?? document.activeElement;
    actions = new Map();
    formatMenu=preferBounded||items.some(item=>item.children?.length);
    menu.classList.toggle('drawing-format-menu',formatMenu);
    menu.replaceChildren(...items.map(makeButton));
    menu.hidden = false;
    // Keyboard opens below the node; mouse opens at the pointer.
    origin = fromKeyboard(event) ? (({left, top, height}) => ({left, top: top + Math.min(height, 24)}))(anchor.getBoundingClientRect())
      : {left: event.clientX, top: event.clientY};
    positionRoot();
    /** @type {HTMLElement | null} */ (menu.firstElementChild)?.focus({preventScroll: true});
  }

  menu.addEventListener('click', event => {
    const button = /** @type {HTMLButtonElement | null} */ (event.target instanceof Element ? event.target.closest('button') : null);
    const item = button && actions.get(button);
    if (!button || !item) return;
    event.preventDefault();
    event.stopPropagation();
    if (item.children?.length) openSubmenu(button, item);
    else {
      close(true);
      item.run();
    }
  }, {signal});
  menu.addEventListener('keydown', event => {
    if (menu.hidden) return;
    const current = /** @type {HTMLButtonElement | null} */ (document.activeElement);
    const inSubmenu = !!(current && submenu?.contains(current));
    const items = [...(inSubmenu ? submenu : menu).querySelectorAll(':scope > button')];
    const index = items.indexOf(current);
    const item = current && actions.get(current);
    if (event.key === 'Escape' || (inSubmenu && event.key === 'ArrowLeft')) {
      event.preventDefault();
      event.stopPropagation();
      if (inSubmenu) closeSubmenu(true);
      else close(true);
    } else if (event.key === 'Tab') {
      // Leave the menu from the invoking node, not from its temporary elements.
      close(true);
    } else if (event.key === 'ArrowRight' && current && item?.children?.length) {
      event.preventDefault();
      event.stopPropagation();
      openSubmenu(current, item);
    } else if (['ArrowDown', 'ArrowUp'].includes(event.key) || (formatMenu&&['Home','End'].includes(event.key))) {
      event.preventDefault();
      if(formatMenu)event.stopPropagation();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
        : (index + step + items.length) % items.length;
      if (!inSubmenu && submenu) closeSubmenu();
      if(formatMenu)items[next]?.focus({preventScroll:!(menu.classList.contains('drawing-menu-inline')||menu.classList.contains('drawing-menu-scroll'))});
      else items[next]?.focus();
    }
  }, {signal});
  menu.addEventListener('contextmenu', event => event.preventDefault(), {signal});
  menu.addEventListener('focusout', event => {
    if (event.relatedTarget instanceof Node && !menu.contains(event.relatedTarget)) close();
  }, {signal});
  document.addEventListener('pointerdown', event => {
    if (!menu.hidden && !(event.target instanceof Node && menu.contains(event.target))) close();
  }, {capture: true, signal});
  return {open, close};
}
