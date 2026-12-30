/**
 * Treepad's platform-independent Markdown engine.
 * No browser API. Tree commands describe exact ranges in the parsed source.
 */
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkFrontmatter from 'remark-frontmatter';
import {remarkTex} from './math-syntax.js';
import {blockIdStart, isOnlyBlockId, remarkObsidian} from './obsidian-syntax.js';
import {translate} from './messages.js';

const parser = unified().use(remarkParse).use(remarkGfm).use(remarkFrontmatter, ['yaml', 'toml']).use(remarkTex);
// The Obsidian plugin's, which reads Obsidian's own syntax too (docs/SPEC.md#obsidian特有の記法).
const obsidianParser = parser().use(remarkObsidian);
/** The parser of a document (or an edit or options), as it was read. @param {{obsidian?: boolean}} read */
const parserOf = ({obsidian}) => obsidian ? obsidianParser : parser;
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
/** A quote marker and the text after it: a space that starts the text must not be taken as the marker's own. */
const afterQuote = (quote, rest) => quote.endsWith('>') && /^[ \t]/.test(rest) ? `${quote} ${rest}` : quote + rest;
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
/** @typedef {MarkdownNodeBase & {type: 'heading', level: number, indent: 0, body?: ItemBody, ast: import('mdast').Heading}} HeadingNode
 *  `body`: in a tree with blocks, the paragraph right after the heading, without a blank line. */
/** @typedef {MarkdownNodeBase & {type: 'item', marker: string, indent: number, indentText: string, gap: number,
 *  bodyIndent: number, blockPrefix: string, bare: boolean, body?: ItemBody, ast: import('mdast').ListItem}} ListNode */
/** @typedef {'paragraph'|'code'|'mermaid'|'math'|'table'|'heading'|'footnote'|'quote'|'comment'} BlockKind A `heading` block is one inside a quote or a
 *  list item, which starts no section. A `quote` is a whole block quote with all it holds. A `comment` is Obsidian's `%%` block. */
/** @typedef {{kind: BlockKind, start: number, end: number, raw: string, ast: import('mdast').RootContent}} ItemBody What an item's first block holds
 *  beyond the title line: the further lines of a paragraph, or the whole of any other block. */
/** @typedef {MarkdownNodeBase & {type: 'block', kind: BlockKind, indent: number, blockPrefix: string,
 *  ast: import('mdast').RootContent}} BlockNode A block other than a section heading or a list item. It has no children. */
/** @typedef {HeadingNode|ListNode|BlockNode} MarkdownNode */
/** @typedef {{source: string, urls: Map<string, string>, key?: string, footnotes?: Map<string, number>}} LinkDefinitions The link
 *  reference definitions of a document (`[id]: url`): their Markdown, given to each label's parsing, and their destinations
 *  by identifier. For Obsidian also its footnotes, by identifier with the number each shows; `key` differs with those. */
/** @typedef {{text: string, roots: MarkdownNode[], nodes: MarkdownNode[], headings: HeadingNode[],
 *  listItemStarts: Set<number>, blocks: BlockNode[], hasBlocks?: boolean, obsidian?: boolean, definitions?: LinkDefinitions, editBlock?: string, editBlockCode?: string, treeFocusOffset?: number}} ParsedDocument */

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
/** @typedef {{before: string, edits: RangeEdit[], focusOffset: number, blocks?: boolean, obsidian?: boolean, verifyMove?: (document: ParsedDocument) => void}} TreeEdit
 *  `blocks`: the tree it was made on shows blocks, so the result is read the same way; so is `obsidian`. */

/** @param {{text: string}} doc @param {number} focusOffset @param {...RangeEdit} edits @returns {TreeEdit} */
function treeEdit(doc, focusOffset, ...edits) {
  return {before: doc.text, edits, focusOffset, ...(doc.hasBlocks && {blocks: true}), ...(doc.obsidian && {obsidian: true})};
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
  const known = results.get(change);
  const updated = known?.text === text ? known : parseDocument(text, {blocks: change.blocks, obsidian: change.obsidian});
  assertTreeEditable(updated);
  change.verifyMove?.(updated);
  return {edits: change.edits, text, document: updated};
}

/** The documents that edits checked by `firstSafe` lead to, so applying the edit does not parse it again.
 * @type {WeakMap<TreeEdit, ParsedDocument>} */
const results = new WeakMap();

/**
 * The first of some ways to write the same edit whose result passes its check, such as a plain insertion and one with
 * blank lines around it. If none does, the first, which is then refused when applied.
 * @param {(() => TreeEdit)[]} ways
 */
function firstSafe(...ways) {
  let first;
  for (const way of ways) {
    const change = way();
    first ??= change;
    const text = editedText(change.before, change);
    if (text === change.before) return change;
    const updated = parseDocument(text, {blocks: change.blocks, obsidian: change.obsidian});
    try {
      assertTreeEditable(updated);
      change.verifyMove?.(updated);
      results.set(change, updated);
      return change;
    } catch (error) {
      if (!(error instanceof EditError)) throw error;
    }
  }
  return first;
}

const within = (node, range) => node.start >= range.start && node.start < range.end;

/** The parsed Markdown of each document, for what the tree itself does not need.
 * @type {WeakMap<ParsedDocument, import('mdast').Root>} */
const trees = new WeakMap();

/** A block's content apart from its place: code as it is read, tabs and blank lines included, and other text as written
 *  (trailing spaces can be a line break), without the indents and quote markers of what holds it. */
function blockContent(text, block) {
  if (block.type === 'code') {
    const value = block.value.replaceAll('\r\n', '\n');
    // Blank lines at the end of indented code are no part of it, even if the parser keeps their spaces.
    const fenced = /^(?:`{3}|~{3})/.test(text.slice(offsetOf(block), offsetOf(block) + 3));
    return ['code', block.lang, block.meta, fenced ? value : value.replace(/(?:\n[ \t]*)+$/, '')];
  }
  if (block.type === 'comment') return [block.type, block.value];
  if (block.type === 'blockquote' || block.type === 'footnoteDefinition' || block.type === 'list' || block.type === 'listItem') {
    return [block.type, block.ordered ? block.start : null, block.checked ?? null, ...block.children.map(child => blockContent(text, child))];
  }
  return [block.type, block.depth, blockSource(text, offsetOf(block), offsetOf(block), endOffsetOf(block), 'paragraph')];
}

/** Every node, and the blocks that the tree does not show, in source order. No two start on the same line. */
const everything = doc => doc.hasBlocks ? doc.nodes : [...doc.nodes, ...doc.blocks].sort((a, b) => a.start - b.start);

/** What an entry of `everything` holds itself. `retitled` leaves out the title, `releveled` a heading's level. */
function ownContent(doc, entry, {retitled = false, releveled = false} = {}) {
  const {ast, body} = entry;
  if (entry.type === 'heading') {
    const inline = ast.children;
    // A title underlined before and written with `#` now has a closing `#` escaped.
    const title = retitled || !inline.length ? '' : blockSource(doc.text, offsetOf(ast), offsetOf(inline[0]), endOffsetOf(inline.at(-1)), 'paragraph')
      .replace(/\\(?=#+$)/, '');
    return JSON.stringify(['heading', releveled ? 0 : entry.level, title, body?.raw ?? '']);
  }
  if (entry.type === 'block') return JSON.stringify([entry.kind, retitled ? entry.raw : blockContent(doc.text, ast)]);
  // A title that is a block of its own (`- ```js`, `- # x`) is in the body too.
  const rest = !body ? '' : body.kind === 'paragraph' ? body.raw : retitled ? body.raw.replace(/^.*/, '') : blockContent(doc.text, body.ast);
  return JSON.stringify(['item', entry.marker, retitled ? '' : sourceTitle(entry), rest && [body.kind, rest]]);
}

/** The title of a heading or an item with the text that goes on from it in the same node, however it is written. */
function titleText(doc, entry, withBody = true) {
  if (entry.type === 'heading' && entry.body && withBody) return `${titleText(doc, entry, false)}\n${entry.body.raw}`;
  if (entry.type !== 'heading') return sourceTitle(entry) + (entry.body?.kind === 'paragraph' ? `\n${entry.body.raw}` : '');
  if (entry.canRename) return sourceTitle(entry);
  return doc.text.slice(offsetOf(entry.ast), endOffsetOf(entry.ast)).split(/\r?\n/).slice(0, -1).map(line => line.trimStart()).join('\n')
    || sourceTitle(entry);
}

/**
 * Whether two runs of entries, from two documents, say the same and hold each other the same way. `releveled`: headings
 * may have other levels; `asItems`: the second has an item for each heading, `apart` from the text that goes on from it.
 */
function sameEntries(doc, entries, other, others, {releveled = false, asItems = false, apart = false} = {}) {
  return entries.length === others.length && entries.every((entry, index) => {
    const found = others[index];
    if (entries.indexOf(entry.parent) !== others.indexOf(found.parent)) return false;
    if (asItems && entry.type === 'heading') {
      return found.type === 'item' && titleText(doc, entry, !apart).trimEnd() === titleText(other, found).trimEnd();
    }
    return entry.type === found.type && ownContent(doc, entry, {releveled}) === ownContent(other, found, {releveled});
  });
}

/** Text as a document of its own, not at its very start, where `---` opens a frontmatter. */
const readAlone = (doc, text) => parseDocument(eolOf(text) + text, {blocks: doc.hasBlocks, obsidian: doc.obsidian});

/** Where text that the edits leave alone is after them. */
const shiftedBy = edits => offset => edits.reduce((at, edit) =>
  edit.end <= offset ? at + edit.text.length - (edit.end - edit.start) : at, offset);

/**
 * Refuses an edit that changes anything but what it is for: text gone, joined to other text or read as something else, or
 * in another place of the tree. Entries are told apart by where their text is, not by what it says, so it makes no
 * difference if others read the same. Text the tree does not show is kept the same way as text it shows.
 * @param {ParsedDocument} doc @param {ParsedDocument} updated
 * @param {{place: (offset: number) => number, removed?: SourceRange|null, retitled?: MarkdownNode|null,
 *  moved?: {node: MarkdownNode, at: number, parent?: MarkdownNode|null}[], releveled?: boolean,
 *  added?: {start: number, end: number, parent: MarkdownNode|null, like?: ParsedDocument|null, releveled?: boolean}|null}} edit
 *  `place`: the new offset of the text outside the moved subtrees. `moved`: where each starts now, and its parent, left
 *  undefined where the edit does not promise one. `added`: the range of the new text and the parent of what it adds,
 *  which reads `like` a document (`releveled`: but for the levels of its headings).
 */
function keepRest(doc, updated, code, {place, removed = null, retitled = null, moved = [], releveled = false, added = null}) {
  const after = everything(updated);
  const starts = new Map(after.map((entry, index) => [entry.start, index]));
  /** @type {Map<MarkdownNode|null, MarkdownNode|null>} */
  const now = new Map([[null, null]]);
  const counts = new Map();
  for (const entry of everything(doc)) {
    if (removed && within(entry, removed)) continue;
    const move = moved.find(({node}) => within(entry, node));
    let index;
    if (move) {
      const count = counts.get(move) ?? 0;
      counts.set(move, count + 1);
      index = starts.get(move.at) + count;
    } else {
      index = starts.get(place(entry.start));
    }
    const found = after[index];
    const options = {retitled: entry === retitled, releveled: releveled && !!move};
    if (!found || found.type !== entry.type || ownContent(updated, found, options) !== ownContent(doc, entry, options) ||
      (entry !== move?.node && (found.parent ?? null) !== now.get(entry.parent ?? null))) reject(code);
    now.set(entry, found);
  }
  for (const {node, parent} of moved) {
    if (parent !== undefined && now.get(node).parent !== now.get(parent)) reject(code);
  }
  const known = new Set(now.values());
  const others = after.filter(entry => !known.has(entry));
  if (known.size !== now.size || (!added ? others.length : !others.length)) reject(code);
  if (!added) return;
  if (others.some(entry => !within(entry, added) ||
    (!others.includes(entry.parent) && entry.parent !== now.get(added.parent)))) reject(code);
  if (added.like && !sameEntries(added.like, everything(added.like), updated, others, {releveled: added.releveled})) reject(code);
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
  const match = /^((?:[ \t]*>[ \t]?)*)([ \t]*)([-+*]|\d+[.)])(?:([ \t]+)(.*))?$/.exec(first);
  if (!match) return null;
  // A marker alone on its line, without even a space.
  const bare = match[4] === undefined;
  match[4] ??= '';
  match[5] ??= '';
  const blockColumn = indentSize(match[1]);
  const indent = indentSize(match[2], blockColumn);
  const markerEnd = indent + match[3].length;
  const gap = indentSize(match[4], blockColumn + markerEnd);
  return {
    prefix: match[1] + match[2] + match[3] + match[4],
    blockPrefix: match[1],
    marker: match[3],
    raw: match[5],
    // An item that starts with a blank line has its text one column after the marker, as in CommonMark.
    indent, gap, bodyIndent: markerEnd + (match[5] && gap <= 4 ? gap : 1), bare,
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

/** @param {import('mdast').RootContent} block @returns {BlockKind|null} null for what the tree never shows */
function blockKind(block) {
  switch (block.type) {
    case 'paragraph': case 'table': case 'heading': return block.type;
    case 'code': return block.lang?.toLowerCase() === 'mermaid' ? 'mermaid' : 'code';
    case 'math': return 'math';
    case 'comment': return 'comment';
    case 'footnoteDefinition': return 'footnote';
    case 'blockquote': return 'quote';
    default: return null;
  }
}

/**
 * Reads the lines of a block that starts at `start`. Only its containers' markers and indents stand before a block on
 * its first line, so the `>` there are its quotes, at any indent (a list in a list puts a quote four or more columns in).
 */
function blockLines(text, start) {
  const first = text.slice(lineStart(text, start), start);
  const count = first.split('>').length - 1;
  const quotes = new RegExp(`^(?:[ \\t]*>[ \\t]?){0,${count}}`);
  return {
    column: indentSize(first), count,
    /** The quote markers of a line; fewer than the block has on a lazy continuation line. */
    quotesOf: line => quotes.exec(line)[0]
  };
}

/**
 * Splits a line at a column into what its containers put there, with tabs written as spaces, and the rest as it is. A
 * tab that reaches past the column leaves spaces, as Markdown reads it. Text before the column ends the first part, other
 * than `quotes` quote markers, or with `any`.
 * @returns {[string, string]}
 */
function splitAt(line, column, quotes, any = false) {
  let head = '', index = 0;
  for (; index < line.length && head.length < column; index++) {
    const char = line[index];
    if (char === '\t') head += ' '.repeat(4 - head.length % 4);
    else if (char === ' ' || any || (char === '>' && quotes-- > 0)) head += char;
    else break;
  }
  return [head.slice(0, column), ' '.repeat(Math.max(0, head.length - column)) + line.slice(index)];
}

/**
 * The Markdown of `from` to `end` in the block at `start`, without its containers' part of each further line: the
 * quote markers, and the indent up to the block's own column. Lines of a paragraph or table have no indent of their own.
 */
function blockSource(text, start, from, end, kind) {
  const {column, count, quotesOf} = blockLines(text, start);
  const keepsIndent = kind !== 'paragraph' && kind !== 'table' && kind !== 'heading';
  return text.slice(from, end).split(/\r?\n/).map((line, index) => {
    if (!index) return line;
    if (keepsIndent) return splitAt(line, column, count)[1];
    const rest = line.slice(quotesOf(line).length);
    return rest.slice(leading(rest).length);
  }).join('\n');
}

/**
 * The lines whose tabs or spaces say something: where the text of a line of code starts (`column`), and where the last
 * list marker of a line ends (`marker`), by the start of the line.
 * @returns {Map<number, {column?: number, quotes?: number, first?: boolean, marker?: number}>}
 */
function lineDetails(text, ast) {
  const details = new Map();
  const visit = block => {
    const start = offsetOf(block);
    if (block.type === 'code' || block.type === 'math' || block.type === 'comment') {
      const {column, count} = blockLines(text, start);
      const fenced = block.type !== 'code' || /^(?:`{3}|~{3})/.test(text.slice(start, start + 3));
      const first = lineStart(text, start);
      for (let at = fenced ? lineEnd(text, first) : first; at < endOffsetOf(block); at = lineEnd(text, at)) {
        details.set(at, {column: column + (fenced ? 0 : 4), quotes: count, first: at === first});
      }
      return;
    }
    if (block.type === 'listItem') {
      const marker = start + /^(?:[-+*]|\d+[.)])[ \t]*/.exec(text.slice(start, start + 200))[0].length;
      details.set(lineStart(text, start), {marker});
    }
    if (block.type === 'paragraph' || block.type === 'heading' || block.type === 'table') return;
    for (const child of block.children ?? []) visit(child);
  };
  visit(ast);
  return details;
}

/**
 * Writes whole lines of Markdown for another container: only the containers' indent and quote markers of each line change.
 * Code keeps its text exactly, tabs and blank lines with spaces included.
 * @param {string} text @param {import('mdast').Root} ast @param {SourceRange} range
 * @param {{quotes?: number, indent?: number, body?: number, lazy?: boolean}} from The quotes around the lines, the column
 *  after them, and the column of the text. A lazy continuation line, left of the text, is put in line with it, or with
 *  `lazy` stays as far left as it was.
 * @param {{quote: string, indent: number, indentText?: string}} to
 */
function placeSource(text, ast, {start, end}, {quotes = 0, indent = 0, body = indent, lazy = false}, to) {
  const outer = new RegExp(`^(?:[ \\t]*>[ \\t]?){0,${quotes}}`);
  const details = lineDetails(text, ast);
  const lead = width => to.indentText !== undefined && width >= to.indent
    ? to.indentText + ' '.repeat(width - to.indent) : ' '.repeat(Math.max(0, width));
  const lines = text.slice(start, end).split(/(\r?\n)/);
  let at = start;
  for (let index = 0; index < lines.length; index += 2) {
    const line = lines[index];
    const known = details.get(at);
    const lineAt = at;
    at += line.length + (lines[index + 1]?.length ?? 0);
    let head, rest;
    if (known?.column !== undefined) {
      [head, rest] = splitAt(line, known.column, known.quotes, known.first);
      head = head.slice(outer.exec(head)[0].length);
    } else {
      const marks = outer.exec(line)[0];
      const column = indentSize(marks);
      // Tabs before the text or after a marker stand for other columns once the line moves by less than a tab.
      const length = Math.max(known ? known.marker - lineAt : 0, marks.length + /^[ \t]*(?:>[ \t]*)*/.exec(line.slice(marks.length))[0].length);
      const fixed = (indentSize(to.quote) + to.indent - column - indent) % 4 === 0;
      const width = indentSize(line.slice(0, length));
      if (line.slice(marks.length).trim() && (index === 0 || !fixed) && line.slice(marks.length, length).includes('\t')) {
        [head, rest] = splitAt(line, width, 0, true);
        // The quote markers as written can hold a tab too.
        head = head.slice(column);
      } else {
        rest = line.slice(marks.length);
        let columns = 0, consumed = 0;
        while (consumed < rest.length && columns < (index ? body : indent) && /[ \t]/.test(rest[consumed])) {
          columns += rest[consumed++] === '\t' ? 4 - (column + columns) % 4 : 1;
        }
        head = ' '.repeat(columns);
        rest = rest.slice(consumed);
      }
    }
    if (!head.trim() && (known?.column === undefined ? !rest.trim() : !rest)) {
      if (index < lines.length - 1) lines[index] = to.quote.trimEnd();
      continue;
    }
    const spaces = /^ */.exec(head)[0].length;
    const least = !index ? indent : lazy && known?.column === undefined ? 0 : body;
    lines[index] = afterQuote(to.quote, lead(Math.max(least, spaces) + to.indent - indent) + head.slice(spaces) + rest);
  }
  return lines.join('');
}

/**
 * The tree contains top-level headings and list items. Everything else, including frontmatter, tables, paragraphs,
 * code blocks, and comments, stays in the source document untouched. Heading parents follow heading depth.
 *
 * With `blocks`, paragraphs, code blocks and tables are nodes too (docs/SPEC.md#本文のブロック): under the item that
 * contains them in Markdown, else the section, else at the top. A paragraph right below a heading is the heading's `body`
 * instead, as the further lines of an item are the item's. A block quote is then one node, with nothing in it a node
 * of its own; without `blocks` the lists in it are nodes as ever, and a heading in it is a hidden block. Other headings and items are the same either way, and
 * `blocks` of the result lists the blocks in both cases, so an edit of a tree that does not show them can keep them.
 * With `obsidian`, Obsidian's own syntax is read too: a `%%` comment is then a block, and nothing in it is a node.
 * @param {string} text
 * @param {{blocks?: boolean, obsidian?: boolean}} [options]
 * @returns {ParsedDocument}
 */
export function parseDocument(text, {blocks = false, obsidian = false} = {}) {
  const blocked = {text, roots: [], nodes: [], headings: [], listItemStarts: new Set(), blocks: [], editBlock: unsupportedMarkdown, editBlockCode: 'unsupportedMarkdown'};
  if (/^\uFEFF|\0|\uFFFD/u.test(text) || mixedLineEndings(text)) return blocked;
  try {
    return parseTree(text, blocked, blocks, obsidian);
  } catch {
    // Keep the source available even if the Markdown parser exceeds its limits.
    return blocked;
  }
}

function parseTree(text, blocked, withBlocks, obsidian) {
  const ast = parserOf({obsidian}).parse(text);
  if (/^(---|\+\+\+)[ \t]*(?:\r?\n|$)/.test(text) && !['yaml', 'toml'].includes(ast.children[0]?.type)) return blocked;
  const blocks = [...ast.children];
  const itemOffsets = new Set();
  const markOffsets = new Map();
  const definitionBlocks = [];
  const footnotes = [];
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
    // A formula or comment that does not end could go on over everything after it.
    if (block.type === 'math' || block.type === 'comment') {
      if (!block.closed) return blocked;
      continue;
    }
    if (block.type === 'text') {
      const raw = text.slice(offsetOf(block), endOffsetOf(block));
      // A marker without its other half could be a formula or a comment this parser does not see. For Obsidian it sees
      // every comment, and `%%` left in a line of text is text.
      if ((obsidian ? /\$\$/ : /(?:\$\$|%%)/).test(raw)) return blocked;
    }
    if (obsidian && /^(?:footnote|inlineFootnote)/.test(block.type)) footnotes.push(block);
    if (block.children) {
      for (const child of block.children) blocks.push(child);
    }
  }
  const roots = [], nodes = [], headings = [];
  /** @type {BlockNode[]} */
  const docBlocks = [];
  // Every list item, in quotes and without a displayable label too.
  const listItemStarts = new Set([...itemOffsets].sort((a, b) => a - b).map(offset => lineStart(text, offset)));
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
    let titleLength = titleWithoutTrailingSpace(raw).length;
    // Of the blocks, only a paragraph can end with a mark.
    const marksUpTo = length => extra.kind && extra.kind !== 'paragraph' ? []
      : trailingMarks(raw, length, offset => markOffsets.get(titleOffset + offset));
    let marks = marksUpTo(titleLength);
    // Obsidian's block id stays the end of its block, after the marks.
    if (obsidian && !marks.length) {
      const before = titleWithoutTrailingSpace(raw.slice(0, blockIdStart(raw.slice(0, titleLength)))).length;
      marks = marksUpTo(before);
      if (marks.length) titleLength = before;
    }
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
    if (type === 'block') docBlocks.push(n);
    if (type !== 'block' || withBlocks) {
      (parent ? parent.children : roots).push(n);
      nodes.push(n);
    }
    return n;
  }

  function bodyOf(kind, block, start, from, end) {
    const raw = blockSource(text, start, from, end, kind);
    // A block id on its own line below the title is hidden, as one at the end of the title is.
    return {kind, start: from, end, raw, ast: block, ...(obsidian && kind === 'paragraph' && isOnlyBlockId(raw) && {hidden: true})};
  }

  function addBlock(block, parent) {
    const kind = blockKind(block);
    if (!kind) return;
    const start = offsetOf(block), end = endOffsetOf(block);
    if (withBlocks && parent?.type === 'heading' && kind === 'paragraph' && lineStart(text, start) === headingContentEnd(text, parent)) {
      // Text right below a heading goes on from its title, as the further lines of an item do. After a blank line it is
      // a node of its own.
      parent.body = bodyOf(kind, block, start, start, end);
      return;
    }
    if (parent?.type === 'item' && parent.titleStart !== undefined && lineStart(text, start) === lineStart(text, parent.titleStart)) {
      // An item's first block is the item itself: its first line is the title the node already has.
      let from = start;
      if (kind === 'paragraph') {
        from = lineEnd(text, start);
        if (from >= end) return;
        const line = getLine(text, from);
        const quotes = blockLines(text, start).quotesOf(line);
        from += quotes.length + leading(line.slice(quotes.length)).length;
      }
      parent.body = bodyOf(kind, block, start, from, end);
      return;
    }
    const before = text.slice(lineStart(text, start), start);
    const blockPrefix = blockLines(text, start).quotesOf(before);
    const n = attach('block', text.slice(start, end), block, parent, {
      kind, indent: indentSize(before.slice(blockPrefix.length), indentSize(blockPrefix)), blockPrefix,
      canRename: false, titleStart: start, titleEnd: end
    });
    n.raw = blockSource(text, start, start, end, kind);
    if (n.importance) {
      n.sourceRaw = n.raw;
      const at = n.raw.lastIndexOf(n.markRun);
      n.raw = n.raw.slice(0, at) + n.raw.slice(at + n.markRun.length);
    }
  }

  function addNestedBlocks(block, parent) {
    for (const child of block.children || []) {
      if (child.type === 'list') addList(child, parent);
      else if (child.type === 'blockquote' && !withBlocks) addNestedBlocks(child, parent);
      else addBlock(child, parent);
    }
  }

  function addList(list, parent) {
    for (const item of list.children || []) {
      const offset = offsetOf(item);
      // Stacked markers such as `- - text` open a nested item on the parent's own line.
      // Keep that line as one node whose title is the source after the first marker.
      if (parent?.type === 'item' && lineStart(text, offset) === parent.start) {
        addNestedBlocks(item, parent);
        continue;
      }
      const details = itemInfo(text, offset);
      if (!details) continue;
      const first = item.children[0];
      if (!details.raw && first && first.type !== 'list') {
        // The item's text starts on the line after its marker; it is read as if it were written beside the marker.
        const from = lineStart(text, offsetOf(first));
        // A task's paragraph starts after its checkbox.
        const task = typeof item.checked === 'boolean' ? /\[[^\]]{1,2}\][ \t]+$/.exec(text.slice(from, offsetOf(first)))?.[0] ?? '' : '';
        details.contentStart = offsetOf(first) - task.length;
        details.raw = getLine(text, from).slice(details.contentStart - from);
        details.contentEnd = details.contentStart + details.raw.length;
        details.bare = false;
      }
      const n = attach('item', details.raw, item, parent, {
        indent: details.indent, indentText: details.indentText,
        gap: details.gap, bodyIndent: details.bodyIndent,
        blockPrefix: details.blockPrefix, marker: details.marker, bare: details.bare,
        titleStart: details.contentStart, titleEnd: details.contentEnd,
        canRename: true
      });
      addNestedBlocks(item, n);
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
    } else if (block.type === 'blockquote' && !withBlocks) {
      // A heading in a quote starts no section: it is one of the blocks there, and the lists stay under the section around.
      addNestedBlocks(block, stack.at(-1)?.node ?? null);
    } else {
      addBlock(block, stack.at(-1)?.node ?? null);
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
  const parsed = {text, roots, nodes, headings, listItemStarts, blocks: docBlocks, ...(withBlocks && {hasBlocks: true}), ...(obsidian && {obsidian: true}),
    definitions: linkDefinitions(text, definitionBlocks, obsidian ? footnotes : null)};
  trees.set(parsed, ast);
  return parsed;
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

/**
 * Where in a title or a paragraph its mark goes: at the end, but before a block id of Obsidian, which must stay the end.
 * -1 when there is no place: after an id that is all of the text the mark would end it, and before it the mark would be a
 * block of its own.
 */
function markPlace(text, obsidian) {
  if (obsidian && isOnlyBlockId(text)) return -1;
  const end = titleWithoutTrailingSpace(text).length;
  return obsidian ? titleWithoutTrailingSpace(text.slice(0, blockIdStart(text.slice(0, end)))).length || end : end;
}

/** Whether a title (without trailing space) ends with marks, read by the same parser and rules as a document's. */
function endsWithMark(title, obsidian) {
  const place = markPlace(title, obsidian);
  if (place >= 0) title = title.slice(0, place);
  const colors = new Map();
  const visit = node => {
    if (node.type === 'html' && markByComment.has(node.value)) colors.set(offsetOf(node), markByComment.get(node.value));
    for (const child of node.children ?? []) visit(child);
  };
  visit(parserOf({obsidian}).parse(title));
  return trailingMarks(title, title.length, offset => colors.get(offset)).length > 0;
}

export function renameNode(doc, node, raw) {
  assertTreeEditable(doc, node);
  if (!isText(raw) || !raw.trim()) reject('oneLineName');
  if (node?.type === 'block') reject('staleTreeEdit');
  if (!node?.canRename || !Number.isInteger(node.titleStart)) reject('unsupportedHeadingRename');
  const title = titleWithoutTrailingSpace(raw);
  // Keep the marks as written; a name typed with a mark of its own keeps that one. Whether the name ends with a mark
  // is decided as for any title, so text that only looks like one (escaped, in code) does not replace the color.
  const at = markPlace(title, doc.obsidian);
  const kept = node.markRun && !endsWithMark(title, doc.obsidian);
  if (kept && at < 0) reject('textLosesMark');
  const text = kept ? `${raw.slice(0, at)}${node.markRun}${raw.slice(at)}` : raw;
  return titleEdit(doc, node, {start: node.titleStart, end: node.titleEnd, text});
}

/**
 * An edit inside a node's title, which leaves everything else as it is. A name given to an empty item would take in a
 * line of text right after it, so a blank line then sets them apart; a title that holds a block (`- ```js`) or stands
 * on the line after its marker cannot become just any text. What would read differently is refused.
 */
function titleEdit(doc, node, {start, end, text}) {
  // A marker alone on its line needs a space before its text.
  const lead = node.bare ? ' ' : '';
  const way = blank => () => {
    const edits = [{start, end, text: lead + text}];
    if (blank) edits.push({start: lineEnd(doc.text, node.titleEnd), end: lineEnd(doc.text, node.titleEnd), text: (node.blockPrefix ?? '').trimEnd() + eolOf(doc.text)});
    const change = treeEdit(doc, (node.titleStart ?? node.start) + lead.length, ...edits);
    change.verifyMove = updated => keepRest(doc, updated, 'editStructureChanged', {place: shiftedBy(edits), retitled: node});
    return change;
  };
  return firstSafe(way(false), ...(node.type === 'item' && !node.raw.trim() ? [way(true)] : []));
}

/**
 * The Markdown that editing a node's text in the tree starts from: a block's, or the text that goes on from the title of
 * a heading or an item, or the other block an item starts with; null for a title alone. The indent of what holds it is
 * left out, and so is the mark that ends a paragraph.
 * @param {MarkdownNode} node @returns {{kind: BlockKind, raw: string} | null}
 */
export function editableText(node) {
  return node.type === 'block' ? node : node.body ?? null;
}

/**
 * The markers a new line takes to go on in the quote that `before` (the text of a quote up to the cursor) ends in. In
 * code or a formula inside the quote only those around it: a `>` of its own text is not carried on.
 * @param {string} before
 */
export function quoteMarkers(before) {
  const line = before.slice(before.lastIndexOf('\n') + 1);
  const markers = /^(?:[ \t]{0,3}>[ \t]?)+/.exec(line)?.[0].match(/[ \t]*>[ \t]?/g) ?? [];
  if (!markers.length) return '';
  // The block the text ends in, and how many quotes are around it.
  const lastBlock = text => {
    let node = /** @type {any} */ (parser.parse(text)), quotes = 0;
    while (node.type !== 'code' && node.type !== 'math' && node.children?.length) {
      if (node.type === 'blockquote') quotes++;
      node = node.children.at(-1);
    }
    return {node, quotes};
  };
  const {node, quotes} = lastBlock(before);
  if (node.type !== 'code' && node.type !== 'math') return markers.join('');
  // Still open if one more line goes into it, at its own column (it can be in a list in the quote).
  const outer = markers.slice(0, quotes).join(''), column = node.position.start.column - 1;
  const next = lastBlock(`${before}\n${outer.padEnd(column)}x`);
  return next.node.type === node.type && next.quotes === quotes && next.node.position.start.offset === node.position.start.offset ? outer : markers.join('');
}

/** Pairs of equal lines of two texts, in order (the longest such sequence). */
function equalLines(before, after) {
  const pairs = [];
  let start = 0, endBefore = before.length, endAfter = after.length;
  while (start < endBefore && start < endAfter && before[start] === after[start]) pairs.push([start, start++]);
  const tail = [];
  while (endBefore > start && endAfter > start && before[endBefore - 1] === after[endAfter - 1]) tail.unshift([--endBefore, --endAfter]);
  const rows = endBefore - start, columns = endAfter - start;
  // Two texts of thousands of lines, rewritten throughout, are compared line by line at the same place.
  if (rows * columns > 4_000_000) {
    for (let at = start; at < Math.min(endBefore, endAfter); at++) if (before[at] === after[at]) pairs.push([at, at]);
    return [...pairs, ...tail];
  }
  const lengths = Array.from({length: rows + 1}, () => new Uint32Array(columns + 1));
  for (let row = rows - 1; row >= 0; row--) {
    for (let column = columns - 1; column >= 0; column--) {
      lengths[row][column] = before[start + row] === after[start + column] ? lengths[row + 1][column + 1] + 1
        : Math.max(lengths[row + 1][column], lengths[row][column + 1]);
    }
  }
  for (let row = 0, column = 0; row < rows && column < columns;) {
    if (before[start + row] === after[start + column]) pairs.push([start + row++, start + column++]);
    else if (lengths[row + 1][column] >= lengths[row][column + 1]) row++;
    else column++;
  }
  return [...pairs, ...tail];
}

/**
 * Replaces the text of a node (`editableText`) by `text`. Only lines that differ are written; the others keep every
 * character, and so does all else. The text can become several blocks or list items, or blocks of another kind, as long
 * as every other node stays what and where it is; a blank line is added where it would join the text beside it. Empty
 * text removes what goes on from a title, and is refused for a block. Returns null when nothing changes, and throws
 * when there is no such way to write it.
 * @param {ParsedDocument} doc @param {MarkdownNode} node @param {string} text @returns {TreeEdit | null}
 */
export function editText(doc, node, text) {
  assertTreeEditable(doc, node);
  const part = editableText(node);
  if (!part || !doc.hasBlocks) reject('staleTreeEdit');
  text = text.replace(/\r\n?/g, '\n');
  if (text === part.raw) return null;
  const own = node.type === 'block', after = !own && part.kind === 'paragraph';
  const start = own ? node.titleStart : part.start, end = own ? node.titleEnd : part.end;
  // Blank lines around the text belong to no block.
  text = text.replace(/^(?:[ \t]*\n)+|(?:\n[ \t]*)+$/g, '');
  if (text === part.raw) return null;
  if (!text.trim()) {
    if (!after) reject('emptyText');
    return checkedText(doc, node, [[{start: lineStart(doc.text, start), end: lineEnd(doc.text, end), text: ''}]], null);
  }
  const source = doc.text.slice(start, end).split(/\r?\n/);
  const before = blockSource(doc.text, start, start, end, part.kind).split('\n');
  const starts = [];
  for (let at = start, index = 0; index < source.length; at = lineEnd(doc.text, at), index++) starts.push(at);
  // What its containers put before each further line: the indent up to the text.
  const holder = after && node.type === 'item' ? node.titleStart : start;
  const indent = doc.text.slice(lineStart(doc.text, holder), holder).replace(/[^\t]/g, ' ');
  const eol = eolOf(doc.text);
  const marks = own ? node.markRun : undefined;

  /** @param {string[]} lines @param {'own'|'changed'} aligned Whether a changed line keeps its indent, or gets that of the containers. */
  const linesEdit = (lines, aligned) => {
    const edits = [], pairs = [...equalLines(before, lines), [before.length, lines.length]];
    const write = index => lines[index] && indent + lines[index];
    let old = 0, next = 0;
    for (const [oldEnd, nextEnd] of pairs) {
      for (; old < oldEnd && next < nextEnd; old++, next++) {
        const from = starts[old], to = from + source[old].length;
        const head = source[old].endsWith(before[old]) ? source[old].length - before[old].length : 0;
        if (!old) edits.push({start: from, end: to, text: lines[next]});
        else if (aligned === 'own' && lines[next] && head + before[old].length === source[old].length) edits.push({start: from + head, end: to, text: lines[next]});
        else edits.push({start: from, end: to, text: write(next)});
      }
      if (old < oldEnd && !old) {
        // The first lines are gone: the next one takes their place.
        edits.push({start: starts[0], end: starts[oldEnd] + source[oldEnd].length, text: lines[nextEnd]});
        old = oldEnd;
      } else if (old < oldEnd) {
        // Lines that are gone, each with the line break before it.
        edits.push({start: starts[old - 1] + source[old - 1].length, end: starts[oldEnd - 1] + source[oldEnd - 1].length, text: ''});
        old = oldEnd;
      }
      if (next < nextEnd) {
        const added = [];
        for (; next < nextEnd; next++) added.push(next);
        if (old) edits.push({start: starts[old - 1] + source[old - 1].length, end: starts[old - 1] + source[old - 1].length, text: added.map(index => eol + write(index)).join('')});
        else edits.push({start: starts[0], end: starts[0], text: added.map(index => (index ? write(index) : lines[index]) + eol).join('') + indent});
      }
      old++; next++;
    }
    return joined(doc.text, edits);
  };
  // The mark stays at the end, or with the first paragraph where the text ends with another block.
  const typed = text.split('\n'), texts = [typed];
  if (marks && !endsWithMark(titleWithoutTrailingSpace(text), doc.obsidian)) {
    /** The text with the mark in its paragraph that ends with the line `at`: nothing when there is no place for it. */
    const withMark = at => {
      // A block id on a line of its own stays alone there.
      const line = at > 0 && markPlace(typed[at], doc.obsidian) < 0 && typed[at - 1].trim() ? at - 1 : at;
      const place = markPlace(typed[line], doc.obsidian);
      if (place < 0) return [];
      return [typed.map((each, index) => index === line ? each.slice(0, place) + marks + titleWithoutTrailingSpace(each.slice(place)) : each)];
    };
    const blank = typed.findIndex(line => !line.trim());
    texts.splice(0, 1, ...withMark(typed.length - 1), ...(blank > 0 ? withMark(blank - 1) : []));
    if (!texts.length) reject('textLosesMark');
  }
  const around = [];
  const top = lineStart(doc.text, start), bottom = lineEnd(doc.text, Math.max(start, end - 1));
  // An item's own first line has no blank line before it.
  const blankBefore = (own || node.type === 'heading') ? [{start: top, end: top, text: eol}] : null;
  const blankAfter = bottom < doc.text.length ? [{start: bottom, end: bottom, text: eol}] : null;
  for (const [first, last] of [[null, null], [null, blankAfter], [blankBefore, null], [blankBefore, blankAfter]]) {
    if ((first ?? last) || !around.length) around.push([first ?? [], last ?? []]);
  }
  const ways = [];
  for (const lines of texts) {
    for (const aligned of /** @type {const} */ (['own', 'changed'])) {
      const edits = linesEdit(lines, aligned);
      for (const [first, last] of around) ways.push(joined(doc.text, [...first, ...edits, ...last]));
    }
  }
  try {
    return checkedText(doc, node, ways, marks ?? null);
  } catch (error) {
    if (!(error instanceof EditError) || !marks) throw error;
    // Whether the mark alone is what stands in the way.
    try {
      checkedText(doc, node, (['own', 'changed']).flatMap(aligned => around.map(([first, last]) =>
        joined(doc.text, [...first, ...linesEdit(typed, /** @type {any} */ (aligned)), ...last]))), null);
    } catch { throw error; }
    reject('textLosesMark');
  }
}

/** Edits in source order as edits that do not start at the same place. */
function joined(text, edits) {
  const result = [];
  for (const edit of edits) {
    const last = result.at(-1);
    if (text.slice(edit.start, edit.end) === edit.text) continue;
    if (last && last.end === edit.start) result.splice(-1, 1, {start: last.start, end: edit.end, text: last.text + edit.text});
    else result.push(edit);
  }
  return result;
}

/** The first of some ways to write the text of a node that keeps everything else. */
function checkedText(doc, node, ways, marks) {
  const part = editableText(node), own = node.type === 'block', start = own ? node.titleStart : part.start, end = own ? node.titleEnd : part.end;
  const known = new Set();
  const attempts = ways.filter(edits => edits.length && !known.has(JSON.stringify(edits)) && known.add(JSON.stringify(edits))).map(edits => () => {
    const grown = edits.reduce((sum, edit) => sum + edit.text.length - (edit.end - edit.start), 0);
    // Where text outside the edited lines is now: before or after all of them.
    const place = offset => offset < start ? offset : offset + grown;
    const change = treeEdit(doc, own ? Math.min(...edits.map(edit => edit.start), start) : node.start, ...edits);
    change.verifyMove = updated => keepBesides(doc, updated, node, {place, start: lineStart(doc.text, start), end: end + grown, marks});
    return change;
  });
  if (!attempts.length) return null;
  const change = firstSafe(...attempts);
  try {
    prepareTreeEdit(doc.text, change);
  } catch (error) {
    if (error instanceof EditError && error.code === 'unsupportedMarkdown') reject('textNotClosed');
    throw error;
  }
  return change;
}

/** Refuses an edit of a node's text that changes another node, or leaves nothing of what it was. */
function keepBesides(doc, updated, node, {place, start, end, marks}) {
  const own = node.type === 'block', after = everything(updated), starts = new Map(after.map(entry => [entry.start, entry]));
  /** @type {Map<MarkdownNode|null, MarkdownNode|null>} */
  const now = new Map([[null, null]]);
  for (const entry of everything(doc)) {
    if (own && entry === node) continue;
    const found = starts.get(place(entry.start));
    if (!found || found.type !== entry.type || (found.parent ?? null) !== now.get(entry.parent ?? null) ||
      (entry === node ? heldTitle(entry, node) !== heldTitle(found, node) : ownContent(updated, found) !== ownContent(doc, entry))) reject('textChangesOthers');
    now.set(entry, found);
  }
  const known = new Set(now.values()), added = after.filter(entry => !known.has(entry));
  if (own && !added.length) reject('textChangesOthers');
  const holder = now.get(own ? node.parent : node);
  // A heading starts a section of its own where its level puts it; that it takes nothing else in was checked above.
  if (added.some(entry => entry.start < start || endOffsetOf(entry.ast) > end ||
    (entry.type !== 'heading' && !added.includes(entry.parent) && (entry.parent ?? null) !== holder))) reject('textChangesOthers');
  if (marks && !added.some(entry => entry.mark || entry.markRun)) reject('textLosesMark');
}

/** What stays of a node whose text is edited: its title, or only its marker where the text starts on the same line. */
function heldTitle(entry, node) {
  const whole = node.body && node.body.kind !== 'paragraph';
  return JSON.stringify([entry.level ?? entry.marker, whole ? '' : sourceTitle(entry)]);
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
  if (node.type === 'block' && node.kind !== 'paragraph') reject('cannotMarkBlock');
  if (color !== null && !markColors.includes(color)) throw new TypeError(`Unknown mark color: ${color}`);
  const focusOffset = node.titleStart ?? node.start;
  const comment = color && markComment(color);
  if (node.importance) {
    if (comment && node.markRun.trim() === comment) return null;
    const space = doc.text[node.importance.start] === ' ' ? ' ' : '';
    return titleEdit(doc, node, {...node.importance, text: comment ? space + comment : ''});
  }
  if (!comment) return null;
  // The further lines of a block have the signs of what holds it in the source only.
  const place = markPlace(node.type === 'block' ? doc.text.slice(node.titleStart, node.titleEnd) : node.raw, doc.obsidian);
  if (place < 0) reject('cannotMarkBlock');
  const at = focusOffset + place;
  // `[/]` right before a line break is text for Obsidian, and a space after it would make it a task.
  const space = doc.obsidian && node.type === 'item' && /^\[.\]$/.test(node.raw) && node.ast.checked !== true && node.ast.checked !== false ? '' : ' ';
  const change = titleEdit(doc, node, {start: at, end: at, text: space + comment});
  // A comment that goes on in the next line would take the mark in.
  if (doc.obsidian && !prepareTreeEdit(doc.text, change)?.document.nodes.some(({start, mark}) => start === node.start && mark === color)) reject('cannotMarkBlock');
  return change;
}

export function taskMarker(node) {
  if (node.type !== 'item') return null;
  if (typeof node.ast.checked !== 'boolean' && !/^\[[ xX]\][ \t]*$/.test(node.raw)) return null;
  // The parser decides what is a task: any one character for Obsidian.
  return /^\[[^\]]\](?:[ \t]+|$)/u.exec(node.raw)?.[0] ?? null;
}

export function toggleTask(doc, node) {
  assertTreeEditable(doc, node);
  if (!canToggleTask(node)) return null;
  const marker = taskMarker(node);
  if (!marker) {
    return titleEdit(doc, node, {start: node.titleStart, end: node.titleStart, text: '[ ] '});
  }
  const start = node.titleStart + 1;
  const state = marker.slice(1, marker.indexOf(']'));
  return treeEdit(doc, node.titleStart, {start, end: start + state.length, text: state.trim() ? ' ' : 'x'});
}

export function canToggleTask(node) {
  return node?.type === 'item' && (Boolean(taskMarker(node)) ||
    node.ast.children[0]?.type === 'paragraph' || !node.raw.trim());
}

/**
 * Inserts lines at the start of a line, as written or, if that would join them to the text around them, with a blank
 * line (`blank`, with the quote markers of the place) on each side. What they add belongs to `parent`, and reads `like` a
 * document of their own.
 * @param {ParsedDocument} doc @param {number} at @param {string} content
 * @param {{parent: MarkdownNode|null, focus?: number, blank?: string, like?: ParsedDocument|null, releveled?: boolean}} options
 */
function insertAt(doc, at, content, {parent, focus = 0, blank = eolOf(doc.text), like = null, releveled = false}) {
  const {text} = doc;
  const eol = eolOf(text);
  const prefix = at > 0 && text[at - 1] !== '\n' ? eol : '';
  const way = (before, after) => () => {
    const suffix = at < text.length && text[at] !== '\n' && !content.endsWith(eol) ? eol : '';
    const inserted = prefix + before + content + suffix + after;
    const change = treeEdit(doc, at + prefix.length + before.length + focus, {start: at, end: at, text: inserted});
    change.verifyMove = updated => keepRest(doc, updated, 'editStructureChanged', {
      place: shiftedBy(change.edits), added: {start: at, end: at + inserted.length, parent, like, releveled}
    });
    return change;
  };
  return firstSafe(way('', ''), way(blank, ''), way('', blank), way(blank, blank));
}

/** The direct children of a section, before its first subsection, end here. */
function headingListEnd(node) {
  const firstHeading = node.children.find(child => child.type === 'heading');
  const direct = node.children.filter(child =>
    child.type !== 'heading' && (!firstHeading || child.start < firstHeading.start));
  return direct.at(-1)?.end ?? firstHeading?.start ?? node.end;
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
    const followsList = /^(?:[ \t]*>[ \t]?)*[ \t]*(?:[-+*]|\d+[.)])(?:[ \t]|$)/.test(previousLine);
    const gap = !before || before.endsWith(eol + eol) || followsList ? '' : before.endsWith(eol) ? eol : eol + eol;
    const tail = at < doc.text.length ? eol : '';
    return insertAt(doc, at, gap + '- ' + name + eol + tail, {parent: node, focus: gap.length + 2});
  }
  if (node.type === 'item') {
    const prefix = afterQuote(node.blockPrefix, childIndent(node)) + '- ';
    return insertAt(doc, node.end, prefix + name + eol, {parent: node, focus: prefix.length, blank: node.blockPrefix.trimEnd() + eol});
  }
  return reject('cannotAddHere');
}

/** A fragment as one list item, which then holds its body. Copied code that starts with its indent keeps it. */
function asListItem(doc, text, asBlock = false) {
  if (!asBlock || !/^(?: {4}|\t)/.test(text)) text = text.trimStart();
  return '- ' + placeSource(text, parserOf(doc).parse(text), {start: 0, end: text.length}, {}, {quote: '', indent: 2}).slice(2);
}

/**
 * Pastes under a heading or an item; a block has no children. A list is pasted as it is and anything else as the body
 * of one new item, unless `asBlocks` is set for a copied block: in a tree that shows blocks it stays a block.
 * @param {{asBlocks?: boolean}} [options]
 */
export function pasteSubtree(doc, node, clipboardText, {asBlocks = false} = {}) {
  assertTreeEditable(doc, node);
  if (node?.type === 'block') reject('blockHasNoChildren');
  if (!node || !['heading', 'item'].includes(node.type)) reject('selectPasteTarget');
  const text = clipboardText.replace(/\r\n?/g, '\n').replace(/^(?:[ \t]*\n)+|(?:\n[ \t]*)+$/g, '');
  if (!text.trim()) reject('emptyClipboardText');
  const keepBlocks = asBlocks && doc.hasBlocks;
  const source = keepBlocks || parserOf(doc).parse(text).children.every(block => block.type === 'list') ? text : asListItem(doc, text, asBlocks);

  return pasteChildSource(doc, node, source);
}

function pasteChildSource(doc, node, source, paragraphs = false) {
  const isHeading = node.type === 'heading';
  const headingPrefix = isHeading ? doc.text.slice(node.start, offsetOf(node.ast)) : '';
  const quote = !isHeading ? node.blockPrefix : headingPrefix.includes('>') ? headingPrefix : '';
  const indentText = node.type === 'item' ? childIndent(node) : ' '.repeat(node.indent);
  const eol = eolOf(doc.text);
  const content = placeSource(source, parser.parse(source), {start: 0, end: source.length}, {},
    {quote, indent: indentSize(indentText, indentSize(quote)), indentText}).replaceAll('\n', eol);
  const at = isHeading
    ? (paragraphs ? node.children.find(child => child.type === 'heading')?.start ?? node.end : headingListEnd(node))
    : node.end;
  const before = doc.text.slice(0, at);
  const blank = quote.trimEnd() + eol;
  // In a quote, a line with its markers alone is blank.
  const gap = before && !(quote ? /\r?\n[ \t]*(?:>[ \t]*)*\r?\n$/ : /\r?\n[ \t]*\r?\n$/).test(before) ? blank : '';
  const tail = at < doc.text.length && !(quote ? /^[ \t]*(?:>[ \t]*)*\r?\n/ : /^[ \t]*\r?\n/).test(doc.text.slice(at)) ? blank : '';
  return insertAt(doc, at, gap + content + eol + tail,
    {parent: node, focus: gap.length, blank, like: fragment(doc, source)});
}

/** Pasted text as a document of its own, to compare with how it reads in its new place. */
function fragment(doc, source) {
  const parsed = readAlone(doc, source);
  return parsed.editBlock ? null : parsed;
}

/** Paste at a tree position while respecting the section and list structure of Markdown. */
export function pasteSubtreeAt(doc, node, clipboardText, placement, headingText, options) {
  assertTreeEditable(doc, node);
  if (!['before', 'child', 'after'].includes(placement) || (!node && placement !== 'child')) {
    reject('choosePasteTarget');
  }

  const eol = eolOf(doc.text);
  if (headingText && (!node || node.type === 'heading')) {
    const source = readAlone(doc, headingText);
    const heading = source.headings[0];
    assertTreeEditable(source, heading);
    // Markdown copied outside Treepad can hold several sections, each with a level of its own.
    const sections = source.roots.filter(root => root.type === 'heading');
    const level = node ? node.level + Number(placement === 'child') : 1;
    if (!heading) reject('cutHeadingAgain');
    if (level > 6) reject('headingDepth');
    const at = placement === 'before' ? node.start : node?.end ?? doc.text.length;
    const content = sections.map(section => moveHeadingSlice(source, section, level)).join('').replace(/\r?\n/g, eol);
    const insert = layoutMovedSubtree(doc.text, at, content, eol, true, '');
    return insertAt(doc, at, insert.text, {parent: placement === 'child' ? node : node.parent, focus: insert.gap,
      like: source, releveled: true});
  }

  if (node && placement === 'child') return pasteSubtree(doc, node, clipboardText, options);
  if (node?.type === 'heading') reject('pasteListAsChild');
  let text = clipboardText.replace(/\r\n?/g, '\n');
  if (!node && options?.asBlocks) {
    if (doc.hasBlocks) {
      const at = doc.headings[0]?.start ?? doc.text.length;
      const insert = layoutMovedSubtree(doc.text, at, text.replaceAll('\n', eol), eol, true, '');
      return insertAt(doc, at, insert.text, {parent: null, focus: insert.gap, like: fragment(doc, text)});
    }
    text = asListItem(doc, text, true);
  }
  const source = parseDocument(text, {obsidian: doc.obsidian});
  const item = source.roots[0];
  assertTreeEditable(source, item);
  if (item?.type !== 'item' || source.roots.length !== 1) reject('copySubtreeAgain');
  const at = !node ? doc.headings[0]?.start ?? doc.text.length : placement === 'before' ? node.start : node.end;
  const quote = node?.blockPrefix ?? '';
  const content = moveSlice(source, item, node?.indent ?? 0, quote).replaceAll('\n', eol);
  const ordered = /^\d{1,9}[.)]$/.test(item.marker);
  const insert = layoutMovedSubtree(doc.text, at, content, eol, !node || ordered, quote.trimEnd());
  return insertAt(doc, at, insert.text, {parent: node?.parent ?? null, focus: insert.gap, blank: quote.trimEnd() + eol,
    like: fragment(doc, text)});
}

/**
 * Pastes Markdown copied outside Treepad as the last children of a node, or at the top level without one. It must be
 * a list or sections that start with their heading. The host can opt in to external paragraphs. Below a heading, sections stay sections;
 * below an item they become items, as when a heading is pasted there. Anything that would not read the same in its new
 * place is refused.
 * @param {ParsedDocument} doc @param {MarkdownNode|null} node @param {string} clipboardText
 * @param {{allowParagraphs?:boolean}} [options]
 */
export function pasteMarkdownBranch(doc, node, clipboardText, {allowParagraphs=false} = {}) {
  assertTreeEditable(doc, node);
  if (node?.type === 'block') reject('blockHasNoChildren');
  const lines = clipboardText.replace(/\r\n?/g, '\n').replace(/^(?:[ \t]*\n)+|(?:\n[ \t]*)+$/g, '').split('\n');
  // Nested items copied by whole lines are all indented; what they share says nothing about the branch.
  const shared = leading(lines[0]);
  const text = (lines.every(line => !line.trim() || line.startsWith(shared))
    ? lines.map(line => line.slice(shared.length)) : lines).join('\n');
  if (!text.trim()) reject('emptyClipboardText');
  // As below another text: `---` at the very start opens no frontmatter.
  const blocks = parserOf(doc).parse('\n' + text).children;
  const sections = blocks[0]?.type === 'heading';
  const paragraphs = allowParagraphs && blocks.length > 0 && blocks.every(block => block.type === 'paragraph');
  if (!sections && !paragraphs && !blocks.every(block => block.type === 'list')) reject('clipboardNotBranch');
  const source = readAlone(doc, text);
  if (source.editBlock) reject('clipboardNotBranch');

  if (sections) {
    if (!node || node.type === 'heading') return pasteSubtreeAt(doc, node, text, 'child', text);
    return pasteSubtree(doc, node, source.roots.map(root => copySubtreeText(source, root)).join('\n'));
  }
  if (paragraphs && node) return pasteChildSource(doc, node, text, true);
  if (node) return pasteSubtree(doc, node, text);
  const eol = eolOf(doc.text);
  const at = doc.headings[0]?.start ?? doc.text.length;
  const insert = layoutMovedSubtree(doc.text, at, text.replaceAll('\n', eol), eol, true, '');
  return insertAt(doc, at, insert.text, {parent: null, focus: insert.gap, like: source});
}

export function addSibling(doc, node, name = '') {
  assertTreeEditable(doc, node);
  if (!node) reject('chooseSiblingPosition');
  if (typeof name !== 'string' || /[\r\n]/.test(name)) reject('oneLineName');
  const eol = eolOf(doc.text);
  if (node.type === 'heading') {
    const prefix = '#'.repeat(node.level) + ' ';
    return insertAt(doc, node.end, prefix + name + eol, {parent: node.parent, focus: prefix.length});
  }
  if (node.type === 'item') {
    const prefix = node.blockPrefix + node.indentText + node.marker + ' ';
    return insertAt(doc, node.end, prefix + name + eol, {parent: node.parent, focus: prefix.length, blank: node.blockPrefix.trimEnd() + eol});
  }
  if (node.type === 'block') {
    const prefix = node.blockPrefix + ' '.repeat(node.indent) + '- ';
    const blank = node.blockPrefix.trimEnd() + eol;
    const gap = (doc.text[node.end - 1] === '\n' ? '' : eol) + blank;
    return insertAt(doc, node.end, gap + prefix + name + eol, {parent: node.parent, focus: gap.length + prefix.length, blank});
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

/** The container that blocks beside a node are in: the quote markers of its lines and the column after them. */
function containerOf(node) {
  if (node.type === 'block') return {quote: node.blockPrefix, indent: node.indent};
  const depth = value => value.split('>').length;
  const {parent} = node;
  return parent?.type === 'item' && depth(parent.blockPrefix) === depth(node.blockPrefix)
    ? {quote: parent.blockPrefix, indent: parent.bodyIndent} : {quote: node.blockPrefix, indent: 0};
}

/** The lines of an item with all it holds, or of a block, written for another container. In its own they stay as they are. */
function moveSlice(doc, node, indent, blockPrefix, range = node) {
  if (indent === node.indent && blockPrefix === node.blockPrefix) return doc.text.slice(range.start, range.end);
  const from = {quotes: node.blockPrefix.split('>').length - 1, indent: node.indent, body: node.type === 'item' ? node.bodyIndent : node.indent};
  const write = (lazy, to) => placeSource(doc.text, trees.get(doc), range, {...from, lazy}, to);
  const to = {quote: blockPrefix, indent};
  const aligned = write(false, to), kept = write(true, to);
  // Put in line with the text, what is text only because it stands left of it could start a table or a heading.
  return aligned === kept || readsAs(doc, node, write(false, {quote: '', indent: 0})) ? aligned : kept;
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
  if (source.type === 'heading' && (target.type === 'item' || target.type === 'block')) {
    // A section dropped on a list or a block uses the heading that owns it.
    while (target?.type === 'item' || target?.type === 'block') target = target.parent;
    target ??= root;
  }
  if (isAncestor(source, target)) return null;
  // A block has no children: a drop on it goes before or after it.
  const mode = target.type === 'virtual' ? 'child' : target.type === 'block' ? (fraction < .5 ? 'before' : 'after') : fraction < .25 ? 'before' : fraction > .75 ? 'after' : 'child';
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
  if (target?.type === 'block' && mode === 'child') reject('cannotAddHere');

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
  } else if (target && (source.type === 'block' || target.type === 'block') && target.type !== 'heading') {
    // Blank lines keep a block apart from what it is moved between, and an item from the blocks around it.
    dst = mode === 'before' ? target.start : target.end;
    const {quote, indent} = mode === 'child' ? {quote: target.blockPrefix, indent: target.bodyIndent} : containerOf(target);
    content = moveSlice(doc, source, indent, quote);
    separateBlock = true;
    gapPrefix = quote.trimEnd();
  } else if (target?.type === 'item') {
    dst = mode === 'before' ? target.start : target.end;
    const indent = mode === 'child' ? target.bodyIndent : target.indent;
    content = moveSlice(doc, source, indent, target.blockPrefix);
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
      const headerEnd = target.body ? lineEnd(original, target.body.end - 1) : headingContentEnd(original, target);
      if (mode === 'after') {
        dst = headerEnd;
      } else {
        dst = target.children.find(child => child.type === 'heading')?.start ?? target.end;
      }
      const prefix = original.slice(target.start, offsetOf(target.ast));
      if (prefix.includes('>')) blockPrefix = prefix;
    }
    content = moveSlice(doc, source, 0, blockPrefix);
    separateBlock = true;
    gapPrefix = blockPrefix.trimEnd();
  }
  if (dst > source.start && dst < source.end) reject('moveIntoOwnRange');
  if ((dst === source.start || dst === source.end) && content === original.slice(source.start, source.end)) {
    return treeEdit(doc, source.start);
  }

  const without = original.slice(0, source.start) + original.slice(source.end);
  const newAt = dst >= source.end ? dst - (source.end - source.start) : dst;
  const adjacent = dst === source.start || dst === source.end;
  const parent = !target ? null
    : mode === 'child' || (source.type !== 'heading' && target.type === 'heading' && mode === 'after')
      ? target : target.parent;
  // An item immediately before a heading belongs to the preceding section, if any.
  const verifyParent = !(source.type !== 'heading' && target?.type === 'heading' && mode === 'before');
  // `apart` puts blank lines around the moved text; `seam` leaves one where it was taken from.
  const way = (apart, seam) => () => {
    const {text, gap} = layoutMovedSubtree(without, newAt, content, eol,
      apart || separateBlock, gapPrefix, original.endsWith('\n'), apart || separateBlock || separateBefore);
    const left = seam && !adjacent ? (source.blockPrefix ?? '').trimEnd() + eol : '';
    const focusOffset = newAt + gap + (dst >= source.end ? left.length : 0);
    const removal = {start: source.start, end: source.end, text: left};
    const insertion = {start: dst, end: dst, text};
    const edits = adjacent ? [{...removal, text}]
      : dst < source.start ? [insertion, removal] : [removal, insertion];
    const change = treeEdit(doc, focusOffset, ...edits);
    change.verifyMove = updated => keepRest(doc, updated, 'moveStructureChanged', {
      place: shiftedBy(edits), releveled: source.type === 'heading',
      moved: [{node: source, at: focusOffset, parent: verifyParent ? parent : undefined}]
    });
    return change;
  };
  return firstSafe(way(false, false), way(true, false), way(false, true), way(true, true));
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
  // Items and blocks trade places with each other; a section only with one of its level.
  if (!other || (other.type === 'heading') !== (node.type === 'heading')) return null;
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
  const quoted = lower.blockPrefix?.includes('>') || upper.blockPrefix?.includes('>');
  const trailing = quoted
    ? /(?:\r?\n(?:[ \t]*>)*[ \t]*)*$/ : /(?:\r?\n[ \t]*)*$/;
  const split = node => {
    const slice = text.slice(node.start, node.end);
    const body = slice.replace(trailing, '');
    return [body, slice.slice(body.length)];
  };
  const [upperText, upperTail] = split(upper);
  const [lowerText, lowerTail] = split(lower);
  const between = text.slice(upper.end, lower.start);

  const swap = (adjust, apart = false) => {
    const placed = (body, node, indent) => adjust
      ? moveSlice(doc, node, indent, node.blockPrefix, {start: node.start, end: node.start + body.length}) : body;
    const lowerBody = placed(lowerText, lower, upper.indent);
    const upperBody = placed(upperText, upper, lower.indent);
    const blank = (lower.blockPrefix ?? '').trimEnd() + eol;
    const blankEnd = quoted ? /(?:^|\n)(?:[ \t]*>)*[ \t]*\r?\n$/ : /(?:^|\n)[ \t]*\r?\n$/;
    const blankStart = quoted ? /^\r?\n(?:[ \t]*>)*[ \t]*\r?\n/ : /^\r?\n[ \t]*\r?\n/;
    const lead = adjust && (apart || lateNumber(lower)) && upper.start > 0 && !blankEnd.test(text.slice(0, upper.start)) ? blank : '';
    let middle = upperTail + between;
    if (adjust && lateNumber(upper) && (middle.match(/\n/g) ?? []).length < 2) middle = middle.replace(/^\r?\n/, match => match + blank);
    let tail = lowerTail, ending = '';
    if (apart) {
      // A blank line wherever the moved text now meets other text.
      if (!blankStart.test(middle)) middle = middle.replace(/^(?:\r?\n)?/, eol + blank);
      if (!blankEnd.test(middle)) middle += ending = blank;
      const rest = tail + text.slice(lower.end);
      if (rest.trim() && !blankStart.test(rest)) tail += blank;
    }
    const lowerStart = upper.start + lead.length;
    // Where the upper subtree's text starts once the lower one is in front of it.
    const upperStart = lowerStart + lowerBody.length + middle.length;
    const change = treeEdit(doc, moved === lower ? lowerStart : upperStart,
      {start: upper.start, end: lower.end, text: lead + lowerBody + middle + upperBody + tail});
    const size = change.edits[0].text.length - (lower.end - upper.start);
    change.verifyMove = updated => keepRest(doc, updated, 'moveStructureChanged', {
      // Text between the two keeps its place before the end of the gap.
      place: offset => offset < upper.start ? offset : offset >= lower.end ? offset + size
        : upperStart - ending.length - (lower.start - offset),
      moved: [{node: upper, at: upperStart, parent: upper.parent}, {node: lower, at: lowerStart, parent: lower.parent}]
    });
    return change;
  };
  const plain = swap(false);
  if (upper.type === 'heading') return plain;
  // Sections apart, each way is tried only when the one before would read differently.
  return firstSafe(() => plain, () => swap(true), () => swap(true, true));
}

/** An ordered list item numbered other than 1 (0 included): it cannot start a list right after a line of text. */
const lateNumber = node => /^\d{1,9}[.)]$/.test(node.marker ?? '') && Number.parseInt(node.marker, 10) !== 1;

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
  // A blank line is left where the text around the node would otherwise join.
  const way = text => () => {
    const change = treeEdit(doc, node.start, {start: node.start, end: node.end, text});
    change.verifyMove = updated => keepRest(doc, updated, 'editStructureChanged', {place: shiftedBy(change.edits), removed: node});
    return change;
  };
  return firstSafe(way(''), way((node.blockPrefix ?? '').trimEnd() + eolOf(doc.text)));
}

/** The next same-kind sibling's position after deleting this subtree with `change`. */
export function nextSiblingAfterRemoval(doc, node, change = deleteNode(doc, node)) {
  const siblings = node.parent?.children ?? doc.roots;
  const next = siblings[siblings.indexOf(node) + 1];
  return next && (next.type === 'heading') === (node.type === 'heading')
    ? next.start - (node.end - node.start) + change.edits[0].text.length : null;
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
  return {change: deleteNode(doc, node), text: faithfulCopy(doc, node)};
}

/**
 * The text to copy: the titles as a list, or, when the subtree holds anything else (paragraphs, code and the like,
 * shown in the tree or not), all of its Markdown as a cut takes it.
 */
export function copySubtreeText(doc, node) {
  if (!node) reject('selectNodeToCopy');
  const text = copiedText(doc, node);
  // The titles alone can read otherwise, such as an empty item right after the title above it.
  return readsAs(doc, node, text) ? text : faithfulCopy(doc, node, withoutBlankEnd);
}

const withoutBlankEnd = text => text.replace(/(?:\r?\n[ \t]*)+$/, '');

/**
 * A subtree's whole Markdown. Refuses a copy that would read as something else than the subtree it is of, such as a
 * paragraph with a line that only stayed text because it stood left of its item. Compared with the source itself, before
 * anything is changed or stored. Text that goes on from a heading can be text only there (`===` below `# x`); set apart
 * by a blank line it is still text, then a paragraph of its own under the item.
 */
function faithfulCopy(doc, node, finish = text => text) {
  for (const apart of [false, true]) {
    const text = finish(subtreeMarkdown(doc, node, apart));
    if (readsAs(doc, node, text, apart)) return text;
  }
  return reject('cannotCopyStructure');
}

/** Whether text on its own reads as a subtree of the document does, with an item for each heading. `apart`: the text that
 *  goes on from a heading is a paragraph under it. */
function readsAs(doc, node, text, apart = false) {
  const copy = readAlone(doc, text);
  if (copy.editBlock) return false;
  const entries = everything(doc).filter(entry => within(entry, node)).flatMap(entry => !apart || entry.type !== 'heading' || !entry.body ? [entry]
    : [entry, /** @type {any} */ ({...entry.body, type: 'block', parent: entry})]);
  return sameEntries(doc, entries, copy, everything(copy), {asItems: true, apart});
}

function copiedText(doc, node) {
  if (node.type === 'block') return subtreeMarkdown(doc, node).replace(/(?:\r?\n)+$/, '');
  const inside = doc.nodes.filter(candidate => candidate.type !== 'block' && within(candidate, node));
  const titleLines = new Set(inside.flatMap(candidate => candidate.type === 'heading'
    ? [candidate.start, lineStart(doc.text, endOffsetOf(candidate.ast) - 1)]
    : [candidate.start, lineStart(doc.text, candidate.titleStart)]));
  for (let at = node.start; at < node.end; at = lineEnd(doc.text, at)) {
    if (!titleLines.has(at) && /[^ \t\r>]/.test(getLine(doc.text, at))) return withoutBlankEnd(subtreeMarkdown(doc, node));
  }
  return formatSubtree(node);
}

/** A node as a tree with blocks has it, for a copy that includes them whether the tree shows them or not. */
export function nodeWithBlocks(doc, node) {
  if (doc.hasBlocks) return node;
  // An item in a quote is no node of such a tree; it is read from its own text.
  return parseDocument(doc.text, {blocks: true, obsidian: doc.obsidian}).nodes.find(candidate => candidate.id === node.id)
    ?? parseDocument(copySubtreeText(doc, node), {blocks: true, obsidian: doc.obsidian}).roots[0] ?? node;
}

/** A subtree's whole Markdown, to paste elsewhere. `apart` as in `readsAs`. */
function subtreeMarkdown(doc, node, apart = false) {
  if (node.type !== 'heading') return moveSlice(doc, node, 0, '');

  // A pasted heading becomes a list item. Keep its original body and
  // convert the descendant headings at their corresponding list depth.
  const lines = [];
  const text = doc.text;
  const headings = doc.headings.filter(heading => heading.start >= node.start && heading.start < node.end);
  for (let index = 0; index < headings.length; index++) {
    const heading = headings[index];
    const indent = '  '.repeat(heading.depth - node.depth);
    // These headings are in no quote (one in a quote is a block of its section), so neither is a section's text.
    const bodyStart = headingContentEnd(text, heading);
    const bodyEnd = headings[index + 1]?.start ?? node.end;
    const title = heading.canRename ? sourceTitle(heading)
      : text.slice(offsetOf(heading.ast), endOffsetOf(heading.ast))
        .split(/\r?\n/).slice(0, -1).join('\n' + indent + '  ');
    lines.push(indent + '- ' + (title || sourceTitle(heading)));
    const body = placeSource(text, trees.get(doc), {start: bodyStart, end: bodyEnd}, {}, {quote: '', indent: indent.length + 2})
      .replace(/\r?\n$/, '').split(/\r?\n/);
    if (body.some(line => line.trim())) {
      if (body[0].trim() && (apart || !heading.body)) lines.push('');
      lines.push(...body);
    }
  }
  return lines.join('\n');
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
function linkDefinitions(text, blocks, footnotes = null) {
  const sorted = blocks.sort((a, b) => offsetOf(a) - offsetOf(b));
  const urls = new Map();
  for (const block of sorted) if (!urls.has(block.identifier)) urls.set(block.identifier, block.url);
  const source = sorted.map(block => text.slice(offsetOf(block), endOffsetOf(block)));
  if (!footnotes?.length) return {source: source.join('\n'), urls};
  // Footnotes have numbers in the order the text first refers to them, those written in the text included.
  const numbers = new Map(), names = new Map();
  let count = 0;
  for (const block of footnotes.sort((a, b) => offsetOf(a) - offsetOf(b))) {
    if (block.type === 'inlineFootnote') count++;
    else if (block.type === 'footnoteReference') numbers.has(block.identifier) || numbers.set(block.identifier, ++count);
    else if (!names.has(block.identifier)) names.set(block.identifier, /^\[\^(?:\\.|[^\]\\])+\]:/.exec(text.slice(offsetOf(block), endOffsetOf(block)))?.[0]);
  }
  source.push(...[...names.values()].filter(Boolean).map(name => `${name} x`));
  return {source: source.join('\n'), urls, footnotes: numbers, key: `${source.join('\n')}\n${JSON.stringify([...numbers])}`};
}

/**
 * The inline Markdown of a label. `definitions` (the document's link reference definitions) make its references
 * (`[text][id]`, `[id]`) links, as they are in the document and in the editor.
 */
export function parseInline(raw, definitions = null, obsidian = false) {
  const parse = text => {
    const blocks = parserOf({obsidian}).parse(definitions?.source ? `${text}\n\n${definitions.source}` : text).children;
    // Lines of a paragraph that only their indent kept from being a list or an underline are shown as they are written.
    const other = raw.includes('\n') && (blocks[0]?.type === 'heading' || blocks.some((block, index) => index && block.type !== 'definition' && block.type !== 'footnoteDefinition'));
    return other ? undefined : blocks[0];
  };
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

/** The blocks of a fragment, such as a block's `raw`, with the document's link definitions as in `parseInline`. */
export function parseBlocks(raw, definitions = null, obsidian = false) {
  return parserOf({obsidian}).parse(definitions?.source ? `${raw}\n\n${definitions.source}` : raw).children
    .filter(block => offsetOf(block) < raw.length || !raw);
}

function shiftPositions(node, by) {
  if (node.position) node.position = {start: {...node.position.start, offset: node.position.start.offset + by},
    end: {...node.position.end, offset: node.position.end.offset + by}};
  for (const child of node.children ?? []) shiftPositions(child, by);
}

