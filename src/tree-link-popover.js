/**
 * The 「開く」 callout of a link of the tree on touch devices (docs/SPEC.md#markdownとツリー, #411). The first tap on a
 * link selects its node and shows the node's actions as on any other text; a second tap on a link of the selected node
 * hides the actions and shows this callout, a small pill above the link (below it when there is no room) whose only
 * button opens the link. A long press does not open links. One callout per tree. Mouse clicks and keyboard Enter open
 * links directly and never show it.
 */
export function createLinkPopover(viewport, popover, {openLink, t, signal}) {
  const document = viewport.ownerDocument;
  const button = popover.querySelector('.tree-link-open');
  const shape = popover.querySelector('.tree-link-shape'), outline = shape.querySelector('path');
  let link = null;

  function close() {
    if (!link) return;
    link = null;
    popover.hidden = true;
    button.removeAttribute('aria-label');
  }

  function place() {
    if (!link) return;
    if (!link.isConnected || !viewport.contains(link)) { close(); return; }
    const bounds = viewport.getBoundingClientRect(), anchor = link.getBoundingClientRect(), gap = 8, edge = 6; // gap: the 6px tail and 2px clear of the link
    if (anchor.bottom < bounds.top || anchor.top > bounds.bottom || anchor.right < bounds.left || anchor.left > bounds.right) {
      close();
      return;
    }
    const width = popover.offsetWidth, height = popover.offsetHeight;
    const above = anchor.top - bounds.top - height - gap;
    const below = above < edge;
    const y = below ? anchor.bottom - bounds.top + gap : above;
    const center = (Math.max(anchor.left, bounds.left) + Math.min(anchor.right, bounds.right)) / 2 - bounds.left;
    const x = Math.max(edge, Math.min(center - width / 2, bounds.width - width - edge));
    popover.toggleAttribute('data-below', below);
    drawOutline(width, height, center - x, below);
    popover.style.transform = `translate(${x}px,${Math.min(y, bounds.height - height - edge)}px)`;
  }

  // The pill and its tail as one closed path, so the outline runs around both without a seam. The tail points at `tip`
  // (from the pill's left edge), on the straight part of the pill's edge; below, the path is the same turned upside down.
  function drawOutline(width, height, tip, below) {
    const tail = 6, half = 6, inset = .5;
    const radius = height / 2 - inset, left = inset + radius, right = width - inset - radius;
    const x = left + half > right - half ? width / 2 : Math.max(left + half, Math.min(tip, right - half));
    const top = below ? tail : 0, edge = top + inset, bottom = top + height - inset;
    const arc = `A${radius} ${radius} 0 0 1`;
    const point = (px, py) => `${+px.toFixed(2)} ${+py.toFixed(2)}`;
    const d = below
      ? `M${point(left, edge)}H${+(x - half).toFixed(2)}L${point(x, edge - tail)}L${point(x + half, edge)}H${+right.toFixed(2)}` +
        `${arc} ${point(right, bottom)}H${+left.toFixed(2)}${arc} ${point(left, edge)}Z`
      : `M${point(left, edge)}H${+right.toFixed(2)}${arc} ${point(right, bottom)}H${+(x + half).toFixed(2)}` +
        `L${point(x, bottom + tail)}L${point(x - half, bottom)}H${+left.toFixed(2)}${arc} ${point(left, edge)}Z`;
    shape.setAttribute('width', String(width));
    shape.setAttribute('height', String(height + tail));
    shape.setAttribute('viewBox', `0 0 ${width} ${height + tail}`);
    shape.style.top = below ? `-${tail}px` : '0';
    outline.setAttribute('d', d);
  }

  function open(element) {
    link = element;
    button.textContent = t('openLink');
    const name = element.textContent?.trim();
    if (name) button.setAttribute('aria-label', t('openLinkNamed', {name}));
    popover.hidden = false;
    place();
  }

  button.addEventListener('click', event => {
    event.preventDefault();
    event.stopPropagation();
    const opened = link;
    close();
    if (opened?.isConnected) openLink(opened);
  }, {signal});
  popover.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !link) return;
    event.preventDefault();
    event.stopPropagation();
    close();
  }, {signal});
  // A touch or click anywhere else closes it.
  document.addEventListener('pointerdown', event => {
    if (link && !popover.contains(event.target)) close();
  }, {capture: true, signal});
  return {open, close, place, get link() { return link; }};
}
