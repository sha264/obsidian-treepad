import {nodeControlIcons} from './subtree-clipboard.js';

export const clipboardControls = {
  copy: ['copySubtree', 'copyAll'],
  cut: ['cutSubtree', 'cutAll'],
  paste: ['pasteAsChild', 'pasteAtRoot']
};

/** @param {HTMLElement} button @param {keyof typeof nodeControlIcons} type */
export function appendControlIcon(button, type) {
  const document = button.ownerDocument;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 18 18');
  svg.setAttribute('aria-hidden', 'true');
  const mark = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  mark.classList.add('control-mark');
  mark.setAttribute('d', nodeControlIcons[type]);
  svg.append(mark);
  button.append(svg);
}

/** @param {string} className @param {() => void} change */
export function makeTaskCheckbox(className, change) {
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.className = className;
  for (const type of ['pointerdown', 'click', 'dblclick']) checkbox.addEventListener(type, event => event.stopPropagation());
  checkbox.addEventListener('change', change);
  return checkbox;
}

/**
 * Sizes a node's field to its text: two layouts, the width of the text and then the height it takes at that width. The
 * line height is read with the first, before anything is written (each read after a write lays the page out again).
 * @param {HTMLTextAreaElement} input @param {HTMLElement} field @param {HTMLElement} measure
 */
export function fitNodeInput(input, field, measure) {
  if (measure.textContent !== input.value) measure.textContent = input.value;
  const width = input.value ? measure.offsetWidth + 2 : 24, line = parseFloat(getComputedStyle(input).lineHeight);
  field.style.width = Math.min(230, width) + 'px';
  input.style.height = 'auto';
  // A temporary scrollbar would narrow the input and add lines to the measured height.
  input.style.overflow = 'hidden';
  input.style.height = Math.min(160, Math.max(line, input.scrollHeight)) + 'px';
  input.style.removeProperty('overflow');
}
