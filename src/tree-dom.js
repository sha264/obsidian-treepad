import {displayedTreeImages,treeImageTargets} from './tree-raster-export.js';
import {IMAGE_CAPACITY,imageRetryDelay,photoRetryAfter} from './local-image-budget.js';
import {parseBlocks, parseInline} from './engine.js';
import {treeWirePath} from './tree-layout.js';
import {imageFileName, markdownLink, obsidianAnyTagSource, obsidianTagSource, wikiImageName, wikiLink, wikiLinkAt, wikiLinkName} from './links.js';

const marks = {strong: 'strong', emphasis: 'em', delete: 'del', inlineCode: 'code', highlight: 'mark'};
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
const [tokenOrTag, tokenOrAnyTag] = [obsidianTagSource, obsidianAnyTagSource].map(tag => new RegExp(`[\\u{F0000}-\\u{FFFFD}]|${tag}`, 'gu'));

// The wikilinks and embeds of a text (every version), and its tags where `tags` is on; `own`: by Obsidian's exact rules.
// `embedImage` draws the image of an embed (its target as written, and the text around it) and returns whether it did;
// without it, images are names like other embeds.
function appendObsidianText(document, parent, text, tags, tokens, embedImage, own) {
  let index = 0;
  for (const match of text.matchAll(own ? tokenOrAnyTag : tokenOrTag)) {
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
    const name = wikiLinkName(target, token.alias, own);
    const link = token.embed ? null : wikiLink(target);
    if (token.embed && embedImage?.(target, token.alias, text.slice(0, start), text.slice(index))) continue;
    if (!link) {
      // Embeds show their name instead of the embedded content.
      parent.appendChild(document.createTextNode(embedImage && token.embed ? wikiImageName(target, token.alias, own) : name));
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
/** @typedef {{obsidianSyntax?: boolean, embedImages?: boolean, obsidianMarkdown?: boolean, calloutIcon?: ((type: string) => Element | null) | null, foldCallout?: ((callout: HTMLElement, folded: boolean) => void) | null, definitions?: import('./engine.js').LinkDefinitions|null, lines?: boolean, math?: MathRenderer|null, diagrams?: DiagramRenderer|null, font?: string, codeCopyButton?: (text: string) => HTMLButtonElement}} LabelOptions
 * `obsidianSyntax` renders tags too. `obsidianMarkdown`, for the Obsidian plugin, reads all of Obsidian's own syntax
 * (obsidian-syntax.js), `calloutIcon` gives the icon of a type of callout, and `foldCallout` gives one that
 * can be folded (`[!note]-` starts folded, `[!note]+` open) its button; without it, all are open. `embedImages` shows the images of
 * Obsidian's embeds (`![[image.png]]`) like Markdown images. `definitions`, the document's link reference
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
 * A label or block that Obsidian's syntax leaves nothing to see of (a comment or a block id alone) gets a faint sign in
 * its place, so its node can be found and edited.
 * @param {DocumentFragment | HTMLElement} shown @param {string} raw
 */
export function markHidden(shown, raw) {
  if (shown.textContent.trim() || shown.querySelector('svg,img,input,.tree-markdown-image-slot,.tp-rule')) return;
  const sign = raw.includes('%%') ? '%%…%%' : /(?:^|\s)(\^[a-z\d-]+)\s*$/i.exec(raw)?.[1];
  if (!sign) return;
  const element = (shown.ownerDocument ?? globalThis.document).createElement('span');
  element.className = 'tp-hidden-source';
  element.textContent = sign;
  shown.replaceChildren(element);
}

/**
 * Inline Markdown as DOM nodes. `parse` reads the source; the returned `append` adds inline parts of `parts`.
 * @param {(raw: string) => any[]} parse @param {LabelOptions} options
 */
function inlineRenderer(document, raw, parse, missingImage, showLiteral, {obsidianSyntax = false, embedImages = false, obsidianMarkdown = false, definitions = null, lines = false, math = null, resolveLocalImage = null, claimImage = null, canResolveLocalImage = null, observeLocalImage = null, localImageScope = ()=>null}) {
  /**
   * Adds the place of an image, which the host fills once it is near the viewport. Returns false when the host does not
   * show this image. `alone`: the image is all of its text.
   */
  function appendImage(parent, target, alt, alone, makeFallback) {
    // Input only identifies the image. The host must return a previously authorized,
    // host-owned blob URL. Never assign a Markdown URL directly to an image element.
    if (!resolveLocalImage || !observeLocalImage || !canResolveLocalImage?.(target)) return false;
    const box=document.createElement('span');
    // Keep the same text geometry in both the fallback and hydrated states. The shared
    // export walker measures this label even when the visible photo covers it.
    const fallback=document.createElement('span');
    fallback.appendChild(makeFallback());
    box.className='tree-markdown-image-slot';
    treeImageTargets.set(box,target);
    Object.assign(box.style,{display:'inline-flex',position:'relative',verticalAlign:'middle',overflow:'hidden',
      alignItems:'center',justifyContent:'center',width:alone?'160px':'112px',height:alone?'100px':'68px'});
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
      image.className='tree-markdown-image';image.alt=alt;
      Object.assign(image.style,{position:'absolute',inset:'0',width:'100%',height:'100%',objectFit:'contain'});
      image.src=lease.url;
      fallback.style.visibility='hidden';
      box.appendChild(image);
      displayedTreeImages.set(box,{image,blob,scope});
      lease.commit(image);
      return true;
    },()=>{displayedTreeImages.delete(box);box.querySelector('img.tree-markdown-image')?.remove();fallback.style.visibility='';request?.release();request=null});
    return true;
  }

  /**
   * Whether nothing is beside the part at `at` in the direction `step`, up to the end of the text, or of the line where
   * line breaks are shown. What is hidden stands beside nothing. `outer` goes on beside the element the parts are in
   * (`words **![[a.png]]**`).
   */
  function nothingBeside(parts, at, step, outer) {
    for (let index = at + step; parts[index]; index += step) {
      const {type, value} = parts[index];
      if (type === 'inlineComment' || type === 'blockId') continue;
      if (type === 'break' && lines) return true;
      if (type !== 'text') return false;
      const rows = lines ? value.split('\n') : [value];
      if ((step < 0 ? rows.at(-1) : rows[0]).trim()) return false;
      if (rows.length > 1) return true;
    }
    return outer ? outer(step) : true;
  }
  const standsAlone = (parts, at, outer) => nothingBeside(parts, at, -1, outer) && nothingBeside(parts, at, 1, outer);

  // `inLink`: inside a link, where another link cannot nest; its wikilinks stay text. `outer`: see nothingBeside.
  function append(parent, parts, inLink = false, outer = null) {
    for (const [at, part] of (parts ?? []).entries()) {
      const beside = step => nothingBeside(parts, at, step, outer);
      const tag = marks[part.type];
      if (tag) {
        const element = document.createElement(tag);
        if (part.type === 'inlineCode') element.textContent = part.value;
        else append(element, part.children, inLink, beside);
        if (part.color) element.dataset.highlight = part.color;
        parent.appendChild(element);
      } else if ((part.type === 'link' || part.type === 'linkReference') && !inLink && markdownLink(destination(part))) {
        const link = linkElement(document, markdownLink(destination(part)), 'markdown', destination(part));
        append(link, part.children, true, beside);
        parent.appendChild(link);
      } else if (part.type === 'image' || part.type === 'imageReference') {
        const target = part.type === 'image' ? part.url : definitions?.urls.get(part.identifier);
        const name = part.alt || embedImages && target && imageFileName(target);
        const fallback = () => name ? document.createTextNode(name) : missingImage();
        const alone = embedImages ? standsAlone(parts, at, outer) : parts.length === 1;
        if (!target || !appendImage(parent, target, part.alt || '', alone, fallback)) parent.appendChild(fallback());
      } else if (part.type === 'inlineMath') {
        parent.appendChild(math ? mathElement(document, part, math) : document.createTextNode(mathSource(part)));
      } else if (part.type === 'break') {
        parent.appendChild(document.createTextNode(lines ? '\n' : ' '));
      } else if (part.type === 'inlineComment' || part.type === 'blockId') {
        continue;
      } else if (part.type === 'inlineFootnote') {
        // The tree has no foot of the page: the text of the note stands in its place.
        const note = document.createElement('span');
        note.className = 'tp-footnote';
        note.append('[');
        append(note, part.children, inLink, () => false);
        note.append(']');
        parent.appendChild(note);
      } else if (part.type === 'footnoteReference' && definitions?.footnotes?.has(part.identifier)) {
        const number = document.createElement('sup');
        number.className = 'tp-footnote-number';
        number.textContent = `[${definitions.footnotes.get(part.identifier)}]`;
        parent.appendChild(number);
      } else if (lines && part.type === 'footnoteReference') {
        parent.appendChild(document.createTextNode(`[^${part.label ?? part.identifier}]`));
      } else if (lines && part.type === 'html' && part.value.startsWith('<!--')) {
        continue;
      } else if (part.children) {
        append(parent, part.children, inLink, beside);
      } else if (part.type === 'text' && !inLink) {
        // An embed is given to the host as the Markdown destination of the same file, so both forms are resolved alike.
        const embedImage = embedImages ? (target, alias, before, after) => {
          const name = wikiImageName(target, alias, obsidianMarkdown);
          const around = [...parts.slice(0, at), {type: 'text', value: before}, null, {type: 'text', value: after}, ...parts.slice(at + 1)];
          return appendImage(parent, encodeURIComponent(target.trim()), name, standsAlone(around, at + 1, outer),
            () => document.createTextNode(name));
        } : null;
        appendObsidianText(document, parent, part.value, obsidianSyntax, tokens, embedImage, obsidianMarkdown);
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
  const {parts, append} = inlineRenderer(document, raw, source => parseInline(source, options.definitions, options.obsidianMarkdown), missingImage, showLiteral, options);
  append(fragment, parts);
  if (options.obsidianMarkdown) markHidden(fragment, raw);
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
  const {parts, append} = inlineRenderer(document, raw, source => parseBlocks(source, options.definitions, options.obsidianMarkdown), missingImage, true, {...options, lines: true});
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
      else if (block.callout) appendCallout(parent, block);
      else if (block.type === 'blockquote') appendBlocks(create(parent, 'blockquote', 'tp-quote'), block.children);
      else if (block.type === 'thematicBreak') create(parent, 'div', 'tp-rule');
      else if (block.type === 'list') appendList(parent, block);
      else if (block.type === 'table') appendTable(parent, block);
      else if (block.type === 'footnoteDefinition') {
        const item = create(parent, 'div', 'tp-item');
        const number = options.definitions?.footnotes?.get(block.identifier);
        create(item, 'span', 'tp-marker').textContent = number ? `[${number}]` : `[^${block.label ?? block.identifier}]`;
        appendBlocks(create(item, 'div'), block.children);
      }
    }
  }

  // A callout has the classes and attributes of Obsidian's own, so its theme and snippets color it.
  function appendCallout(parent, {callout, children: [first, ...rest]}) {
    const element = create(parent, 'div', 'callout');
    Object.assign(element.dataset, {callout: callout.type, calloutMetadata: callout.metadata, calloutFold: callout.fold});
    const title = create(element, 'div', 'callout-title'), icon = options.calloutIcon?.(callout.type);
    if (icon) create(title, 'div', 'callout-icon').append(icon);
    // The title is the rest of the first line; the marker stands at the start of the paragraph's first text.
    const line = [], more = [...first.children], head = {...more.shift()};
    head.value = head.value.slice(callout.marker);
    more.unshift(head);
    for (let part = more.shift(); part; part = more.shift()) {
      if (part.type === 'break') break;
      const end = part.type === 'text' ? part.value.indexOf('\n') : -1;
      line.push(end < 0 ? part : {...part, value: part.value.slice(0, end)});
      if (end < 0) continue;
      if (end + 1 < part.value.length) more.unshift({...part, value: part.value.slice(end + 1)});
      break;
    }
    const inner = create(title, 'div', 'callout-title-inner');
    append(inner, line);
    if (!inner.textContent.trim() && !inner.children.length) {
      const name = callout.type.replaceAll('-', ' ');
      inner.textContent = name[0].toUpperCase() + name.slice(1);
    }
    const blocks = more.length ? [{...first, children: more}, ...rest] : rest;
    if (!blocks.length) return;
    appendBlocks(create(element, 'div', 'callout-content'), blocks);
    if (callout.fold) options.foldCallout?.(element, callout.fold === '-');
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
      // Obsidian's block id right below a table is no row of it.
      if (index && row.children.length === 1 && row.children[0].children.every(({type}) => type === 'blockId') && row.children[0].children.length) return;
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
  if (options.obsidianMarkdown) markHidden(fragment, raw);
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
  // Only values that differ are written: an SVG attribute such as a path's `d` is a style property, and writing it, even
  // unchanged, recalculates the style of every line, which in a large tree costs more than the rest of a redraw (#436).
  const write = (element, name, value) => { if (element.getAttribute(name) !== value) element.setAttribute(name, value); };
  write(wires, 'width', String(width));
  write(wires, 'height', String(height));
  write(wires, 'viewBox', `0 0 ${width} ${height}`);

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
    write(path, 'd', treeWirePath(node.parent, node));
  }
  while (wires.children.length > wireIndex) wires.lastElementChild?.remove();
}
