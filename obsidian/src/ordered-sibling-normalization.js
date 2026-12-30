// @ts-check
import {parseDocument} from '../../src/engine.js';

/** @typedef {import('../../src/engine.js').ParsedDocument} ParsedDocument @typedef {import('../../src/engine.js').MarkdownNode} MarkdownNode */

/** @param {MarkdownNode} node */
const bodyOf = node => node.type === 'block' ? undefined : node.body;

/**
 * Only a synchronous host rewrite of the already-applied sibling edit may use this path.
 * @param {ParsedDocument} planned @param {string} text @param {number} focusOffset
 * @returns {ParsedDocument | null}
 */
export function reconcileOrderedSiblingSwap(planned, text, focusOffset) {
  const moved = planned.nodes.find(node => node.start === focusOffset || node.titleStart === focusOffset);
  if (moved?.type !== 'item') return null;
  /** @type {ParsedDocument} */
  let actual;
  try { actual = parseDocument(text, {blocks: planned.hasBlocks, obsidian: planned.obsidian}); }
  catch { return null; }
  /** @param {MarkdownNode[]} nodes */
  const index = nodes => new Map(nodes.map((node, i) => [node, i]));
  const beforeIndex = index(planned.nodes), afterIndex = index(actual.nodes);
  if (planned.nodes.length !== actual.nodes.length) return null;
  /** @type {[number, number, number, number][]} */
  const markers = [];
  for (const [i, a] of planned.nodes.entries()) {
    const b = actual.nodes[i];
    if (a.type !== b.type || a.raw !== b.raw || a.depth !== b.depth ||
        (a.parent ? beforeIndex.get(a.parent) : undefined) !== (b.parent ? afterIndex.get(b.parent) : undefined) ||
        bodyOf(a)?.kind !== bodyOf(b)?.kind || bodyOf(a)?.raw !== bodyOf(b)?.raw ||
        (a.type === 'block' && b.type === 'block' && a.kind !== b.kind)) return null;
    if (a.type !== 'item' || b.type !== 'item') continue;
    if (a.marker === b.marker) continue;
    // Only the moved item's own sibling group can be renumbered by this swap.
    if (a.parent !== moved.parent || a.blockPrefix !== moved.blockPrefix || a.indent !== moved.indent) return null;
    if (!/^\d{1,9}[.)]$/.test(a.marker) || !/^\d{1,9}[.)]$/.test(b.marker) ||
        a.marker.at(-1) !== b.marker.at(-1)) return null;
    const p = a.ast.position?.start.offset, q = b.ast.position?.start.offset;
    if (p == null || q == null || !planned.text.startsWith(a.marker, p) ||
        !text.startsWith(b.marker, q)) return null;
    // Do not treat renumbering elsewhere in the note as part of this swap.
    const between = planned.text.slice(Math.min(p, focusOffset), Math.max(p, focusOffset));
    if (/\n[ \t\r]*\n/.test(between)) return null;
    markers.push([p, q, a.marker.length - 1, b.marker.length - 1]);
  }
  let p = 0, q = 0, focus = focusOffset;
  for (const [a, b, oldLength, newLength] of markers.sort((x, y) => x[0] - y[0])) {
    if (a < p || b < q || planned.text.slice(p, a) !== text.slice(q, b)) return null;
    if (focusOffset >= a + oldLength) focus += newLength - oldLength;
    else if (focusOffset > a) return null;
    p = a + oldLength;
    q = b + newLength;
  }
  if (!markers.length || planned.text.slice(p) !== text.slice(q)) return null;
  return {...actual, treeFocusOffset: focus};
}
