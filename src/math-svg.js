/**
 * Draws TeX with MathJax 4 as SVG (docs/SPEC.md#本文のブロック), which the PDF and PNG exports can read as paths. Loaded
 * by math.js when a document first needs it. The font is the TeX font that Obsidian uses in its notes; it is all in this
 * module, so nothing is fetched later.
 */
import {mathjax} from '@mathjax/src/js/mathjax.js';
import {TeX} from '@mathjax/src/js/input/tex.js';
import {SVG} from '@mathjax/src/js/output/svg.js';
import {browserAdaptor} from '@mathjax/src/js/adaptors/browserAdaptor.js';
import {RegisterHTMLHandler} from '@mathjax/src/js/handlers/html.js';
import {MathJaxTexFont} from '@mathjax/mathjax-tex-font/mjs/svg.js';
import {MathJaxMhchemFontExtension} from '@mathjax/mathjax-mhchem-font-extension/mjs/svg.js';
import '@mathjax/src/js/input/tex/base/BaseConfiguration.js';
import '@mathjax/src/js/input/tex/ams/AmsConfiguration.js';
import '@mathjax/src/js/input/tex/newcommand/NewcommandConfiguration.js';
import '@mathjax/src/js/input/tex/boldsymbol/BoldsymbolConfiguration.js';
import '@mathjax/src/js/input/tex/braket/BraketConfiguration.js';
import '@mathjax/src/js/input/tex/cancel/CancelConfiguration.js';
import '@mathjax/src/js/input/tex/cases/CasesConfiguration.js';
import '@mathjax/src/js/input/tex/centernot/CenternotConfiguration.js';
import '@mathjax/src/js/input/tex/color/ColorConfiguration.js';
import '@mathjax/src/js/input/tex/enclose/EncloseConfiguration.js';
import '@mathjax/src/js/input/tex/extpfeil/ExtpfeilConfiguration.js';
import '@mathjax/src/js/input/tex/gensymb/GensymbConfiguration.js';
import '@mathjax/src/js/input/tex/mathtools/MathtoolsConfiguration.js';
import '@mathjax/src/js/input/tex/mhchem/MhchemConfiguration.js';
import '@mathjax/src/js/input/tex/upgreek/UpgreekConfiguration.js';

// Without the packages that can add links, scripts, styles or classes to the page, or load more code.
const packages = ['base', 'ams', 'newcommand', 'boldsymbol', 'braket', 'cancel', 'cases', 'centernot', 'color', 'enclose',
  'extpfeil', 'gensymb', 'mathtools', 'mhchem', 'upgreek'];
MathJaxTexFont.addExtension(MathJaxMhchemFontExtension);
RegisterHTMLHandler(browserAdaptor());
const createDocument = () => mathjax.document(document, {
  InputJax: new TeX({packages}),
  OutputJax: new SVG({fontCache: 'none', fontData: MathJaxTexFont, linebreaks: {inline: false}})
});

let shared;
// A formula that defines or numbers something keeps it to itself, so what is drawn does not depend on the order.
const defines = /\\(?:\w*def|let|\w*new\w*|provide\w*|Declare\w*|define\w*|label)(?![a-z])/;
/** @type {Map<string, Element | null>} */
const drawn = new Map();

/**
 * A formula as an element, or null when it is no valid TeX.
 * @param {string} tex @param {boolean} display @returns {Element | null}
 */
export function render(tex, display) {
  const key = `${display ? 'block' : 'text'}\n${tex}`;
  let element = drawn.get(key);
  if (element === undefined) {
    element = convert(tex, display);
    if (drawn.size > 1000) drawn.clear();
    drawn.set(key, element);
  }
  return element && /** @type {Element} */ (element.cloneNode(true));
}

function convert(tex, display) {
  try {
    const math = defines.test(tex) ? createDocument() : shared ??= createDocument();
    const element = /** @type {Element} */ (math.convert(tex, {display}));
    if (element.querySelector('[data-mml-node=merror]')) return null;
    // MathJax sizes a formula by the x-height of the text, here a fixed half of its size, so that a label keeps its
    // size whatever font the text has.
    for (const sized of [element, ...element.querySelectorAll('svg')]) {
      for (const name of ['width', 'height']) {
        const value = sized.getAttribute(name);
        if (value?.endsWith('ex')) sized.setAttribute(name, inEm(value));
      }
      const style = sized.getAttribute('style');
      if (style) sized.setAttribute('style', style.replace(/-?[\d.]+ex/g, inEm));
      // A numbered formula (`\tag`) would fill the page; here it is as wide as it needs to be.
      const least = sized.getAttribute('width') === '100%' && sized.style.minWidth;
      if (least) sized.setAttribute('width', least);
    }
    return element;
  } catch {
    return null;
  }
}

const inEm = value => `${Number((parseFloat(value) / 2).toFixed(4))}em`;
