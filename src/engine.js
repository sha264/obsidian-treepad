/**
 * Treepad's platform-independent Markdown engine.
 * No browser API. Tree commands describe exact ranges in the parsed source.
 */
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkFrontmatter from 'remark-frontmatter';
import {translate} from './messages.js';

const parser = unified().use(remarkParse).use(remarkGfm).use(remarkFrontmatter, ['yaml', 'toml']);
export class EditError extends Error {
  constructor(code) {
    super(translate('ja', code));
    this.code = code;
  }
}
/** @returns {never} */
const reject = code => { throw new EditError(code); };
const offsetOf = node => node?.position?.start?.offset;
const endOffsetOf = node => node?.position?.end?.offset;
const eolOf = text => text.includes('\r\n') ? '\r\n' : '\n';
const lineStart = (text, pos) => text.lastIndexOf('\n', Math.max(0, pos) - 1) + 1;
const lineEnd = (text, pos) => {
  const end = text.indexOf('\n', pos);
  return end === -1 ? text.length : end + 1;
};
const getLine = (text, pos) => text.slice(lineStart(text, pos), lineEnd(text, pos)).replace(/\r?\n$/, '');
const leading = text => (text.match(/^[ \t]*/) || [''])[0];
const indentSize = (prefix, column = 0) => [...prefix].reduce(
  (count, char) => count + (char === '\t' ? 4 - count % 4 : 1), column
) - column;
const isText = value => typeof value === 'string' && value.length > 0 && !/[\r\n]/.test(value);
const importanceComment = '<!-- treepad:important -->';
/** The fixed mark colors in palette order. Orange keeps the original `treepad:important` comment. */
export const markColors = Object.freeze(['red', 'orange', 'yellow', 'cyan', 'blue', 'purple', 'pink']);
// Colors no longer offered. Their comments are still read as marks, so they stay out of the label, but they show no
// color; choosing a color or removing the mark replaces them like any other mark.
const retiredMarkColors = ['green'];
const markComment = color => color === 'orange' ? importanceComment : `<!-- treepad:color=${color} -->`;
const markByComment = new Map([...markColors, ...retiredMarkColors].map(color => [markComment(color), color]));
const titleWithoutTrailingSpace = text => text.replace(/[ \t]+$/, '');
const sourceTitle = node => node.sourceRaw ?? node.raw;
const unsupportedMarkdown = translate('ja', 'unsupportedMarkdown');
export const staleTreeEdit = translate('ja', 'staleTreeEdit');

/** @typedef {{start: number, end: number}} SourceRange */
/** @typedef {{id: string, raw: string, sourceRaw?: string, start: number, end: number, depth: number,
 *  parent: MarkdownNode|null, children: MarkdownNode[], canRename: boolean, titleStart?: number, titleEnd?: number,
 *  importance?: SourceRange, mark?: string, markRun?: string}} MarkdownNodeBase */
/** @typedef {MarkdownNodeBase & {type: 'heading', level: number, indent: 0, ast: import('mdast').Heading}} HeadingNode */
/** @typedef {MarkdownNodeBase & {type: 'item', marker: string, indent: number, indentText: string, gap: number,
 *  bodyIndent: number, blockPrefix: string, ast: import('mdast').ListItem}} ListNode */
/** @typedef {HeadingNode|ListNode} MarkdownNode */
/** @typedef {{source: string, urls: Map<string, string>}} LinkDefinitions The link reference definitions of a document
 *  (`[id]: url`): their Markdown, given to each label's parsing, and their destinations by identifier. */
/** @typedef {{text: string, roots: MarkdownNode[], nodes: MarkdownNode[], headings: HeadingNode[],
 *  listItemStarts: Set<number>, definitions?: LinkDefinitions, editBlock?: string, editBlockCode?: string}} ParsedDocument */

export function mixedLineEndings(text) {
  const hasCRLF = text.includes('\r\n');
  const withoutCRLF = hasCRLF ? text.replaceAll('\r\n', '') : text;
  return withoutCRLF.includes('\r') || (hasCRLF && withoutCRLF.includes('\n'));
}

export function decodeMarkdown(bytes) {
  return new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes);
}

export function assertTreeEditable(doc, ...nodes) {
  if (doc.editBlock) reject(doc.editBlockCode);
  if (nodes.some(node => node != null && !doc.nodes.includes(node))) reject('staleTreeEdit');
}

/** @typedef {{start: number, end: number, text: string}} RangeEdit */
/** @typedef {{before: string, edits: RangeEdit[], focusOffset: number, verifyMove?: (document: ReturnType<typeof parseDocument>) => void}} TreeEdit */

/** @param {{text: string}} doc @param {number} focusOffset @param {...RangeEdit} edits @returns {TreeEdit} */
function treeEdit(doc, focusOffset, ...edits) {
  return {before: doc.text, edits, focusOffset};
}

function validOffset(text, offset) {
  if (!Number.isInteger(offset) || offset < 0 || offset > text.length) return false;
  const boundary = text.slice(Math.max(0, offset - 1), offset + 1);
  return !/^(?:\r\n|[\uD800-\uDBFF][\uDC00-\uDFFF])$/.test(boundary);
}

/** @param {string} current @param {TreeEdit} change */
export function prepareTreeEdit(current, change) {
  const text = editedText(current, change);
  if (text === current) return null;
  if (!validOffset(text, change.focusOffset)) reject('unsupportedMarkdown');
  const updated = parseDocument(text);
  assertTreeEditable(updated);
  change.verifyMove?.(updated);
  return {edits: change.edits, text, document: updated};
}

/**
 * Whether the change, made on the current text, leaves it exactly as it is: two siblings whose Markdown is the same,
 * swapped. A move then has nothing to write; it is still checked as an edit would be.
 * @param {ParsedDocument} current @param {TreeEdit} change
 */
export function treeEditKeepsText(current, change) {
  if (editedText(current.text, change) !== current.text) return false;
  change.verifyMove?.(current);
  return true;
}

/** @param {string} current @param {TreeEdit} change */
function editedText(current, change) {
  if (current !== change.before) reject('staleTreeEdit');
  const parts = [];
  let cursor = 0;
  let previousStart = -1;
  for (const {start, end, text} of change.edits) {
    if (!validOffset(current, start) || !validOffset(current, end) || end < start ||
      start < cursor || start === previousStart || typeof text !== 'string') reject('unsupportedMarkdown');
    parts.push(current.slice(cursor, start), text);
    cursor = end;
    previousStart = start;
  }
  parts.push(current.slice(cursor));
  return parts.join('');
}

function itemInfo(text, offset) {
  const start = lineStart(text, offset);
  const first = getLine(text, offset);
  const match = /^((?:[ \t]{0,3}>[ \t]?)*)([ \t]*)([-+*]|\d+[.)])([ \t]+)(.*)$/.exec(first);
  if (!match) return null;
  const blockColumn = indentSize(match[1]);
  const indent = indentSize(match[2], blockColumn);
  const markerEnd = indent + match[3].length;
  const gap = indentSize(match[4], blockColumn + markerEnd);
  return {
    prefix: match[1] + match[2] + match[3] + match[4],
    blockPrefix: match[1],
    marker: match[3],
    raw: match[5],
    indent, gap, bodyIndent: markerEnd + (gap <= 4 ? gap : 1),
    indentText: match[2],
    contentStart: start + match[1].length + match[2].length + match[3].length + match[4].length,
    contentEnd: start + first.length
  };
}
function headingInfo(text, offset, astLevel) {
  const start = lineStart(text, offset);
  const first = getLine(text, offset);
  const match = /^( {0,3}#{1,6}[ \t]+)(.*?)([ \t]+#+[ \t]*)?$/.exec(first);
  if (!match || (match[1].match(/#/g) || []).length !== astLevel) return null;
  const contentStart = start + match[1].length;
  return {
    prefix: match[1], raw: match[2], indent: 0,
    contentStart, contentEnd: contentStart + match[2].length
  };
}

/**
 * The tree contains top-level headings and list items only. Everything else,
 * including frontmatter, tables, paragraphs, code blocks, and comments, stays
 * in the source document untouched. Heading parents follow heading depth.
 * @param {string} text
 * @returns {ParsedDocument}
 */
export function parseDocument(text) {
  const blocked = {text, roots: [], nodes: [], headings: [], listItemStarts: new Set(), editBlock: unsupportedMarkdown, editBlockCode: 'unsupportedMarkdown'};
  if (/^\uFEFF|\0|\uFFFD/u.test(text) || mixedLineEndings(text)) return blocked;
  try {
    return parseTree(text, blocked);
  } catch {
    // Keep the source available even if the Markdown parser exceeds its limits.
    return blocked;
  }
}

function parseTree(text, blocked) {
  const ast = parser.parse(text);
  if (/^(---|\+\+\+)[ \t]*(?:\r?\n|$)/.test(text) && !['yaml', 'toml'].includes(ast.children[0]?.type)) return blocked;
  const blocks = [...ast.children];
  const itemOffsets = new Set();
  const markOffsets = new Map();
  const definitionBlocks = [];
  while (blocks.length) {
    const block = blocks.pop();
    if (block.type === 'definition') {
      definitionBlocks.push(block);
      continue;
    }
    if (block.type === 'listItem') itemOffsets.add(offsetOf(block));
    if (block.type === 'html') {
      const raw = text.slice(offsetOf(block), endOffsetOf(block));
      if (!/^<!--(?:(?!-->)[\s\S])*-->[ \t]*$/.test(raw)) return blocked;
      if (markByComment.has(raw)) markOffsets.set(offsetOf(block), markByComment.get(raw));
      continue;
    }
    if (block.type === 'yaml' || block.type === 'toml') continue;
    if (block.type === 'code') {
      const first = text.slice(offsetOf(block), lineEnd(text, offsetOf(block)));
      const fence = /^(`{3,}|~{3,})/.exec(first)?.[0];
      const lastStart = lineStart(text, endOffsetOf(block) - 1);
      if (fence && (lastStart <= offsetOf(block) || !new RegExp(`^(?:[ \\t]*>[ \\t]?)*[ \\t]*${fence[0]}{${fence.length},}[ \\t]*$`).test(getLine(text, lastStart)))) return blocked;
      continue;
    }
    if (block.type === 'heading' && block.quoted) return blocked;
    if (block.type === 'text' && /(?:\$\$|%%)/.test(text.slice(offsetOf(block), endOffsetOf(block)))) return blocked;
    if (block.children) {
      for (const child of block.children) blocks.push(block.type === 'blockquote' || block.quoted ? {...child, quoted: true} : child);
    }
  }
  const roots = [], nodes = [], headings = [];
  const listItemStarts = new Set();
  const stack = [];

  function attach(type, raw, astNode, parent, extra = {}) {
    const start = lineStart(text, offsetOf(astNode));
    const endOffset = endOffsetOf(astNode);
    // A list with nested blocks can end at the next item's marker, after its quote prefix.
    const end = type === 'item' && itemOffsets.has(endOffset)
      ? lineStart(text, endOffset)
      : lineEnd(text, Math.max(start, endOffset - 1));
    const n = {
      id: `${type}:${start}`, type, raw, start,
      end,
      parent, children: [], depth: parent ? parent.depth + 1 : 1,
      ast: astNode, ...extra
    };
    const titleOffset = n.titleStart ?? start;
    const titleLength = titleWithoutTrailingSpace(raw).length;
    const marks = trailingMarks(raw, titleLength, offset => markOffsets.get(titleOffset + offset));
    if (marks.length) {
      // The rightmost of the marks ending the title is its color, so concurrent edits settle on one color.
      const commentStart = marks.at(-1).start;
      const markerStart = raw[commentStart - 1] === ' ' ? commentStart - 1 : commentStart;
      n.importance = {start: titleOffset + markerStart, end: titleOffset + titleLength};
      if (markColors.includes(marks[0].color)) n.mark = marks[0].color;
      n.markRun = raw.slice(markerStart, titleLength);
      n.sourceRaw = raw;
      n.raw = raw.slice(0, markerStart) + raw.slice(titleLength);
    }
    (parent ? parent.children : roots).push(n);
    nodes.push(n);
    return n;
  }

  function addNestedLists(block, parent) {
    for (const child of block.children || []) {
      if (child.type === 'list') addList(child, parent);
      else if (child.type === 'blockquote') addNestedLists(child, parent);
    }
  }

  function addList(list, parent) {
    const indentStack = [];
    for (const item of list.children || []) {
      const offset = offsetOf(item);
      // Bare markers can be list items even when they have no displayable label.
      listItemStarts.add(lineStart(text, offset));
      // Stacked markers such as `- - text` open a nested item on the parent's own line.
      // Keep that line as one node whose title is the source after the first marker.
      if (parent?.type === 'item' && lineStart(text, offset) === parent.start) {
        addNestedLists(item, parent);
        continue;
      }
      const details = itemInfo(text, offset);
      if (!details) continue;
      while (indentStack.length && indentStack.at(-1).indent >= details.indent) indentStack.pop();
      const inferredParent = indentStack.at(-1)?.node ?? parent;
      const n = attach('item', details.raw, item, inferredParent, {
        indent: details.indent, indentText: details.indentText,
        gap: details.gap, bodyIndent: details.bodyIndent,
        blockPrefix: details.blockPrefix, marker: details.marker,
        titleStart: details.contentStart, titleEnd: details.contentEnd,
        canRename: true
      });
      indentStack.push({indent: details.indent, node: n});
      addNestedLists(item, n);
    }
  }

  function addBlocks(blocks) {
   for (const block of blocks || []) {
    if (block.type === 'heading') {
      const level = block.depth;
      const start = lineStart(text, offsetOf(block));
      while (stack.length && stack.at(-1).level >= level) stack.pop().node.end = start;
      const info = headingInfo(text, offsetOf(block), level);
      const parent = stack.at(-1)?.node ?? null;
      // Setext headings cannot be directly renamed in the tree.
      const n = attach('heading', info ? info.raw : getLine(text, offsetOf(block)), block, parent, {
        level, indent: 0, canRename: !!info,
        titleStart: info?.contentStart, titleEnd: info?.contentEnd
      });
      headings.push(n);
      stack.push({level, node: n});
    } else if (block.type === 'list') {
      addList(block, stack.at(-1)?.node ?? null);
    } else if (block.type === 'blockquote') {
      addBlocks(block.children);
    }
   }
  }
  addBlocks(ast.children);

  // A heading's body continues to the next heading at the same/higher rank,
  // regardless of how many lower-level headings it contains.
  for (const {node} of stack) node.end = text.length;
  // For list nodes, CommonMark positions normally point to the item body end.
  // Expand through all child sublists, without claiming text from a sibling.
  for (const n of nodes.toReversed()) {
    if (n.type === 'item') {
      for (const c of n.children) n.end = Math.max(n.end, c.end);
    }
  }
  const siblingEnds = new Map();
  for (const [index, node] of nodes.entries()) {
    if (!Number.isInteger(node.start) || !Number.isInteger(node.end) ||
      node.start < 0 || node.end > text.length || node.start >= node.end ||
      (index > 0 && nodes[index - 1].start >= node.start) ||
      (node.parent && (node.start <= node.parent.start || node.end > node.parent.end)) ||
      (siblingEnds.get(node.parent) ?? 0) > node.start) return blocked;
    if (node.canRename && (!Number.isInteger(node.titleStart) || !Number.isInteger(node.titleEnd) ||
      node.titleStart < node.start || node.titleStart > node.titleEnd || node.titleEnd > node.end ||
      text.slice(node.titleStart, node.titleEnd) !== sourceTitle(node))) return blocked;
    siblingEnds.set(node.parent, node.end);
  }
  return {text, roots, nodes, headings, listItemStarts, definitions: linkDefinitions(text, definitionBlocks)};
}

/**
 * The mark comments that end a title (`title` is its length without trailing space), rightmost first. Only exact
 * comments of the known colors that the Markdown parser read as HTML count (`colorAt` gives the color parsed at
 * an offset of the title), separated by spaces or tabs. Text must come before them: a title of marks alone keeps
 * its first one as the label.
 * @param {string} raw @param {number} title @param {(offset: number) => string | undefined} colorAt
 */
function trailingMarks(raw, title, colorAt) {
  const marks = [];
  for (let end = title; ;) {
    const found = [...markByComment].find(([comment, color]) =>
      raw.slice(end - comment.length, end) === comment && colorAt(end - comment.length) === color);
    if (!found) break;
    const start = end - found[0].length;
    marks.push({start, color: found[1]});
    end = titleWithoutTrailingSpace(raw.slice(0, start)).length;
    if (!end) {
      marks.pop();
      break;
    }
  }
  return marks;
}

/** Whether a title (without trailing space) ends with marks, read by the same parser and rules as a document's. */
function endsWithMark(title) {
  const colors = new Map();
  const visit = node => {
    if (node.type === 'html' && markByComment.has(node.value)) colors.set(offsetOf(node), markByComment.get(node.value));
    for (const child of node.children ?? []) visit(child);
  };
  visit(parser.parse(title));
  return trailingMarks(title, title.length, offset => colors.get(offset)).length > 0;
}

export function renameNode(doc, node, raw) {
  assertTreeEditable(doc, node);
  if (!isText(raw) || !raw.trim()) reject('oneLineName');
  if (!node?.canRename || !Number.isInteger(node.titleStart)) reject('unsupportedHeadingRename');
  const title = titleWithoutTrailingSpace(raw);
  // Keep the marks as written; a name typed with a mark of its own keeps that one. Whether the name ends with a mark
  // is decided as for any title, so text that only looks like one (escaped, in code) does not replace the color.
  const text = node.markRun && !endsWithMark(title)
    ? `${title}${node.markRun}${raw.slice(title.length)}` : raw;
  return treeEdit(doc, node.titleStart, {start: node.titleStart, end: node.titleEnd, text});
}

/** The flag without the palette: marks an uncolored node orange and removes any color from a colored one. A node
 *  with only a retired color counts as uncolored. */
export function toggleNodeImportance(doc, node) {
  return setNodeMark(doc, node, node?.mark ? null : 'orange');
}

/**
 * Sets the color of a node's mark, or removes it with null. The marks that end the title become the one mark of
 * that color; nothing else in the title changes. null when the source already says exactly that.
 * @param {ParsedDocument} doc @param {MarkdownNode} node @param {string | null} color
 * @returns {TreeEdit | null}
 */
export function setNodeMark(doc, node, color) {
  assertTreeEditable(doc, node);
  if (!node?.raw.trim()) reject('selectImportantNode');
  if (color !== null && !markColors.includes(color)) throw new TypeError(`Unknown mark color: ${color}`);
  const focusOffset = node.titleStart ?? node.start;
  const comment = color && markComment(color);
  if (node.importance) {
    if (comment && node.markRun.trim() === comment) return null;
    const space = doc.text[node.importance.start] === ' ' ? ' ' : '';
    return treeEdit(doc, focusOffset, {...node.importance, text: comment ? space + comment : ''});
  }
  if (!comment) return null;
  const at = focusOffset + titleWithoutTrailingSpace(node.raw).length;
  return treeEdit(doc, focusOffset, {start: at, end: at, text: ` ${comment}`});
}

export function taskMarker(node) {
  if (node.type !== 'item') return null;
  if (typeof node.ast.checked !== 'boolean' && !/^\[[ xX]\][ \t]*$/.test(node.raw)) return null;
  return /^\[[ xX\t]\](?:[ \t]+|$)/.exec(node.raw)?.[0] ?? null;
}

export function toggleTask(doc, node) {
  assertTreeEditable(doc, node);
  if (!canToggleTask(node)) return null;
  const marker = taskMarker(node);
  if (!marker) return treeEdit(doc, node.titleStart, {start: node.titleStart, end: node.titleStart, text: '[ ] '});
  const start = node.titleStart + 1;
  const text = /[xX]/.test(marker) ? ' ' : 'x';
  return treeEdit(doc, node.titleStart, {start, end: start + 1, text});
}

export function canToggleTask(node) {
  return node?.type === 'item' && (Boolean(taskMarker(node)) ||
    node.ast.children[0]?.type === 'paragraph' || !node.raw.trim());
}

function insertAt(doc, at, content, focusWithin = 0) {
  const {text} = doc;
  const eol = eolOf(text);
  const prefix = at > 0 && text[at - 1] !== '\n' ? eol : '';
  const suffix = at < text.length && text[at] !== '\n' && !content.endsWith(eol) ? eol : '';
  return treeEdit(doc, at + prefix.length + focusWithin, {start: at, end: at, text: prefix + content + suffix});
}

function headingListEnd(node) {
  const firstHeading = node.children.find(child => child.type === 'heading');
  const directItems = node.children.filter(child =>
    child.type === 'item' && (!firstHeading || child.start < firstHeading.start));
  return directItems.at(-1)?.end ?? firstHeading?.start ?? node.end;
}

function childIndent(node) {
  return node.indentText + ' '.repeat(node.bodyIndent - node.indent);
}

export function addChild(doc, node, name = '') {
  assertTreeEditable(doc, node);
  if (typeof name !== 'string' || /[\r\n]/.test(name)) reject('oneLineName');
  const eol = eolOf(doc.text);
  if (!node) {
    const blank = doc.text.trim().length > 0 ? eol + (doc.text.endsWith(eol) ? '' : eol) : '';
    const at = doc.text.length;
    return treeEdit(doc, at + blank.length + 2, {start: at, end: at, text: blank + '# ' + name + eol});
  }
  if (node.type === 'heading') {
    // Keep the item under this exact heading: append after its direct list
    // children, but before the first nested heading.
    const at = headingListEnd(node);
    const before = doc.text.slice(0, at);
    const previousLine = before.replace(/\r?\n$/, '').split(/\r?\n/).at(-1) ?? '';
    const followsList = /^(?:[ \t]{0,3}>[ \t]?)*[ \t]*(?:[-+*]|\d+[.)])[ \t]+/.test(previousLine);
    const gap = !before || before.endsWith(eol + eol) || followsList ? '' : before.endsWith(eol) ? eol : eol + eol;
    const tail = at < doc.text.length ? eol : '';
    return insertAt(doc, at, gap + '- ' + name + eol + tail, gap.length + 2);
  }
  if (node.type === 'item') {
    const prefix = node.blockPrefix + childIndent(node) + '- ';
    return insertAt(doc, node.end, prefix + name + eol, prefix.length);
  }
  return reject('cannotAddHere');
}

export function pasteSubtree(doc, node, clipboardText) {
  assertTreeEditable(doc, node);
  if (!node || !['heading', 'item'].includes(node.type)) reject('selectPasteTarget');
  const text = clipboardText.replace(/\r\n?/g, '\n').replace(/^(?:[ \t]*\n)+|(?:\n[ \t]*)+$/g, '');
  if (!text.trim()) reject('emptyClipboardText');
  const blocks = parser.parse(text).children;
  const lines = text.split('\n');
  if (!blocks.every(block => block.type === 'list')) {
    // A plain or mixed Markdown fragment gets a single child to hold its body.
    lines[0] = '- ' + lines[0].trimStart();
    for (let index = 1; index < lines.length; index++) lines[index] = '  ' + lines[index];
  }

  const isItem = node.type === 'item';
  const headingPrefix = isItem ? '' : doc.text.slice(node.start, offsetOf(node.ast));
  const quote = isItem ? node.blockPrefix : headingPrefix.includes('>') ? headingPrefix : '';
  const prefix = quote + (isItem ? childIndent(node) : '');
  const column = indentSize(prefix);
  const eol = eolOf(doc.text);
  const content = lines.map(line => {
    if (!line.trim()) return quote.trimEnd();
    const space = leading(line);
    const width = indentSize(space);
    const padding = width === indentSize(space, column) ? space : ' '.repeat(width);
    return prefix + padding + line.slice(space.length);
  }).join(eol);
  const at = isItem ? node.end : headingListEnd(node);
  const before = doc.text.slice(0, at);
  const blank = quote.trimEnd() + eol;
  const gap = before && !/\r?\n[ \t]*(?:>[ \t]*)*\r?\n$/.test(before) ? blank : '';
  const tail = at < doc.text.length && !/^[ \t]*(?:>[ \t]*)*\r?\n/.test(doc.text.slice(at)) ? blank : '';
  return insertAt(doc, at, gap + content + eol + tail, gap.length);
}

/** Paste at a tree position while respecting the section and list structure of Markdown. */
export function pasteSubtreeAt(doc, node, clipboardText, placement, headingText) {
  assertTreeEditable(doc, node);
  if (!['before', 'child', 'after'].includes(placement) || (!node && placement !== 'child')) {
    reject('choosePasteTarget');
  }

  const eol = eolOf(doc.text);
  if (headingText && (!node || node.type === 'heading')) {
    const source = parseDocument(headingText);
    const heading = source.headings[0];
    assertTreeEditable(source, heading);
    const level = node ? node.level + Number(placement === 'child') : 1;
    if (!heading) reject('cutHeadingAgain');
    if (level > 6) reject('headingDepth');
    const at = placement === 'before' ? node.start : node?.end ?? doc.text.length;
    const content = moveHeadingSlice(source, heading, level).replace(/\r?\n/g, eol);
    const insert = layoutMovedSubtree(doc.text, at, content, eol, true, '');
    return treeEdit(doc, at + insert.gap, {start: at, end: at, text: insert.text});
  }

  if (node && placement === 'child') return pasteSubtree(doc, node, clipboardText);
  if (node?.type === 'heading') reject('pasteListAsChild');
  const source = parseDocument(clipboardText.replace(/\r\n?/g, '\n'));
  const item = source.roots[0];
  assertTreeEditable(source, item);
  if (item?.type !== 'item' || source.roots.length !== 1) reject('copySubtreeAgain');
  const at = !node ? doc.headings[0]?.start ?? doc.text.length : placement === 'before' ? node.start : node.end;
  const quote = node?.blockPrefix ?? '';
  const content = moveItemSlice(source, item, node?.indent ?? 0, quote).replaceAll('\n', eol);
  const ordered = /^\d{1,9}[.)]$/.test(item.marker);
  const insert = layoutMovedSubtree(doc.text, at, content, eol, !node || ordered, quote.trimEnd());
  return treeEdit(doc, at + insert.gap, {start: at, end: at, text: insert.text});
}

export function addSibling(doc, node, name = '') {
  assertTreeEditable(doc, node);
  if (!node) reject('chooseSiblingPosition');
  if (typeof name !== 'string' || /[\r\n]/.test(name)) reject('oneLineName');
  const eol = eolOf(doc.text);
  if (node.type === 'heading') {
    const prefix = '#'.repeat(node.level) + ' ';
    return insertAt(doc, node.end, prefix + name + eol, prefix.length);
  }
  if (node.type === 'item') {
    const prefix = node.blockPrefix + node.indentText + node.marker + ' ';
    return insertAt(doc, node.end, prefix + name + eol, prefix.length);
  }
  return reject('cannotAddHere');
}

const isAncestor = (node, target) => {
  for (let p = target; p; p = p.parent) if (p.id === node.id) return true;
  return false;
};

function headingContentEnd(text, node) {
  return lineEnd(text, endOffsetOf(node.ast) - 1);
}

function moveHeadingSlice(doc, node, level) {
  let content = doc.text.slice(node.start, node.end);
  const delta = level - node.level;
  if (!delta) return content;

  const adjustments = [];
  for (const heading of doc.headings) {
    if (heading.start < node.start || heading.start >= node.end) continue;
    const updatedLevel = heading.level + delta;
    if (updatedLevel < 1 || updatedLevel > 6) reject('headingDepth');

    const start = offsetOf(heading.ast);
    const end = endOffsetOf(heading.ast);
    const marker = /^#{1,6}(?=[ \t]|$)/.exec(doc.text.slice(start, Math.min(end, start + 7)));
    if (marker && marker[0].length === heading.level) {
      adjustments.push({start, end: start + marker[0].length, text: '#'.repeat(updatedLevel)});
      continue;
    }

    const underlineStart = lineStart(doc.text, end - 1);
    const underline = /[=-]+(?=[ \t]*$)/.exec(doc.text.slice(underlineStart, end));
    if (!underline || underlineStart <= start) reject('cannotChangeHeadingLevel');
    if (updatedLevel <= 2) {
      const from = underlineStart + underline.index;
      adjustments.push({start: from, end: from + underline[0].length,
        text: (updatedLevel === 1 ? '=' : '-').repeat(underline[0].length)});
      continue;
    }

    const title = doc.text.slice(start, underlineStart).replace(/\r?\n$/, '');
    if (title.includes('\n') || title.includes('\r')) reject('multilineSetextDepth');
    const escapedTitle = title.replace(/(^|[ \t])(#+)([ \t]*)$/, '$1\\$2$3');
    adjustments.push({start, end, text: '#'.repeat(updatedLevel) + ' ' + escapedTitle});
  }
  for (const change of adjustments.toReversed()) {
    content = content.slice(0, change.start - node.start) + change.text + content.slice(change.end - node.start);
  }
  return content;
}

function moveItemSlice(doc, node, indent, blockPrefix) {
  const content = doc.text.slice(node.start, node.end);
  if (indent === node.indent && blockPrefix === node.blockPrefix) return content;
  const quoteDepth = [...node.blockPrefix].filter(char => char === '>').length;
  const quotedPrefix = new RegExp(`^(?:[ \t]{0,3}>[ \t]?){0,${quoteDepth}}`);
  const delta = indent - node.indent;

  const lines = content.split(/(\r?\n)/);
  for (let index = 0; index < lines.length; index += 2) {
    const quote = quotedPrefix.exec(lines[index])[0];
    const line = lines[index].slice(quote.length);
    if (!line.trim()) {
      if (index < lines.length - 1) lines[index] = blockPrefix.trimEnd();
      continue;
    }
    const space = leading(line);
    const remainder = line.slice(space.length);
    if (index === 0) {
      const tail = remainder.slice(node.marker.length).replace(/^[ \t]+/, ' '.repeat(node.gap));
      lines[index] = blockPrefix + ' '.repeat(indent) + node.marker + tail;
    } else {
      // Lazy continuation lines can start left of the item's content column.
      // Keep any indentation inside the item, including literal tabs in code.
      const blockColumn = indentSize(quote);
      let columns = 0, consumed = 0;
      while (consumed < space.length && columns < node.bodyIndent) {
        columns += space[consumed++] === '\t' ? 4 - (blockColumn + columns) % 4 : 1;
      }
      const shifted = Math.max(node.bodyIndent, columns) + delta;
      lines[index] = blockPrefix + ' '.repeat(shifted) + line.slice(consumed);
    }
  }
  return lines.join('');
}

/**
 * @template {{id: string, type: 'virtual'}} Root
 * @param {MarkdownNode} source
 * @param {MarkdownNode|Root} hit
 * @param {number} fraction
 * @param {Root} root
 * @returns {{target: MarkdownNode|Root, mode: 'before'|'child'|'after'}|null}
 */
export function nodeDropDestination(source, hit, fraction, root) {
  let target = hit;
  if (source.type === 'heading' && target.type === 'item') {
    // A section dropped on a list uses the heading that owns that list.
    while (target?.type === 'item') target = target.parent;
    target ??= root;
  }
  if (isAncestor(source, target)) return null;
  const mode = target.type === 'virtual' ? 'child' : fraction < .25 ? 'before' : fraction > .75 ? 'after' : 'child';
  return {target, mode};
}

/**
 * Move one section or list item, including all Markdown in its source range.
 * A null target represents the virtual root.
 */
export function moveNode(doc, source, target, mode) {
  assertTreeEditable(doc, source, target);
  if (!source || !['child','before','after'].includes(mode)) reject('chooseMoveTarget');
  if (target && isAncestor(source, target)) reject('moveIntoOwnSubtree');
  if (!target && mode !== 'child') reject('chooseMoveTarget');

  const original = doc.text;
  const eol = eolOf(original);
  let dst, content;
  let separateBlock = false;
  let separateBefore = false;
  let gapPrefix = '';
  if (source.type === 'heading') {
    if (target && target.type !== 'heading') reject('chooseTargetHeading');
    const level = !target ? 1 : target.level + (mode === 'child' ? 1 : 0);
    if (level > 6) reject('headingDepth');
    dst = !target ? original.length : mode === 'before' ? target.start : target.end;
    content = moveHeadingSlice(doc, source, level);
    separateBlock = true;
  } else if (target?.type === 'item') {
    dst = mode === 'before' ? target.start : target.end;
    const indent = mode === 'child' ? target.bodyIndent : target.indent;
    content = moveItemSlice(doc, source, indent, target.blockPrefix);
    const ordered = /^(\d{1,9})([.)])$/.exec(source.marker);
    separateBlock = mode === 'child' && Boolean(ordered);
    if (mode === 'before' && ordered && Number(ordered[1]) !== 1) {
      const preceding = doc.nodes.findLast(node =>
        node !== source && node.type === 'item' && node.parent === target.parent && node.end === dst);
      // An ordered list starting at a number other than 1 cannot interrupt a paragraph.
      separateBefore = !/^\d{1,9}[.)]$/.test(preceding?.marker) || !preceding.marker.endsWith(ordered[2]);
    }
    gapPrefix = target.blockPrefix.trimEnd();
  } else {
    let blockPrefix = '';
    if (!target) {
      dst = doc.headings[0]?.start ?? original.length;
    } else if (mode === 'before') {
      dst = target.start;
    } else {
      const headerEnd = headingContentEnd(original, target);
      if (mode === 'after') {
        dst = headerEnd;
      } else {
        dst = target.children.find(child => child.type === 'heading')?.start ?? target.end;
      }
      const prefix = original.slice(target.start, offsetOf(target.ast));
      if (prefix.includes('>')) blockPrefix = prefix;
    }
    content = moveItemSlice(doc, source, 0, blockPrefix);
    separateBlock = true;
    gapPrefix = blockPrefix.trimEnd();
  }
  if (dst > source.start && dst < source.end) reject('moveIntoOwnRange');
  if ((dst === source.start || dst === source.end) && content === original.slice(source.start, source.end)) {
    return treeEdit(doc, source.start);
  }

  const without = original.slice(0, source.start) + original.slice(source.end);
  const newAt = dst >= source.end ? dst - (source.end - source.start) : dst;
  const {text, gap} = layoutMovedSubtree(without, newAt, content, eol,
    separateBlock, gapPrefix, original.endsWith('\n'), separateBlock || separateBefore);
  const focusOffset = newAt + gap;
  const removal = {start: source.start, end: source.end, text: ''};
  const insertion = {start: dst, end: dst, text};
  const edits = dst === source.start || dst === source.end ? [{...removal, text}]
    : dst < source.start ? [insertion, removal] : [removal, insertion];
  const change = treeEdit(doc, focusOffset, ...edits);
  const parent = !target ? null
    : mode === 'child' || (source.type === 'item' && target.type === 'heading' && mode === 'after')
      ? target : target.parent;
  // An item immediately before a heading belongs to the preceding section, if any.
  const verifyParent = !(source.type === 'item' && target?.type === 'heading' && mode === 'before');
  const mappedStart = node => edits.reduce((start, edit) =>
    edit.end <= node.start ? start + edit.text.length - (edit.end - edit.start) : start, node.start);
  const following = doc.nodes.find(node => node.start === source.end);
  change.verifyMove = updated => {
    const moved = updated.nodes.find(node => node.start === focusOffset);
    const parentStart = parent ? mappedStart(parent) : undefined;
    if (!sameTreeShape(source, moved) || (verifyParent && moved.parent?.start !== parentStart) ||
      (following && !updated.nodes.some(node => node.start === mappedStart(following) && node.type === following.type))) {
      reject('moveStructureChanged');
    }
  };
  return change;
}

// Each node's place among its siblings, found once per parsed document: the tree asks for every node it draws, and
// looking each one up in its siblings would take time growing with the square of a long flat list.
const siblingIndexes = new WeakMap();
function siblingIndex(doc, node) {
  let indexes = siblingIndexes.get(doc);
  if (!indexes) {
    indexes = new Map();
    doc.roots.forEach((each, index) => indexes.set(each, index));
    for (const parent of doc.nodes) parent.children.forEach((each, index) => indexes.set(each, index));
    siblingIndexes.set(doc, indexes);
  }
  return indexes.get(node) ?? -1;
}

/**
 * The sibling a node can trade places with: the one just before (-1) or after (1) it, of the same kind and, for a
 * heading, the same level. The tree asks this for every node it draws; the moves themselves check the node is current.
 */
function swappableSibling(doc, node, step) {
  if (!node) return null;
  const siblings = node.parent?.children ?? doc.roots;
  const index = siblingIndex(doc, node);
  const other = index < 0 ? null : siblings[index + step];
  if (!other || other.type !== node.type) return null;
  return node.type !== 'heading' || other.level === node.level ? other : null;
}
export const previousSwappableSibling = (doc, node) => swappableSibling(doc, node, -1);
export const nextSwappableSibling = (doc, node) => swappableSibling(doc, node, 1);

/** Swap a node with the sibling before it, each with its whole subtree. */
export function moveNodeUp(doc, node) {
  assertTreeEditable(doc, node);
  const previous = previousSwappableSibling(doc, node);
  if (!previous) reject('cannotMoveUp');
  return swapSiblings(doc, previous, node, node);
}

/** Swap a node with the sibling after it, each with its whole subtree. */
export function moveNodeDown(doc, node) {
  assertTreeEditable(doc, node);
  const next = nextSwappableSibling(doc, node);
  if (!next) reject('cannotMoveDown');
  return swapSiblings(doc, node, next, node);
}

/**
 * Swap two adjacent siblings (`upper` directly before `lower`). The blank lines and any other text between and after
 * the two keep their places, so only the order of the siblings changes; if the result would read as a different
 * tree, the change is refused. The focus lands on `moved` at its new place.
 *
 * Moving the raw text can change how Markdown reads it, typically after a paste from elsewhere: siblings indented
 * differently (a pasted item uses the usual indent, the others four spaces), where the more indented one, moved below
 * the other, becomes its child; or an ordered item numbered other than 1 (0 included), which cannot start a list right
 * after a line of text and joins that text instead. Only when the plain swap would read differently, each subtree takes
 * the indent of the place it moves to, and such an item gets a blank line before it. The result is checked the same
 * way. An adjusted swap keeps its indents and blank lines when moved back, so the round trip may not give back the
 * original text; undo does.
 */
function swapSiblings(doc, upper, lower, moved) {
  const text = doc.text;
  const eol = eolOf(text);
  // A subtree's own text, without the blank lines (in a quote, the empty quote lines) that only
  // separate it from what follows.
  const trailing = lower.blockPrefix?.includes('>') ? /(?:\r?\n(?:[ \t]{0,3}>)*[ \t]*)*$/ : /(?:\r?\n[ \t]*)*$/;
  const split = node => {
    const slice = text.slice(node.start, node.end);
    const body = slice.replace(trailing, '');
    return [body, slice.slice(body.length)];
  };
  const [upperText, upperTail] = split(upper);
  const [lowerText, lowerTail] = split(lower);
  const between = text.slice(upper.end, lower.start);

  // The tree that should be read back: the same nodes, with these two siblings in each other's place.
  const siblings = lower.parent?.children ?? doc.roots;
  const reordered = siblings.toSpliced(siblings.indexOf(upper), 2, lower, upper);
  const shape = list => (list === siblings ? reordered : list).map(child =>
    [child.type, child.level ?? 0, child.raw, child.mark ?? '', shape(child.children)]);
  const expected = JSON.stringify(shape(doc.roots));
  const ownText = (updated, start) => {
    const found = updated.nodes.find(candidate => candidate.start === start);
    return found && updated.text.slice(found.start, found.end).replace(trailing, '');
  };

  const swap = adjust => {
    const lowerBody = adjust ? reindent(lowerText, lower, upper.indent) : lowerText;
    const upperBody = adjust ? reindent(upperText, upper, lower.indent) : upperText;
    if (lowerBody === null || upperBody === null) return null;
    const blank = (lower.blockPrefix ?? '').trimEnd() + eol;
    const lead = adjust && lateNumber(lower) && upper.start > 0 &&
      !/(?:^|\n)(?:[ \t]*>)*[ \t]*\r?\n$/.test(text.slice(0, upper.start)) ? blank : '';
    let middle = upperTail + between;
    if (adjust && lateNumber(upper) && (middle.match(/\n/g) ?? []).length < 2) middle = middle.replace(/^\r?\n/, match => match + blank);
    const lowerStart = upper.start + lead.length;
    // Where the upper subtree's text starts once the lower one is in front of it.
    const upperStart = lowerStart + lowerBody.length + middle.length;
    const change = treeEdit(doc, moved === lower ? lowerStart : upperStart,
      {start: upper.start, end: lower.end, text: lead + lowerBody + middle + upperBody + lowerTail});
    change.verifyMove = updated => {
      if (JSON.stringify(shape(updated.roots)) !== expected ||
        ownText(updated, lowerStart) !== lowerBody || ownText(updated, upperStart) !== upperBody) {
        reject('moveStructureChanged');
      }
    };
    return change;
  };
  const plain = swap(false);
  // The plain swap is checked again here only where an adjustment can help; otherwise the edit checks it once.
  if (upper.type !== 'item' || (upper.indent === lower.indent && !lateNumber(upper) && !lateNumber(lower))) return plain;
  const readsBack = change => {
    try {
      const updated = parseDocument(change.edits.reduceRight((result, {start, end, text: piece}) =>
        result.slice(0, start) + piece + result.slice(end), text));
      change.verifyMove(updated);
      return true;
    } catch { return false; }
  };
  if (readsBack(plain)) return plain;
  const adjusted = swap(true);
  return adjusted && readsBack(adjusted) ? adjusted : plain;
}

/** An ordered list item numbered other than 1 (0 included): it cannot start a list right after a line of text. */
const lateNumber = node => /^\d{1,9}[.)]$/.test(node.marker ?? '') && Number.parseInt(node.marker, 10) !== 1;

/**
 * A subtree's text with every line moved from the item's indent to another, after the quote markers; null where a
 * line does not start with them and spaces (a lazy continuation, a tab), which this does not change.
 */
function reindent(body, node, indent) {
  const delta = indent - node.indent;
  if (!delta) return body;
  const prefix = node.blockPrefix ?? '';
  const parts = body.split(/(\r?\n)/);
  for (let index = 0; index < parts.length; index += 2) {
    const line = parts[index];
    if (!line.trim()) continue;
    if (!line.startsWith(prefix)) return null;
    const rest = line.slice(prefix.length);
    const spaces = /^ */.exec(rest)[0].length;
    if (rest[spaces] === '\t' || spaces + delta < 0) return null;
    parts[index] = prefix + ' '.repeat(spaces + delta) + rest.slice(spaces);
  }
  return parts.join('');
}

function sameTreeShape(source, result) {
  return source.type === result?.type && source.children.length === result.children.length &&
    source.children.every((child, index) => sameTreeShape(child, result.children[index]));
}

function layoutMovedSubtree(markdown, at, content, eol, separateBlock, gapPrefix,
  hadFinalNewline = markdown.endsWith('\n'), separateBefore = separateBlock) {
  const before = markdown.slice(0, at);
  const after = markdown.slice(at);
  if (after || hadFinalNewline) {
    if (!content.endsWith('\n')) content += eol;
  } else if (content.endsWith(eol)) {
    content = content.slice(0, -eol.length);
  }
  let gapBefore = before && !before.endsWith('\n') ? eol : '';
  if (separateBefore && before && !/\r?\n[ \t]*\r?\n$/.test(before + gapBefore)) gapBefore += gapPrefix + eol;
  const gapAfter = separateBlock && after && !/^(?:[ \t]*\r?\n)/.test(after) &&
    !/\r?\n[ \t]*\r?\n$/.test(content) ? gapPrefix + eol : '';
  return {text: gapBefore + content + gapAfter, gap: gapBefore.length};
}

export function deleteNode(doc, node) {
  assertTreeEditable(doc, node);
  if (!node) reject('selectNodeToDelete');
  return treeEdit(doc, node.start, {start: node.start, end: node.end, text: ''});
}

/** The next same-kind sibling's position after deleting this subtree. */
export function nextSiblingAfterRemoval(doc, node) {
  const siblings = node.parent?.children ?? doc.roots;
  const next = siblings[siblings.indexOf(node) + 1];
  return next?.type === node.type ? next.start - (node.end - node.start) : null;
}

export function clearDocument(doc) {
  assertTreeEditable(doc);
  return treeEdit(doc, 0, {start: 0, end: doc.text.length, text: ''});
}

export function appendDocument(doc, clipboardText) {
  assertTreeEditable(doc);
  if (!clipboardText.trim()) reject('emptyClipboardText');
  const eol = eolOf(doc.text);
  const at = doc.text.length;
  const content = clipboardText.replace(/\r\n?/g, '\n').replaceAll('\n', eol);
  const insertion = layoutMovedSubtree(doc.text, at, content, eol, true, '', content.endsWith('\n'));
  return treeEdit(doc, at + insertion.gap, {start: at, end: at, text: insertion.text});
}

export function cutSubtree(doc, node) {
  const change = deleteNode(doc, node);
  if (node.type === 'item') return {change, text: moveItemSlice(doc, node, 0, '')};

  // A pasted heading becomes a list item. Keep its original body and
  // convert the descendant headings at their corresponding list depth.
  const lines = [];
  const text = doc.text;
  const headings = doc.headings.filter(heading => heading.start >= node.start && heading.start < node.end);
  for (let index = 0; index < headings.length; index++) {
    const heading = headings[index];
    const indent = '  '.repeat(heading.depth - node.depth);
    const quote = text.slice(heading.start, offsetOf(heading.ast)).match(/^(?:[ \t]{0,3}>[ \t]?)+/)?.[0] ?? '';
    const quoteDepth = [...quote].filter(char => char === '>').length;
    const quotePrefix = new RegExp(`^(?:[ \\t]{0,3}>[ \\t]?){0,${quoteDepth}}`);
    const bodyStart = headingContentEnd(text, heading);
    const bodyEnd = headings[index + 1]?.start ?? node.end;
    const title = heading.canRename ? sourceTitle(heading)
      : text.slice(offsetOf(heading.ast), endOffsetOf(heading.ast))
        .split(/\r?\n/).slice(0, -1).map(line => line.replace(quotePrefix, '')).join('\n' + indent + '  ');
    lines.push(indent + '- ' + (title || sourceTitle(heading)));
    const body = text.slice(bodyStart, bodyEnd).replace(/\r?\n$/, '')
      .split(/\r?\n/).map(line => line.replace(quotePrefix, ''));
    if (body.some(line => line.trim())) {
      if (body[0].trim()) lines.push('');
      lines.push(...body.map(line => line.trim() ? indent + '  ' + line : line));
    }
  }
  return {change, text: lines.join('\n')};
}

export function formatSubtree(node) {
  if (!node) reject('selectNodeToCopy');
  const lines = [];
  const visit = (current, indent, previousDelimiter) => {
    const marker = current.type === 'item' ? current.marker || '-' : '-';
    const ordered = /^(\d+)([.)])$/.exec(marker);
    if (lines.length && ordered && Number(ordered[1]) !== 1 && ordered[2] !== previousDelimiter) lines.push('');
    lines.push(' '.repeat(indent) + marker + ' ' + sourceTitle(current));
    let previous;
    for (const child of current.children) {
      visit(child, indent + marker.length + 1, previous);
      previous = /^\d+([.)])$/.exec(child.marker)?.[1];
    }
  };
  visit(node, 0);
  return lines.join('\n');
}

/** @param {ParsedDocument} doc @param {number} position */
export function findNode(doc, position) {
  const matches = doc.nodes.filter(n => position >= n.start && position < n.end);
  return matches.sort((a,b) => b.depth - a.depth)[0]
    ?? doc.nodes.filter(n => n.start <= position).at(-1) ?? null;
}

/** The definitions found in a document, in order; the first of an identifier wins, as in CommonMark. */
function linkDefinitions(text, blocks) {
  const sorted = blocks.sort((a, b) => offsetOf(a) - offsetOf(b));
  const urls = new Map();
  for (const block of sorted) if (!urls.has(block.identifier)) urls.set(block.identifier, block.url);
  return {source: sorted.map(block => text.slice(offsetOf(block), endOffsetOf(block))).join('\n'), urls};
}

/**
 * The inline Markdown of a label. `definitions` (the document's link reference definitions) make its references
 * (`[text][id]`, `[id]`) links, as they are in the document and in the editor.
 */
export function parseInline(raw, definitions = null) {
  const parse = text => parser.parse(definitions?.source ? `${text}\n\n${definitions.source}` : text).children[0];
  let node = parse(raw);
  if (node?.type !== 'paragraph' && node?.type !== 'heading') {
    // A label that reads as another block (`- x`, `> x`, `1. x` written in an item) is still inline text, as the
    // editor shows it: parsed after one letter that starts a paragraph, which is then taken off again.
    node = parse(`x${raw}`);
    if (node?.type !== 'paragraph' || node.children[0]?.type !== 'text') return [{type:'text', value: raw}];
    shiftPositions(node, -1);
    const first = node.children[0];
    first.value = first.value.slice(1);
    first.position.start.offset = 0;
    if (!first.value) node.children.shift();
  }
  return node.children;
}

function shiftPositions(node, by) {
  if (node.position) node.position = {start: {...node.position.start, offset: node.position.start.offset + by},
    end: {...node.position.end, offset: node.position.end.offset + by}};
  for (const child of node.children ?? []) shiftPositions(child, by);
}

