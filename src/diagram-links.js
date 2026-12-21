// Pele's SVG is parsed as a detached document. Only the links its renderer reported
// may survive, and Treepad creates those anchors itself instead of copying any attributes.
const svgNamespace = 'http://www.w3.org/2000/svg';
export const diagramControl = 'a.tp-diagram-link[data-link-kind="external"],g[data-diagram-link-menu]';

export function diagramWebAddress(value) {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value) || /[\u0000-\u0020\u007f\\]/u.test(value)) return null;
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.hostname &&
      !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

export function diagramWebDestinations(links) {
  const destinations = new Map();
  for (const link of links) {
    const href = !link.internal && diagramWebAddress(link.href);
    if (href) destinations.set(href, (destinations.get(href) ?? 0) + 1);
  }
  return destinations;
}

function setLinkAttributes(anchor, href) {
  anchor.setAttribute('href', href);
  anchor.setAttribute('data-link-kind', 'external');
  anchor.setAttribute('data-link-syntax', 'markdown');
  anchor.setAttribute('data-link-target', href);
  anchor.setAttribute('target', '_blank');
  anchor.setAttribute('rel', 'noopener noreferrer');
}

export function rebuildDiagramLinks(detachedSvg, destinations) {
  const unused = new Map(destinations);
  for (const shell of detachedSvg.querySelectorAll('a')) {
    const children = Array.from(shell.childNodes);
    const href = shell.namespaceURI === svgNamespace && diagramWebAddress(shell.getAttribute('href'));
    const remaining = href && unused.get(href);
    if (!remaining) {
      shell.replaceWith(...children);
      continue;
    }
    unused.set(href, remaining - 1);
    const anchor = detachedSvg.ownerDocument.createElementNS(svgNamespace, 'a');
    anchor.setAttribute('class', 'tp-diagram-link');
    setLinkAttributes(anchor, href);
    anchor.setAttribute('tabindex', '0');
    // Layout/link placement comes from the renderer, not from matching ID strings or SVG text.
    const labels = [...shell.querySelectorAll('text')].map(element => element.textContent.trim()).filter(Boolean);
    anchor.setAttribute('aria-label', labels[0] || shell.querySelector('title')?.textContent.trim() || href);
    shell.replaceWith(anchor);
    anchor.append(...children);
  }
}

// Pele 1.13 treats a literal '#' as a comment inside sequence actor-link tokens.
// Protect it in those statement tokens only, and restore it in parsed names and URLs.
export function preserveSequenceLinkFragments(source) {
  if (!source.includes('#')) return {source, restore: value => value};
  const marker = 'treepadfragment' + [...crypto.getRandomValues(new Uint8Array(12))]
    .map(byte => byte.toString(16).padStart(2, '0')).join('') + 'endfragment';
  const protect = value => value.replaceAll('#', marker);
  const cover = statement => {
    const command = /^([ \t]*(links?)[ \t]+[^:\r\n;]+:[ \t]*)(.*)$/u.exec(statement);
    if (!command || !statement.includes('#')) return statement;
    const [, start, keyword, data] = command;
    if (keyword === 'link') {
      if (!/[ \t]+@[ \t]+https?:\/\//iu.test(data)) return statement;
    } else {
      try {
        const json = JSON.parse(data);
        if (!json || typeof json !== 'object' || Array.isArray(json)) return statement;
      } catch {
        return statement;
      }
    }
    return start + protect(data);
  };
  // Only sequence statements, never YAML titles or delimiter-like characters in JSON strings.
  const frontmatter = /^(?:\uFEFF)?[ \t\r\n]*---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/u.exec(source)?.[0] ?? '';
  const body = source.slice(frontmatter.length).replace(/[^\r\n]+/gu, line => {
    let start = 0, result = '';
    for (const token of line.matchAll(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|;|%%/gu)) {
      if (token[0] === '%%') return result + cover(line.slice(start, token.index)) + line.slice(token.index);
      if (token[0] === ';') {
        result += cover(line.slice(start, token.index)) + ';';
        start = token.index + 1;
      }
    }
    return result + cover(line.slice(start));
  });
  return {source: frontmatter + body, restore: value => typeof value === 'string' ? value.replaceAll(marker, '#') : value};
}

// Pele 1.13 parses the standard sequence actor menus, but does not render them
// or include them in the public list of links. Only this missing UI needs an adapter.
export function sequenceActorDestinations(model, restore = value => value) {
  const menus = new Map();
  if (model.type !== 'sequence') return menus;
  for (const [id, actor] of model.actors) {
    const entries = [];
    for (const [name, value] of actor.links) {
      const href = diagramWebAddress(restore(value));
      if (href) entries.push({name: restore(name).trim() || href, href});
    }
    if (entries.length) menus.set(id, {label: actor.description?.trim() || id, entries});
  }
  return menus;
}

const actorMenus = new WeakMap();
export function attachSequenceLinkControls(svg, menus) {
  if (!menus.size) return;
  const actors = [...svg.querySelectorAll('g.pele-actor[data-id]')];
  const headers = new Set(actors.filter(actor => !actor.classList.contains('pele-actor-footer'))
    .map(actor => actor.getAttribute('data-id')));
  for (const actor of actors) {
    const id = actor.getAttribute('data-id');
    const menu = menus.get(id);
    if (!menu) continue;
    actorMenus.set(actor, menu);
    actor.setAttribute('data-diagram-link-menu', '');
    actor.setAttribute('role', 'button');
    // When the renderer repeats participants at the bottom, only the header is in tab order.
    actor.setAttribute('tabindex', headers.has(id) && actor.classList.contains('pele-actor-footer') ? '-1' : '0');
    actor.setAttribute('aria-haspopup', 'dialog');
    actor.setAttribute('aria-expanded', 'false');
    actor.setAttribute('aria-label', menu.label);
  }
}

let nextMenu = 0;
export function createDiagramNavigation(viewport, menu, openLink, signal) {
  const document = viewport.ownerDocument;
  let opener = null, openedContext = null;
  menu.id = 'treepadDiagramLinks' + ++nextMenu;

  function close(returnFocus = false) {
    if (!opener) return;
    const previous = opener;
    opener = null;
    openedContext = null;
    previous.setAttribute('aria-expanded', 'false');
    previous.removeAttribute('aria-controls');
    menu.hidden = true;
    menu.replaceChildren();
    if (returnFocus && previous.isConnected) previous.focus({preventScroll: true});
  }

  function activate(target, drawingContext = null) {
    if (target.matches('.tp-diagram-link')) {
      close();
      if (drawingContext == null) { openLink(target); return; }
      const href = diagramWebAddress(target.getAttribute('href'));
      if (!href) return;
      // Host callbacks also handle ordinary HTML links. Give them an HTML anchor:
      // SVG's .href is an animated-string object, not a destination string.
      const link = document.createElement('a');
      setLinkAttributes(link, href);
      openLink(link, {drawingContext});
      return;
    }
    const data = actorMenus.get(target);
    if (!data) return;
    if (target === opener) {
      close(true);
      return;
    }
    close();
    opener = target;
    openedContext = drawingContext;
    target.setAttribute('aria-expanded', 'true');
    target.setAttribute('aria-controls', menu.id);
    menu.setAttribute('aria-label', data.label);
    menu.replaceChildren(...data.entries.map(({name, href}) => {
      const link = document.createElement('a');
      setLinkAttributes(link, href);
      link.textContent = name;
      return link;
    }));
    menu.hidden = false;
    const bounds = viewport.getBoundingClientRect(), actor = target.getBoundingClientRect(), gap = 6;
    const width = menu.offsetWidth, height = menu.offsetHeight;
    const within = (desired, size, room) => Math.max(gap, Math.min(desired, room - size - gap));
    const below = actor.bottom - bounds.top + gap;
    const y = below + height + gap <= bounds.height ? below : actor.top - bounds.top - height - gap;
    menu.style.transform = 'translate(' +
      within(actor.left - bounds.left, width, bounds.width) + 'px,' +
      within(y, height, bounds.height) + 'px)';
    menu.firstElementChild?.focus({preventScroll: true});
  }

  menu.addEventListener('click', event => {
    const link = event.target.closest('a');
    if (!opener || !link || !menu.contains(link)) return;
    event.preventDefault();
    event.stopPropagation();
    const drawingContext = openedContext;
    close(true);
    if (drawingContext == null) openLink(link);
    else openLink(link, {drawingContext});
  }, {signal});
  menu.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !opener) return;
    event.preventDefault();
    event.stopPropagation();
    close(true);
  }, {signal});
  menu.addEventListener('focusout', event => {
    if (opener && event.relatedTarget && !menu.contains(event.relatedTarget)) close();
  }, {signal});
  document.addEventListener('pointerdown', event => {
    if (opener && !opener.contains(event.target) && !menu.contains(event.target)) close();
  }, {capture: true, signal});
  return {activate, close};
}
