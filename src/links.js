// What counts as a link, and where an internal one points, for the tree, the Markdown editor, and the Obsidian plugin
// (docs/SPEC.md#markdownとツリー). Only the Web version resolves internal links itself (`linkCandidates`); Obsidian
// gives them to its own link resolution.
import {isFolder, libraryHierarchy, sameLibrarySection} from './library-hierarchy.js';

// External links open as they are written; every other scheme is not a link. The scheme is read from the destination
// the Markdown parser gives (escapes and character references resolved), before any percent-decoding.
const allowedExternal = /^(?:https?:\/\/|mailto:)/i;
const scheme = /^[a-z][a-z\d+.-]*:/i;

// A wikilink `[[target|alias]]`, found where it starts: by the editor's parser (editor-links.js) and, at the same
// places, by the tree (tree-dom.js). Obsidian's tags (`#tag`, shown in the Obsidian plugin only) are found in text.
export const wikiLinkAt = /\[\[([^[\]|]+?)(?:\|([^[\]]*))?\]\]/y;
export const obsidianTagSource = String.raw`(^|\s)#([\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*)`;
// Obsidian's own rule: anything but spaces and this punctuation, and not only digits.
const notInTag = String.raw`\s\u2000-\u206F\u2E00-\u2E7F'!"#$%&()*+,.:;<=>?@^\x60{|}~\[\]\\\u{F0000}-\u{FFFFD}`;
export const obsidianAnyTagSource = String.raw`(^|\s)#(?!\d+(?:[${notInTag}]|$))([^${notInTag}]+)`;

/** The destination of a GFM autolink literal as Markdown parsing gives it (`www.…` → `http://www.…`, mail → mailto:). */
export function literalDestination(text) {
  if (/^www\./i.test(text)) return `http://${text}`;
  if (!scheme.test(text) && text.includes('@')) return `mailto:${text}`;
  return text;
}

// One part of a path or a heading, percent-decoded; a part with an invalid escape stays as written (`100%.md`).
function decodePart(part) {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

const headingParts = heading => heading.split('#').map(part => part.trim()).filter(Boolean);

/**
 * The link of a Markdown link destination, or null when it is not a link.
 * - `{kind: 'external', href}`: http(s) and mailto, opened as written.
 * - `{kind: 'heading', heading}`: `#heading` of the same document.
 * - `{kind: 'file', absolute, path, heading}`: another document. `path` holds the decoded parts between `/`, so an
 *   encoded `%2F` or `%23` stays part of a name; `heading` (decoded) is what follows the first `#`, or null.
 * @param {unknown} destination
 */
export function markdownLink(destination) {
  if (typeof destination !== 'string' || !destination) return null;
  if (scheme.test(destination)) return allowedExternal.test(destination) ? {kind: 'external', href: destination} : null;
  // Scheme-relative (//host) would leave the app; it is not a link.
  if (destination.startsWith('//')) return null;
  const hash = destination.indexOf('#');
  const path = hash < 0 ? destination : destination.slice(0, hash);
  const heading = hash < 0 ? null : decodePart(destination.slice(hash + 1)) || null;
  if (!path) return heading ? {kind: 'heading', heading} : null;
  return {kind: 'file', absolute: path.startsWith('/'), path: path.split('/').filter(Boolean).map(decodePart), heading};
}

/**
 * The link of a wikilink's target (between `[[` and `|` or `]]`), written as is: no percent-decoding.
 * `{kind: 'heading', heading, block}` for one in the same note (`[[#heading]]`, `[[#^block]]`), else
 * `{kind: 'wiki', path, heading, block}`. `block` is the id of a block reference (`#^id`), which the Web version opens
 * as the document only; the Obsidian plugin gives Obsidian the target as written (`obsidianLinkTarget`).
 * @param {string} target
 */
export function wikiLink(target) {
  const text = target.trim();
  const hash = text.indexOf('#');
  const note = (hash < 0 ? text : text.slice(0, hash)).trim();
  const rest = hash < 0 ? '' : text.slice(hash + 1);
  const block = rest.startsWith('^') && rest.length > 1 ? rest.slice(1) : null;
  const heading = rest && !rest.startsWith('^') ? rest : null;
  if (!note) return heading || block ? {kind: 'heading', heading, block} : null;
  return {kind: 'wiki', path: note.split('/').map(part => part.trim()).filter(Boolean), heading, block};
}

/** What a wikilink shows: its alias, else `Note > Heading` (Obsidian's form), `Heading` for one in the same note. `caret`
 *  keeps the `^` of a block reference, as Obsidian does. */
export function wikiLinkName(target, alias, caret = false) {
  if (alias?.trim()) return alias.trim();
  return headingParts(caret ? target.trim() : target.trim().replace(/#\^/g, '#')).join(' > ');
}

/**
 * The name of an image Obsidian embeds (`![[image.png|300]]`): its alias without the size, which is a width or
 * `width x height` in the last part, else its path.
 */
export function wikiImageName(target, alias, caret = false) {
  return wikiLinkName(target, alias?.replace(/(?:^|\|)\s*\d+(?:x\d+)?\s*$/, ''), caret);
}

/** The file name of a Markdown image's destination, for an image without alternative text; null for an address. */
export function imageFileName(url) {
  if (scheme.test(url) || url.startsWith('//')) return null;
  return decodePart(url.split(/[?#]/)[0].split('/').pop()).trim() || null;
}

/**
 * The text the Obsidian plugin gives `workspace.openLinkText` for a Markdown link (decoded): Obsidian resolves it as it
 * does a link clicked in its editor.
 */
export function obsidianLinkText(link) {
  const heading = link.heading ? `#${link.heading}` : '';
  if (link.kind === 'heading') return heading;
  return `${link.absolute ? '/' : ''}${link.path.join('/')}${heading}`;
}

const same = (left, right) => left.normalize('NFC').toLowerCase() === right.normalize('NFC').toLowerCase();
const withoutMarkdownExtension = name => name.replace(/\.md$/i, '');

/**
 * The documents a `file` or `wiki` link of `source` may mean, among `records` (those this window shows).
 * Only documents of the same storage (this device, or the same cloud account) that are not in the trash count.
 * - A Markdown link names one path, from the top (`/…`) or from the folder of `source` (`.` and `..` allowed; one
 *   that goes above the top means nothing). Only the documents at exactly that path count: no search by name.
 * - A wikilink counts every document whose path ends with its parts (`[[Note]]`: every `Note`).
 * Names compare in NFC, ignoring case. The caller opens a document only when there is exactly one.
 */
export function linkCandidates(link, source, records) {
  const hierarchy = libraryHierarchy(records);
  const documents = [...hierarchy.entries.values()].filter(record =>
    !isFolder(record) && hierarchy.live.has(record.id) && sameLibrarySection(record, source));
  const folderPath = id => hierarchy.ancestors(id).reverse().map(folder => folder.name);
  const pathOf = record => [...folderPath(record.id), record.name];
  let wanted;
  if (link.kind === 'file') {
    wanted = link.absolute ? [] : folderPath(source.id);
    for (const part of link.path) {
      if (part === '.') continue;
      if (part !== '..') wanted.push(part);
      else if (!wanted.length) return [];
      else wanted.pop();
    }
    if (!wanted.length) return [];
    wanted[wanted.length - 1] = withoutMarkdownExtension(wanted.at(-1));
    return documents.filter(record => {
      const path = pathOf(record);
      return path.length === wanted.length && path.every((name, index) => same(name, wanted[index]));
    });
  }
  if (link.kind !== 'wiki' || !link.path.length) return [];
  wanted = [...link.path];
  wanted[wanted.length - 1] = withoutMarkdownExtension(wanted.at(-1));
  return documents.filter(record => {
    const path = pathOf(record);
    const offset = path.length - wanted.length;
    return offset >= 0 && wanted.every((name, index) => same(path[offset + index], name));
  });
}

/** The name to search the document list for when a link does not name exactly one document. */
export function linkSearchName(link) {
  return link.path?.length ? withoutMarkdownExtension(link.path.at(-1)) : '';
}

/**
 * The first heading of a parsed document (engine.js) that a link's heading names: `A#B` is a heading B under a
 * heading A. Headings compare by their text, in NFC, ignoring case and runs of spaces. Null if none.
 */
export function findHeading(parsed, heading, text = node => node.raw) {
  if (!heading) return null;
  const parts = headingParts(heading).map(normalizeHeading);
  if (!parts.length) return null;
  const matches = (node, part) => normalizeHeading(text(node)) === part;
  return parsed.headings.find(node => {
    if (!matches(node, parts.at(-1))) return false;
    let index = parts.length - 2;
    for (let parent = node.parent; parent && index >= 0; parent = parent.parent) {
      if (parent.type === 'heading' && matches(parent, parts[index])) index--;
    }
    return index < 0;
  }) ?? null;
}

const normalizeHeading = text => text.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * What the Obsidian plugin gives `workspace.openLinkText` for an internal link element: a wikilink's target exactly as
 * written (headings, block references and all), or a Markdown link decoded. Null for external links and non-links.
 * @param {HTMLElement | SVGElement} element
 * @returns {string | null}
 */
export function obsidianLinkTarget(element) {
  const link = linkOfElement(element);
  if (!link || link.kind === 'external') return null;
  return element.dataset.linkSyntax === 'wiki' ? element.dataset.linkTarget : obsidianLinkText(link);
}

/**
 * The link of a link element of the tree (tree-dom.js), read again from what it was written as; null otherwise.
 * @param {HTMLElement | SVGElement} element
 */
export function linkOfElement(element) {
  const {linkSyntax, linkTarget} = element.dataset;
  if (typeof linkTarget !== 'string') return null;
  return linkSyntax === 'wiki' ? wikiLink(linkTarget) : markdownLink(linkTarget);
}
