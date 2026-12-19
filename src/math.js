/**
 * Draws the formulas of every tree, in both versions. MathJax (math-svg.js) is large, so it is loaded when a document
 * first has a formula: a file of its own in the Web version, cached for offline use, and a part of the plugin's main.js
 * that runs only then.
 * @type {import('./tree-dom.js').MathRenderer}
 */
export const math = {
  ready: false,
  render: () => null,
  async load() {
    const {render} = await import('./math-svg.js');
    math.render = render;
    math.ready = true;
  }
};
