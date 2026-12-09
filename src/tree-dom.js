import {parseInline} from './engine.js';
import {treeWirePath} from './tree-layout.js';
import {markdownLink, obsidianTagSource, wikiLink, wikiLinkAt, wikiLinkName} from './links.js';

const marks = {strong: 'strong', emphasis: 'em', delete: 'del', inlineCode: 'code'};
const svgNamespace = 'http://www.w3.org/2000/svg';

/**
 * Opens an external link (docs/SPEC.md#markdownとツリー) in a new window without an opener or referrer, the way a
 * click on its anchor would. A detached anchor is used rather than `window.open`, which WebKit has reported to leave a
 * Home Screen app blank on return (bug 199029); with it, the owner's iPhone check of Issue #147 returned to the app
 * without the leftover screen. That is one device, not a guarantee for every iOS version or way of leaving the app.
 * The anchor is not in the page, so no handler of the tree or the editor sees its click.
 */
export function openExternalLink(href, document = globalThis.document) {
  const anchor = document.createElement('a');
  anchor.href = href;
  anchor.target = '_blank';
  anchor.rel = 'noopener noreferrer';
  anchor.click();
}

/**
 * A link of a label (docs/SPEC.md#markdownとツリー). External links keep their address; internal ones have no `href`,
 * so the browser never leaves the app, and open on Enter like a link. `syntax` and `target` let the app read the link
 * again (links.js).
 */
function linkElement(document, link, syntax, target) {
  const element = document.createElement('a');
  element.className = link.kind === 'external' ? 'tp-link' : 'tp-link internal-link';
  element.dataset.linkKind = link.kind;
  element.dataset.linkSyntax = syntax;
  element.dataset.linkTarget = target;
  element.draggable = false;
  if (link.kind === 'external') {
    element.setAttribute('href', link.href);
    element.target = '_blank';
    element.rel = 'noopener noreferrer';
  } else {
    element.tabIndex = 0;
    element.setAttribute('role', 'link');
    element.addEventListener('keydown', event => {
      if (event.key !== 'Enter' || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      element.click();
    });
  }
  return element;
}

// Wikilinks and embeds where the editor's parser finds them (editor-links.js): at a `[[` written as is in the text
// (not escaped, not a character reference, not in code, HTML or a link), up to its `]]` whatever Markdown is between
// (`[[Note|*alias*]]` is one wikilink), the first from the left. `parts` is the label as Markdown parsing gives it.
function wikiTokens(raw, parts) {
  const text = [];
  const visit = list => {
    for (const part of list ?? []) {
      if (part.type === 'text' && part.position) text.push([part.position.start.offset, part.position.end.offset]);
      else if (part.type !== 'link' && part.type !== 'linkReference' && part.children) visit(part.children);
    }
  };
  visit(parts);
  const escaped = at => {
    let slashes = 0;
    while (at - slashes > 0 && raw[at - slashes - 1] === '\\') slashes++;
    return slashes % 2 === 1;
  };
  const tokens = [];
  let after = 0;
  for (const [from, to] of text.sort((a, b) => a[0] - b[0])) {
    for (let at = Math.max(from, after); at < to; at++) {
      if (raw[at] !== '[' || raw[at + 1] !== '[' || escaped(at)) continue;
      wikiLinkAt.lastIndex = at;
      const match = wikiLinkAt.exec(raw);
      if (!match) continue;
      const embed = at > from && raw[at - 1] === '!' && !escaped(at - 1);
      tokens.push({from: embed ? at - 1 : at, to: at + match[0].length, embed, target: match[1], alias: match[2]});
      after = at + match[0].length;
      at = after - 1;
    }
  }
  return tokens;
}

// A wikilink is parsed as one character of Unicode's Private Use Area (plane 15), which Markdown leaves as text.
const tokenBase = 0xF0000;
const tokenOrTag = new RegExp(`[\\u{F0000}-\\u{FFFFD}]|${obsidianTagSource}`, 'gu');

// The wikilinks and embeds of a text (both versions), and its tags (the Obsidian plugin only).
function appendObsidianText(document, parent, text, tags, tokens) {
  let index = 0;
  for (const match of text.matchAll(tokenOrTag)) {
    const [whole, space, tag] = match;
    const token = tag === undefined ? tokens[whole.codePointAt(0) - tokenBase] : null;
    if (tag === undefined ? !token : !tags) continue;
    const start = match.index + (space?.length ?? 0);
    parent.appendChild(document.createTextNode(text.slice(index, start)));
    index = match.index + whole.length;
    if (tag) {
      const link = document.createElement('a');
      link.className = 'tag';
      link.dataset.tag = `#${tag}`;
      link.setAttribute('href', `#${tag}`);
      link.draggable = false;
      link.textContent = `#${tag}`;
      parent.appendChild(link);
      continue;
    }
    const name = wikiLinkName(token.target, token.alias);
    const link = token.embed ? null : wikiLink(token.target);
    if (!link) {
      // Like images, embeds show their name instead of the embedded content.
      parent.appendChild(document.createTextNode(name));
      continue;
    }
    const element = linkElement(document, link, 'wiki', token.target.trim());
    element.textContent = name;
    parent.appendChild(element);
  }
  parent.appendChild(document.createTextNode(text.slice(index)));
}

/**
 * @param {Document} document @param {string} raw @param {() => Node} missingImage @param {boolean} showLiteral
 * @param {{obsidianSyntax?: boolean, definitions?: import('./engine.js').LinkDefinitions|null}} [options]
 * `obsidianSyntax` renders tags too, for the Obsidian plugin. `definitions`, the document's link reference
 * definitions, make references (`[text][id]`) links.
 */
export function renderTreeLabel(document, raw, missingImage, showLiteral = false, {obsidianSyntax = false, definitions = null} = {}) {
  const fragment = document.createDocumentFragment();

  // `inLink`: inside a link, where another link cannot nest; its wikilinks stay text.
  function append(parent, parts, inLink = false) {
    for (const part of parts ?? []) {
      const tag = marks[part.type];
      if (tag) {
        const element = document.createElement(tag);
        if (part.type === 'inlineCode') element.textContent = part.value;
        else append(element, part.children, inLink);
        parent.appendChild(element);
      } else if ((part.type === 'link' || part.type === 'linkReference') && !inLink && markdownLink(destination(part))) {
        const link = linkElement(document, markdownLink(destination(part)), 'markdown', destination(part));
        append(link, part.children, true);
        parent.appendChild(link);
      } else if (part.type === 'image' || part.type === 'imageReference') {
        parent.appendChild(part.alt ? document.createTextNode(part.alt) : missingImage());
      } else if (part.type === 'break') {
        parent.appendChild(document.createTextNode(' '));
      } else if (part.children) {
        append(parent, part.children, inLink);
      } else if (part.type === 'text' && !inLink) {
        appendObsidianText(document, parent, part.value, obsidianSyntax, tokens);
      } else if (part.type === 'text' || (showLiteral && part.value)) {
        parent.appendChild(document.createTextNode(part.value || ''));
      }
    }
  }

  const destination = part => part.type === 'link' ? part.url : definitions?.urls.get(part.identifier);
  // The label is parsed again with each wikilink as one character, so Markdown inside it (`*alias*`) stays its text.
  const tokens = wikiTokens(raw, parseInline(raw, definitions));
  let marked = raw;
  for (let index = tokens.length - 1; index >= 0; index--) {
    marked = marked.slice(0, tokens[index].from) + String.fromCodePoint(tokenBase + index) + marked.slice(tokens[index].to);
  }
  append(fragment, tokens.length ? parseInline(marked, definitions) : parseInline(raw, definitions));
  return fragment;
}

/**
 * @param {HTMLElement} stage
 * @param {SVGSVGElement} wires
 * @param {import('./tree-layout.js').TreeViewNode[]} nodes
 * @param {{width: number, height: number}} bounds
 * @param {string} color
 */
export function positionTreeElements(stage, wires, nodes, {width, height}, color) {
  stage.style.width = `${width}px`;
  stage.style.height = `${height}px`;
  wires.setAttribute('width', String(width));
  wires.setAttribute('height', String(height));
  wires.setAttribute('viewBox', `0 0 ${width} ${height}`);

  let wireIndex = 0;
  for (const node of nodes) {
    node.element.style.left = `${node.x}px`;
    node.element.style.top = `${node.y}px`;
    if (!node.parent) continue;
    let path = wires.children[wireIndex++];
    if (!path) {
      path = wires.ownerDocument.createElementNS(svgNamespace, 'path');
      path.setAttribute('stroke', color);
      path.setAttribute('stroke-width', '1.5');
      path.setAttribute('fill', 'none');
      wires.appendChild(path);
    }
    path.setAttribute('d', treeWirePath(node.parent, node));
  }
  while (wires.children.length > wireIndex) wires.lastElementChild?.remove();
}
