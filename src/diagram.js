/**
 * Draws the Mermaid diagrams of every tree, in both versions. Like MathJax (math.js), the renderer (diagram-svg.js) is
 * loaded when a document first has a diagram.
 * @type {import('./tree-dom.js').DiagramRenderer}
 */
export const diagrams = {
  ready: false,
  render: () => null,
  async load() {
    const {render} = await import('./diagram-svg.js');
    diagrams.render = render;
    diagrams.ready = true;
  }
};
