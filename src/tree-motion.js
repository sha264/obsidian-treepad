import {treeWirePath} from './tree-layout.js';

/**
 * The motion of a sibling swap (#235). The tree is laid out once for the swapped Markdown, at once, as without motion;
 * then the nodes whose place changed, their lines and the pan are shown sliding from where they were seen to where they
 * now are (FLIP: First, Last, Invert, Play). Each frame writes only a `transform` for those nodes and the stage and the
 * `d` of those lines: nothing is parsed, laid out or built during the motion, and the Markdown, Undo and the selection
 * never wait for it. One clock drives all of them, so the pressed node, moved one way in the stage while the stage pans
 * the other, stays still on screen.
 *
 * The stage is moved the way the viewport pans and fits (tree-viewport.js), not with a compositor animation: one would
 * make the whole stage a layer of its own, which measured as a frame of 150 ms or more on a slowed phone with 1,000 nodes.
 *
 * `duration` is the feel; `maxMoving` is the most node elements one swap slides, beyond which it is shown at once as
 * before.
 */
export const swapMotion = {duration: 180, maxMoving: 400};

const still = .5;
const moved = (dx, dy) => Math.abs(dx) >= still || Math.abs(dy) >= still;
// Cubic ease-in-out: the nodes speed up from where they were seen and slow down into their places.
const ease = time => time < .5 ? 4 * time ** 3 : 1 - (2 - 2 * time) ** 3 / 2;

/**
 * @param {HTMLElement} stage
 * @param {SVGSVGElement} wires
 * @param {() => {x: number, y: number, scale: number}} camera the viewport's pan and zoom, without any motion
 */
export function createTreeMotion(stage, wires, camera, options = swapMotion) {
  const reduce = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
  /** @type {null | {moves: {element: HTMLElement, dx: number, dy: number}[], offsets: Map<Element, {dx: number, dy: number}>,
   *  pan: {dx: number, dy: number, x: number, y: number, scale: number, transform: string, written: string} | null,
   *  lines: {path: Element, from: any[], to: any[], d: string}[], started: number, left: number, frame: number}} */
  let running = null;

  /**
   * Where each node element is seen now, in the stage's layout coordinates, and where the stage is seen: taken just
   * before the tree is laid out again for a swap. A motion still running is read where it is, so a swap pressed again
   * goes on from there.
   * @param {{nodes: import('./tree-layout.js').TreeViewNode[]}} treeView
   */
  function capture(treeView) {
    const left = running?.left ?? 0, boxes = new Map();
    for (const node of treeView.nodes) {
      if (!node.element) continue;
      const offset = running?.offsets.get(node.element);
      boxes.set(node.element, offset ? {x: node.x + offset.dx * left, y: node.y + offset.dy * left, w: node.w, h: node.h}
        : {x: node.x, y: node.y, w: node.w, h: node.h});
    }
    const {x, y, scale} = camera();
    return {boxes, x: x + (running?.pan?.dx ?? 0) * left, y: y + (running?.pan?.dy ?? 0) * left, scale};
  }

  // Shows the motion with `left` of it still to go: 1 where things were seen, 0 where they are.
  function paint(motion, left) {
    motion.left = left;
    for (const {element, dx, dy} of motion.moves) {
      element.style.transform = left ? `translate(${dx * left}px,${dy * left}px)` : '';
    }
    const between = (from, to) => ({x: to.x + (from.x - to.x) * left, y: to.y + (from.y - to.y) * left,
      w: to.w + (from.w - to.w) * left, h: to.h + (from.h - to.h) * left});
    for (const line of motion.lines) {
      line.path.setAttribute('d', left ? treeWirePath(between(line.from[0], line.to[0]), between(line.from[1], line.to[1])) : line.d);
    }
    const {pan} = motion;
    // A pan or zoom by the user in the meantime is theirs: the stage is left to it.
    if (pan && stage.style.transform === pan.written) {
      stage.style.transform = left ? `translate(${pan.x + pan.dx * left}px,${pan.y + pan.dy * left}px) scale(${pan.scale})` : pan.transform;
      pan.written = stage.style.transform;
    }
  }

  /** Ends the motion where it was going: every node, line and the stage at the layout's place. */
  function cancel() {
    if (!running) return;
    const motion = running;
    running = null;
    cancelAnimationFrame(motion.frame);
    paint(motion, 0);
    delete stage.dataset.motion;
  }

  /**
   * Slides from what `capture` saw to the tree as now laid out and panned. Shown at once instead when the user asks
   * for less motion, nothing moved, or too much would.
   * @param {ReturnType<typeof capture> | null} before
   * @param {{nodes: import('./tree-layout.js').TreeViewNode[]}} treeView
   */
  function play(before, treeView) {
    cancel();
    if (!before || reduce?.matches || !options.duration) return;
    const moves = [];
    for (const node of treeView.nodes) {
      const box = node.element && before.boxes.get(node.element);
      if (!box) continue;
      const dx = box.x - node.x, dy = box.y - node.y;
      if (moved(dx, dy)) moves.push({element: node.element, dx, dy});
    }
    if (!moves.length || moves.length > options.maxMoving) return;
    const now = camera();
    // A zoom between the two (none is expected) leaves the pan as it is.
    const pan = before.scale === now.scale && moved(before.x - now.x, before.y - now.y)
      ? {dx: before.x - now.x, dy: before.y - now.y, ...now, transform: stage.style.transform, written: stage.style.transform} : null;

    // The lines of the nodes that moved, from their place as seen to their place now. A line is drawn for each node
    // below the top, in the order of the nodes (positionTreeElements).
    const lines = [], sliding = new Set(moves.map(({element}) => element));
    let index = 0;
    for (const node of treeView.nodes) {
      if (!node.parent) continue;
      const path = wires.children[index++];
      if (!path || (!sliding.has(node.element) && !sliding.has(node.parent.element))) continue;
      const from = [before.boxes.get(node.parent.element) ?? node.parent, before.boxes.get(node.element) ?? node];
      lines.push({path, from, to: [node.parent, node], d: treeWirePath(node.parent, node)});
    }

    const motion = running = {moves, offsets: new Map(moves.map(({element, dx, dy}) => [element, {dx, dy}])), pan, lines,
      // Timed from now, not from the frame the press came in: a long redraw would else use up the motion unseen.
      started: performance.now(), left: 1, frame: 0};
    // Marks the motion for styles and tests: nodes other than the pressed one are not at their place until it ends.
    stage.dataset.motion = 'swap';
    paint(motion, 1);
    const step = time => {
      if (running !== motion) return;
      const progress = Math.min(1, Math.max(0, (time - motion.started) / options.duration));
      if (progress < 1) {
        paint(motion, 1 - ease(progress));
        motion.frame = requestAnimationFrame(step);
      } else cancel();
    };
    motion.frame = requestAnimationFrame(step);
  }

  return {capture, play, cancel, get active() { return Boolean(running); }};
}
