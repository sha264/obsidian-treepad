import {parseInline} from './engine.js';
import {treeWirePath} from './tree-layout.js';

const marks = {strong: 'strong', emphasis: 'em', delete: 'del', inlineCode: 'code'};
const svgNamespace = 'http://www.w3.org/2000/svg';
// Obsidian wikilinks, embeds, and tags. Markdown parsing leaves them as plain text.
const obsidianToken = /(!?)\[\[([^[\]|]+?)(?:\|([^[\]]*))?\]\]|(^|\s)#([\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*)/gu;

function appendObsidianText(document, parent, text) {
  let index = 0;
  for (const match of text.matchAll(obsidianToken)) {
    const [whole, embed, target, alias, space, tag] = match;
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
    const name = alias?.trim() || target.trim().replace(/#\^?/, ' > ');
    if (embed) {
      // Like images, embeds show their name instead of the embedded content.
      parent.appendChild(document.createTextNode(name));
      continue;
    }
    const link = document.createElement('a');
    link.className = 'internal-link';
    link.dataset.wikiLink = target.trim();
    link.setAttribute('href', target.trim());
    link.draggable = false;
    link.textContent = name;
    parent.appendChild(link);
  }
  parent.appendChild(document.createTextNode(text.slice(index)));
}

/**
 * @param {Document} document @param {string} raw @param {() => Node} missingImage @param {boolean} showLiteral
 * @param {{obsidianSyntax?: boolean}} [options] `obsidianSyntax` renders wikilinks and tags for the Obsidian plugin.
 */
export function renderTreeLabel(document, raw, missingImage, showLiteral = false, {obsidianSyntax = false} = {}) {
  const fragment = document.createDocumentFragment();

  function append(parent, parts) {
    for (const part of parts ?? []) {
      const tag = marks[part.type];
      if (tag) {
        const element = document.createElement(tag);
        if (part.type === 'inlineCode') element.textContent = part.value;
        else append(element, part.children);
        parent.appendChild(element);
      } else if (part.type === 'link' && /^(https?:\/\/|mailto:)/i.test(part.url)) {
        const link = document.createElement('a');
        link.setAttribute('href', part.url);
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.draggable = false;
        append(link, part.children);
        parent.appendChild(link);
      } else if (part.type === 'image') {
        parent.appendChild(part.alt ? document.createTextNode(part.alt) : missingImage());
      } else if (part.type === 'break') {
        parent.appendChild(document.createTextNode(' '));
      } else if (part.children) {
        append(parent, part.children);
      } else if (part.type === 'text' && obsidianSyntax) {
        appendObsidianText(document, parent, part.value);
      } else if (part.type === 'text' || (showLiteral && part.value)) {
        parent.appendChild(document.createTextNode(part.value || ''));
      }
    }
  }

  append(fragment, parseInline(raw));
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
