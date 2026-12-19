/**
 * Draws Mermaid diagrams as SVG (docs/SPEC.md#本文のブロック) with Pele, the renderer of Obsidian's own notes. Its SVG has
 * only shapes and text for PDF and PNG exports. Treepad attaches approved links after drawing. Loaded by diagram.js when a document first needs it.
 */
import {detectType, parse, render as renderDiagram} from 'pele';
import {attachSequenceLinkControls, diagramWebDestinations, preserveSequenceLinkFragments, rebuildDiagramLinks, sequenceActorDestinations} from './diagram-links.js';

const monospace = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
/** @type {Map<string, {svg: string, destinations: Map<string, number>, menus: ReturnType<typeof sequenceActorDestinations>} | null>} */
const drawn = new Map();
let count = 0;

/**
 * A diagram as an SVG element, or null when it is no valid Mermaid. The text of a diagram is measured in `font`, the
 * font family of the tree. Images are disabled, and no renderer-generated anchor is attached to the live page.
 * @param {string} source @param {string} font @returns {Element | null}
 */
export function render(source, font) {
  const key = `${font}\n${source}`;
  let drawing = drawn.get(key);
  if (drawing === undefined) {
    drawing = convert(source, font);
    if (drawn.size > 200) drawn.clear();
    drawn.set(key, drawing);
  }
  if (!drawing) return null;
  const parsed = new DOMParser().parseFromString(drawing.svg, 'image/svg+xml');
  if (parsed.querySelector('parsererror')) return null;
  // The XML document is detached. Replace all native anchors before importing any of its nodes.
  rebuildDiagramLinks(parsed.documentElement, drawing.destinations);
  const element = /** @type {SVGSVGElement} */ (/** @type {unknown} */ (document.importNode(parsed.documentElement, true)));
  separateIds(element);
  attachSequenceLinkControls(element, drawing.menus);
  element.style.setProperty('--pele-font', font);
  element.style.setProperty('--pele-font-mono', monospace);
  return element;
}

/**
 * Gives a drawing IDs of its own: those of a hidden one (another tab, a dialog) would not work for it. Only IDs and
 * the attributes that refer to them change, never text.
 * @param {Element} root
 */
function separateIds(root) {
  const ids = new Map();
  count++;
  for (const element of root.querySelectorAll('[id]')) {
    ids.set(element.id, `${element.id}-${count}`);
    element.id = ids.get(element.id);
  }
  if (!ids.size) return;
  for (const name of ['fill', 'stroke', 'aria-labelledby', 'aria-describedby']) {
    for (const element of [root, ...root.querySelectorAll(`[${name}]`)]) {
      const value = element.getAttribute(name);
      if (value) element.setAttribute(name, value.replace(/[\w-]+/g, word => ids.get(word) ?? word));
    }
  }
}

function convert(source, font) {
  try {
    const sequence = detectType(source) === 'sequence' ? preserveSequenceLinkFragments(source) : null;
    const model = parse(sequence?.source ?? source);
    const {svg, links} = renderDiagram(model, {fontFamily: font, fontFamilyMono: monospace, fontSize: 13,
      idPrefix: 'treepad-diagram', responsive: false, links: true, linkSchemes: ['http', 'https'], images: false});
    return {svg, destinations: diagramWebDestinations(links), menus: sequenceActorDestinations(model, sequence?.restore)};
  } catch {
    return null;
  }
}
