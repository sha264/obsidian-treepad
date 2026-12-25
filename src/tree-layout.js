const COLUMN_GAP = 40;
const ANCESTOR_GAPS = [2, 4, 10, 16, 22];
const LEFT_MARGIN = 38;
const TOP_MARGIN = 30;
const wireBend = .45;

/** @typedef {import('./engine.js').MarkdownNode} MarkdownNode */
/** @typedef {{id: string, type: 'virtual', start: number, raw: string, parent: null, depth: number}} VirtualTreeNode */
/** @typedef {{type: 'draft', raw: string, start: number, depth: number,
 *  parent: MarkdownNode|null|undefined, after: MarkdownNode|null}} DraftTreeNode */
/** @typedef {MarkdownNode|VirtualTreeNode|DraftTreeNode} TreeViewSource */
/** @typedef {{source: TreeViewSource, parent: TreeViewNode|null, children: TreeViewNode[],
 *  depth: number, x: number, y: number, w: number, h: number, element: HTMLElement|null}} TreeViewNode */

/** @returns {VirtualTreeNode} */
export function createTreeRoot() {
  return {id: 'virtual-root', type: 'virtual', start: -1, raw: '', parent: null, depth: 0};
}

/** @param {MarkdownNode|null|undefined} parent @param {MarkdownNode|null} after @returns {DraftTreeNode} */
export function createDraftNode(parent, after) {
  return {type: 'draft', raw: '', start: -2, depth: after?.depth ?? (parent?.depth ?? 0) + 1, parent, after};
}

/** @param {{nodes: MarkdownNode[]}} document @param {VirtualTreeNode} rootNode @param {DraftTreeNode|null} draft */
export function createTreeView(document, rootNode, draft = null) {
  /** @type {TreeViewNode[]} */
  const nodes = [];
  /** @type {Map<TreeViewSource, TreeViewNode>} */
  const bySource = new Map();

  /** @param {TreeViewSource} source @param {TreeViewNode|null} parent @returns {TreeViewNode} */
  function add(source, parent) {
    const node = {
      source, parent, children: [], depth: source.depth,
      x: 0, y: 0, w: 0, h: 0, element: null
    };
    nodes.push(node);
    bySource.set(source, node);
    return node;
  }

  const root = add(rootNode, null);
  for (const source of document.nodes) {
    const parent = (source.parent && bySource.get(source.parent)) ?? root;
    parent.children.push(add(source, parent));
  }
  if (draft) {
    const parent = (draft.parent && bySource.get(draft.parent)) ?? root;
    const sibling = draft.after && bySource.get(draft.after);
    const index = sibling ? parent.children.indexOf(sibling) : -1;
    parent.children.splice(index === -1 ? parent.children.length : index + 1, 0, add(draft, parent));
  }
  return {root, nodes, bySource};
}

function mergeContours(upper, lower) {
  // The root column is at the end, so extending a single branch is cheap.
  const merged = upper.levels.length >= lower.levels.length ? upper : lower;
  const sharedDepths = Math.min(upper.levels.length, lower.levels.length);
  for (let depth = 1; depth <= sharedDepths; depth++) {
    const above = upper.levels.at(-depth);
    const below = lower.levels.at(-depth);
    const upperShift = upper.offset - merged.offset;
    const lowerShift = lower.offset - merged.offset;
    merged.levels[merged.levels.length - depth] = {
      top: above.top + upperShift,
      bottom: below.bottom + lowerShift
    };
  }
  return merged;
}

function stackShift(upper, lower, bottom, leafSiblings) {
  const branchGap = ANCESTOR_GAPS[leafSiblings ? 0 : 1];
  let shift = bottom + branchGap - lower.top;
  const sharedDepths = Math.min(upper.levels.length, lower.levels.length);
  const offset = upper.offset - lower.offset;
  for (let depth = 1; depth <= sharedDepths; depth++) {
    const above = upper.levels.at(-depth);
    const below = lower.levels.at(-depth);
    const gap = leafSiblings ? branchGap : ANCESTOR_GAPS[Math.min(depth, ANCESTOR_GAPS.length - 1)];
    shift = Math.max(shift, offset + above.bottom + gap - below.top);
  }
  return shift;
}

function pack(node) {
  const halfHeight = node.h / 2;
  if (!node.children.length) {
    const bounds = {top: -halfHeight, bottom: halfHeight};
    return {levels: [bounds], offset: 0, ...bounds};
  }

  let contour;
  let top = Infinity;
  let bottom = -Infinity;
  for (const [index, child] of node.children.entries()) {
    const next = pack(child);
    const leafSiblings = !child.children.length && index > 0 && !node.children[index - 1].children.length;
    const shift = contour ? stackShift(contour, next, bottom, leafSiblings) : 0;
    child.y = shift;
    top = Math.min(top, next.top + shift);
    bottom = Math.max(bottom, next.bottom + shift);
    next.offset += shift;
    contour = contour ? mergeContours(contour, next) : next;
  }

  const middle = node.children.length / 2;
  const center = (node.children[Math.ceil(middle) - 1].y + node.children[Math.floor(middle)].y) / 2;
  for (const child of node.children) child.y -= center;
  contour.offset -= center;
  contour.levels.push({top: -halfHeight - contour.offset, bottom: halfHeight - contour.offset});
  contour.top = Math.min(-halfHeight, top - center);
  contour.bottom = Math.max(halfHeight, bottom - center);
  return contour;
}

export function layoutTree(root, nodes, {alignByDepth = true} = {}) {
  const widths = [];
  if (alignByDepth) {
    for (const node of nodes) widths[node.depth] = Math.max(widths[node.depth] ?? 0, node.w);
  }

  let left = LEFT_MARGIN;
  const columns = widths.map(width => {
    const x = left;
    left += width + COLUMN_GAP;
    return x;
  });

  const {top, bottom} = pack(root);
  root.y = TOP_MARGIN - top;

  let right = LEFT_MARGIN;
  function position(node, parentCenter, siblingLeft) {
    const center = parentCenter + node.y;
    node.x = alignByDepth ? columns[node.depth] : siblingLeft;
    node.y = center - node.h / 2;
    const nodeRight = node.x + node.w;
    right = Math.max(right, nodeRight);
    for (const child of node.children) position(child, center, nodeRight + COLUMN_GAP);
  }
  position(root, 0, LEFT_MARGIN);

  return {
    width: Math.max(150, right + LEFT_MARGIN),
    height: Math.max(100, bottom - top + TOP_MARGIN * 2)
  };
}

/** @param {TreeViewNode} root */
export function subtreeBounds(root) {
  let left = root.x, top = root.y, right = root.x + root.w, bottom = root.y + root.h;
  function include(node) {
    left = Math.min(left, node.x);
    top = Math.min(top, node.y);
    right = Math.max(right, node.x + node.w);
    bottom = Math.max(bottom, node.y + node.h);
    for (const child of node.children) include(child);
  }
  include(root);
  return {x: left, y: top, width: right - left, height: bottom - top};
}

// The tightest bend of a wire, in layout pixels: twice the 1.5px line, so the inner side of the stroke never folds over
// itself (a hook at the node, plain at a high zoom). The usual curve's bend at each end has radius 1.5·bend²/rise.
const minWireBendRadius = 3;

export function treeWirePath(parent, child) {
  const start = parent.x + parent.w;
  const end = child.x;
  const fromY = parent.y + parent.h / 2;
  const toY = child.y + child.h / 2;
  const width = end - start, rise = Math.abs(toY - fromY);
  let bend = width * wireBend;
  if (width > 0 && 1.5 * bend * bend < minWireBendRadius * rise) {
    // Far apart vertically: longer handles round the ends, up to the full width (still without a loop).
    bend = Math.sqrt(minWireBendRadius * rise / 1.5);
    if (bend > width) {
      // That curve is vertical in the middle, so it is cut there and a straight line joins the halves.
      const middle = start + width / 2, quarter = Math.sign(toY - fromY) * 1.5 * width * width / minWireBendRadius / 4;
      return `M ${start} ${fromY} C ${middle} ${fromY}, ${middle} ${fromY + quarter}, ${middle} ${fromY + 2 * quarter} ` +
        `L ${middle} ${toY - 2 * quarter} C ${middle} ${toY - quarter}, ${middle} ${toY}, ${end} ${toY}`;
    }
  }
  return `M ${start} ${fromY} C ${start + bend} ${fromY}, ${end - bend} ${toY}, ${end} ${toY}`;
}
