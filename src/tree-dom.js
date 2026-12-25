import {displayedTreeImages,treeImageTargets} from './tree-raster-export.js';
import {IMAGE_CAPACITY,imageRetryDelay,photoRetryAfter} from './local-image-budget.js';
import {parseBlocks, parseInline} from './engine.js';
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
    // In a table the `|` of a wikilink is written `\\|`; the backslash is not part of its target.
    const target = token.alias === undefined ? token.target : token.target.replace(/\\$/, '');
    const name = wikiLinkName(target, token.alias);
    const link = token.embed ? null : wikiLink(target);
    if (!link) {
      // Like images, embeds show their name instead of the embedded content.
      parent.appendChild(document.createTextNode(name));
      continue;
    }
    const element = linkElement(document, link, 'wiki', target.trim());
    element.textContent = name;
    parent.appendChild(element);
  }
  parent.appendChild(document.createTextNode(text.slice(index)));
}

/** @typedef {{ready: boolean, load: () => Promise<unknown>, render: (tex: string, display: boolean) => Element | null}} MathRenderer
 * Draws formulas, once it has loaded; null for TeX it cannot read. */
/** @typedef {{ready: boolean, load: () => Promise<unknown>, render: (source: string, font: string) => Element | null}} DiagramRenderer
 * Draws Mermaid diagrams with text in a font family, once it has loaded; null for a source it cannot read. */
/** @typedef {{obsidianSyntax?: boolean, definitions?: import('./engine.js').LinkDefinitions|null, lines?: boolean, math?: MathRenderer|null, diagrams?: DiagramRenderer|null, font?: string, codeCopyButton?: (text: string) => HTMLButtonElement}} LabelOptions
 * `obsidianSyntax` renders tags too, for the Obsidian plugin. `definitions`, the document's link reference
 * definitions, make references (`[text][id]`) links. `lines` is for the text of blocks: its line breaks stay (shown with
 * `white-space: pre-line`), footnote references are shown as they are written, and comments are left out. `math` draws
 * formulas; without it they are text as it is written. `diagrams` draws Mermaid code in the font family `font`; without it, it is code. */

/** The Markdown of a formula. */
const mathSource = ({type, value, display}) => type === 'math' ? `$$\n${value}\n$$` : display ? `$$${value}$$` : `$${value}$`;

/**
 * A formula, or its source as code while the renderer loads (`data-math="pending"`) and when it cannot be drawn.
 * @param {Document} document @param {any} part @param {MathRenderer} math
 */
function mathElement(document, part, math) {
  const block = part.type === 'math';
  const drawn = math.ready ? math.render(part.value, block || part.display) : null;
  if (drawn) {
    const element = document.createElement('span');
    element.className = 'tp-math';
    element.dataset.math = block || part.display ? 'display' : 'inline';
    element.setAttribute('role', 'img');
    element.setAttribute('aria-label', part.value);
    drawn.setAttribute('aria-hidden', 'true');
    element.append(drawn);
    return element;
  }
  let element;
  if (block) element = codeElement(document, mathSource(part));
  else {
    element = document.createElement('code');
    element.textContent = mathSource(part);
  }
  element.dataset.math = math.ready ? 'source' : 'pending';
  return element;
}

/** The text of a code block in a box. */
function codeElement(document, value) {
  const element = document.createElement('pre');
  element.className = 'tp-code';
  element.appendChild(document.createElement('code')).textContent = value;
  return element;
}

/**
 * A Mermaid diagram, or its source as code while the renderer loads (`data-diagram="pending"`) and when it cannot be drawn.
 * @param {Document} document @param {string} source @param {DiagramRenderer} diagrams @param {string} font
 */
function diagramElement(document, source, diagrams, font) {
  const drawn = diagrams.ready ? diagrams.render(source, font) : null;
  const element = drawn ? document.createElement('div') : codeElement(document, source);
  if (drawn) {
    element.className = 'tp-diagram';
    element.append(drawn);
  }
  element.dataset.diagram = drawn ? 'drawn' : diagrams.ready ? 'source' : 'pending';
  return element;
}

/**
 * Inline Markdown as DOM nodes. `parse` reads the source; the returned `append` adds inline parts of `parts`.
 * @param {(raw: string) => any[]} parse @param {LabelOptions} options
 */
function inlineRenderer(document, raw, parse, missingImage, showLiteral, {obsidianSyntax = false, definitions = null, lines = false, math = null, resolveLocalImage = null, claimImage = null, canResolveLocalImage = null, observeLocalImage = null, localImageScope = ()=>null}) {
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
        const target = part.type === 'image' ? part.url : definitions?.urls.get(part.identifier);
        // Input only identifies the image. The host must return a previously authorized,
        // host-owned blob URL. Never assign a Markdown URL directly to an image element.
        if(target&&resolveLocalImage&&observeLocalImage&&canResolveLocalImage?.(target)){
          const box=document.createElement('span');
          // Keep the same text geometry in both the fallback and hydrated states. The shared
          // export walker measures this label even when the visible photo covers it.
          const fallback=document.createElement('span');
          fallback.appendChild(part.alt ? document.createTextNode(part.alt) : missingImage());
          box.className='tree-markdown-image-slot';
          treeImageTargets.set(box,target);
          Object.assign(box.style,{display:'inline-flex',position:'relative',verticalAlign:'middle',overflow:'hidden',
            alignItems:'center',justifyContent:'center',width:parts.length===1?'160px':'112px',height:parts.length===1?'100px':'68px'});
          box.appendChild(fallback);parent.appendChild(box);
          let request;
          observeLocalImage(box,async current=>{
            request?.release();
            const scope=localImageScope();
            request=resolveLocalImage(target);
            const blob=await request.loaded;
            if(!current())return;
            if(!(blob instanceof Blob)){
              request?.release();request=null;
              const retry=imageRetryDelay(blob);
              return retry?photoRetryAfter(retry):(blob===IMAGE_CAPACITY?false:true);
            }
            const lease=await claimImage?.(blob,box);
            if(!lease){request?.release();request=null;return false;}
            if(!current()){lease.cancel();return;}
            const image=document.createElement('img');
            image.className='tree-markdown-image';image.alt=part.alt||'';
            Object.assign(image.style,{position:'absolute',inset:'0',width:'100%',height:'100%',objectFit:'contain'});
            image.src=lease.url;
            fallback.style.visibility='hidden';
            box.appendChild(image);
            displayedTreeImages.set(box,{image,blob,scope});
            lease.commit(image);
            return true;
          },()=>{displayedTreeImages.delete(box);box.querySelector('img.tree-markdown-image')?.remove();fallback.style.visibility='';request?.release();request=null});
        }else{
          parent.appendChild(part.alt ? document.createTextNode(part.alt) : missingImage());
        }
      } else if (part.type === 'inlineMath') {
        parent.appendChild(math ? mathElement(document, part, math) : document.createTextNode(mathSource(part)));
      } else if (part.type === 'break') {
        parent.appendChild(document.createTextNode(lines ? '\n' : ' '));
      } else if (lines && part.type === 'footnoteReference') {
        parent.appendChild(document.createTextNode(`[^${part.label ?? part.identifier}]`));
      } else if (lines && part.type === 'html' && part.value.startsWith('<!--')) {
        continue;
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
  // The source is parsed again with each wikilink as one character, so Markdown inside it (`*alias*`) stays its text.
  const parsed = parse(raw);
  const tokens = wikiTokens(raw, parsed);
  let marked = raw;
  for (let index = tokens.length - 1; index >= 0; index--) {
    marked = marked.slice(0, tokens[index].from) + String.fromCodePoint(tokenBase + index) + marked.slice(tokens[index].to);
  }
  return {parts: tokens.length ? parse(marked) : parsed, append};
}

/**
 * @param {Document} document @param {string} raw @param {() => Node} missingImage @param {boolean} showLiteral
 * @param {LabelOptions} [options]
 */
export function renderTreeLabel(document, raw, missingImage, showLiteral = false, options = {}) {
  const fragment = document.createDocumentFragment();
  const {parts, append} = inlineRenderer(document, raw, source => parseInline(source, options.definitions), missingImage, showLiteral, options);
  append(fragment, parts);
  return fragment;
}

/**
 * A block other than a paragraph (a quote, table, code, footnote, or a heading in a list item) as a Markdown preview
 * of its own Markdown (docs/SPEC.md#本文のブロック). What a preview draws without text is drawn so that an export can
 * measure it (tree-export-layout.js): list markers are text, and boxes are backgrounds and borders.
 * @param {Document} document @param {string} raw @param {() => Node} missingImage @param {LabelOptions} [options]
 */
export function renderTreeBlock(document, raw, missingImage, options = {}) {
  const fragment = document.createDocumentFragment();
  const {parts, append} = inlineRenderer(document, raw, source => parseBlocks(source, options.definitions), missingImage, true, {...options, lines: true});
  const create = (parent, tag, className) => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    parent.appendChild(element);
    return element;
  };

  function appendBlocks(parent, blocks) {
    for (const block of blocks) {
      if (block.type === 'paragraph') append(create(parent, 'div', 'tp-paragraph'), block.children);
      else if (block.type === 'heading') append(create(parent, 'div', 'tp-heading'), block.children);
      else if (block.type === 'code') {
        const mermaid = block.lang?.toLowerCase() === 'mermaid';
        const box = mermaid && options.diagrams ?
          diagramElement(document, block.value, options.diagrams, options.font ?? 'sans-serif') : codeElement(document, block.value);
        const start = block.position?.start?.offset;
        if (!mermaid && options.codeCopyButton && Number.isInteger(start) && /^(?:`{3}|~{3})/.test(raw.slice(start,start+3))) {
          box.classList.add('tp-code-copyable');
          const space = document.createElement('span');
          space.className = 'tp-code-copy-space';
          space.append(options.codeCopyButton(block.value));
          box.prepend(space);
          if (block.lang) {
            box.classList.add('tp-code-labeled');
            const language = document.createElement('span');
            language.className = 'tp-code-language';
            language.textContent = block.lang;
            space.after(language);
          }
        }
        parent.appendChild(box);
      }
      else if (block.type === 'math') parent.appendChild(options.math ? mathElement(document, block, options.math) : document.createTextNode(mathSource(block)));
      else if (block.type === 'blockquote') appendBlocks(create(parent, 'blockquote', 'tp-quote'), block.children);
      else if (block.type === 'thematicBreak') create(parent, 'div', 'tp-rule');
      else if (block.type === 'list') appendList(parent, block);
      else if (block.type === 'table') appendTable(parent, block);
      else if (block.type === 'footnoteDefinition') {
        const item = create(parent, 'div', 'tp-item');
        create(item, 'span', 'tp-marker').textContent = `[^${block.label ?? block.identifier}]`;
        appendBlocks(create(item, 'div'), block.children);
      }
    }
  }

  function appendList(parent, list) {
    const element = create(parent, 'div', 'tp-list');
    element.setAttribute('role', 'list');
    list.children.forEach((item, index) => {
      const row = create(element, 'div', 'tp-item');
      row.setAttribute('role', 'listitem');
      const marker = create(row, 'span', 'tp-marker');
      if (typeof item.checked === 'boolean') {
        const checkbox = /** @type {HTMLInputElement} */ (create(marker, 'input', 'node-task'));
        checkbox.type = 'checkbox';
        checkbox.checked = item.checked;
        checkbox.disabled = true;
        checkbox.tabIndex = -1;
      } else marker.textContent = list.ordered ? `${(list.start ?? 1) + index}.` : '•';
      appendBlocks(create(row, 'div'), item.children);
    });
  }

  function appendTable(parent, table) {
    const body = create(create(parent, 'table', 'tp-table'), 'tbody');
    const widths = [];
    table.children.forEach((row, index) => {
      const line = create(body, 'tr');
      // A row can have fewer cells than the header.
      for (let column = 0; column < Math.max(row.children.length, table.align?.length ?? 0); column++) {
        const cell = create(line, index ? 'td' : 'th');
        cell.style.textAlign = table.align?.[column] ?? 'left';
        append(cell, row.children[column]?.children);
        // In characters of half width. A column gets narrower than its text only down to a readable width (tree.css).
        widths[column] = Math.max(widths[column] ?? 1, [...cell.textContent].reduce((sum, char) => sum + (char > '\u2e7f' ? 2 : 1), 0));
      }
    });
    // The header's cells hold for their whole columns.
    Array.from(body.firstElementChild?.children ?? [], (cell, column) => /** @type {HTMLElement} */ (cell).style.setProperty('--cell-text', `${widths[column]}ch`));
  }

  appendBlocks(fragment, parts);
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
