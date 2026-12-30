import fontkit from '@pdf-lib/fontkit';
import {
  LineCapStyle, PageSizes, PDFDocument, PDFHexString, TextRenderingMode, beginText, clip, concatTransformationMatrix,
  endPath, endText, popGraphicsState, pushGraphicsState, rectangle, rgb, setFillingColor, setFontAndSize, setLineWidth,
  setStrokingColor, setTextMatrix, setTextRenderingMode, showText
} from 'pdf-lib';
import {taskShapes} from './tree-export-layout.js';

/** @type {CanvasRenderingContext2D | null} */
let colorContext = null;

/**
 * Converts any CSS color the tree uses, including Obsidian's oklch() and translucent colors, to the sRGB
 * color it shows on the white page, or on what is `behind` it there, the same way the PNG export composites it.
 * @param {string} value @param {string} [behind]
 */
function pdfColor(value, behind) {
  colorContext ??= Object.assign(document.createElement('canvas'), {width: 1, height: 1})
    .getContext('2d', {willReadFrequently: true});
  if (!colorContext) throw new Error('Canvas is unavailable');
  colorContext.fillStyle = '#fff';
  colorContext.fillRect(0, 0, 1, 1);
  for (const color of behind ? [behind, value] : [value]) {
    colorContext.fillStyle = color;
    colorContext.fillRect(0, 0, 1, 1);
  }
  const [red, green, blue] = colorContext.getImageData(0, 0, 1, 1).data;
  return rgb(red / 255, green / 255, blue / 255);
}

async function readPdfFont(loadFont, name) {
  const payload = new Uint8Array(await loadFont(name));
  // The browser can already have decompressed a font served with Content-Encoding: gzip.
  const bytes = payload[0] === 0x1f && payload[1] === 0x8b
    ? await new Response(new Blob([payload]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
    : payload;
  return {name, bytes, chars: new Set(fontkit.create(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)).characterSet)};
}

async function embedFont(pdf, page, {name, bytes}) {
  const tag = Array.from(crypto.getRandomValues(new Uint8Array(6)),
    byte => String.fromCharCode(65 + byte % 26)).join('');
  const font = await pdf.embedFont(bytes, {subset: true, customName: `${tag}+${name}`});
  return {font, key: page.node.newFontDictionary(font.name, font.ref)};
}

const ignorable = /\p{Default_Ignorable_Code_Point}/u;
const emojiPresentation = /\p{Emoji_Presentation}|\uFE0F|\u20E3/u;
const canDraw = (font, text) => [...text].every(char => ignorable.test(char) || font.chars.has(char.codePointAt(0)));

const jpFont = 'NotoSansJP-Regular';
const scFont = 'NotoSansSC-Regular';
const tcFont = 'NotoSansTC-Regular';
const emojiFont = 'NotoEmoji-Regular';
const cjkText = /\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script_Extensions=Bopomofo}|[\u3000-\u303F\uFF00-\uFFEF]/u;

export function pdfFontOrder(language, text) {
  if (!cjkText.test(text)) return [jpFont];
  if (language === 'zh-Hans') return [scFont, jpFont, tcFont];
  if (language === 'zh-Hant') return [tcFont, jpFont, scFont];
  return [jpFont, scFont, tcFont];
}

async function groupText(segments, selectFont) {
  const runs = [];
  let missing = false;
  for (const {text, left, right} of segments) {
    const normalized = text.normalize('NFC');
    const font = await selectFont(normalized);
    missing ||= !font;
    const selectedFont = font || jpFont;
    const last = runs.at(-1);
    if (last?.font === selectedFont) {
      last.text += font ? normalized : '□';
      last.left = Math.min(last.left, left);
      last.right = Math.max(last.right, right);
    } else {
      runs.push({text: font ? normalized : '□', font: selectedFont, left, right});
    }
  }
  return {runs, missing};
}

// The addresses a PDF link may open: the external links of the tree (links.js) and nothing else.
const linkAddress = /^(?:https?:\/\/|mailto:)[\x21-\x7e]*$/i;

// A link annotation over a line of an external link (PDF 1.7, 12.5.6.5 and 12.6.4.7), without a border. The URI is
// written byte for byte, as the ASCII string the PDF format expects.
function addLink(pdf, page, href, [left, bottom, right, top]) {
  if (!linkAddress.test(href)) return;
  const uri = PDFHexString.of(Array.from(href, char => char.charCodeAt(0).toString(16).padStart(2, '0')).join(''));
  const annotation = pdf.context.obj({
    Type: 'Annot', Subtype: 'Link', Rect: [left, bottom, right, top], Border: [0, 0, 0],
    A: {Type: 'Action', S: 'URI', URI: uri}
  });
  page.node.addAnnot(pdf.context.register(annotation));
}

function roundedBox(width, height, radius) {
  const r = Math.min(radius, width / 2, height / 2);
  return `M ${r} 0 H ${width-r} Q ${width} 0 ${width} ${r}
    V ${height-r} Q ${width} ${height} ${width-r} ${height}
    H ${r} Q 0 ${height} 0 ${height-r} V ${r} Q 0 0 ${r} 0 Z`;
}

/**
 * @param {{wires: any[], boxes: any[]}} layout
 * @param {{width: number, height: number}} bounds
 * @param {{loadFont: (name: string) => Promise<ArrayBuffer>, language?: string}} options
 * `loadFont` receives a font name such as `NotoSansJP-Regular` and returns the gzip-compressed or plain TrueType data.
 * The Web app loads its font assets (web-pdf-fonts.js); the Obsidian plugin reads them from the plugin.
 * @returns {Promise<{content: Uint8Array, missingGlyphs: boolean}>}
 */
export async function createTreePdf({wires, boxes}, {width, height, x: left = 0, y: top = 0}, {loadFont, language, useObjectStreams = true}) {
  const pdf = await PDFDocument.create({updateMetadata: false});
  pdf.registerFontkit(fontkit);
  const [shortSide, longSide] = PageSizes.A4;
  const [pageWidth, pageHeight] = width > height ? [longSide, shortSide] : [shortSide, longSide];
  const page = pdf.addPage([pageWidth, pageHeight]);
  const margin = 28.35;
  const scale = Math.min((pageWidth - 2 * margin) / width, (pageHeight - 2 * margin) / height);
  const originX = (pageWidth - width * scale) / 2 - left * scale;
  const originY = (pageHeight + height * scale) / 2 + top * scale;
  const x = offset => originX + offset * scale;
  const y = offset => originY - offset * scale;

  const embeddedPhotos=new Map();
  // The shapes drawn so far in each box, with the opaque colors they show.
  const paintedShapes = new Map(boxes.map(box => [box, /** @type {{x: number, y: number, w: number, h: number, color: string}[]} */ ([])]));
  const behindAt = (box, px, py) => paintedShapes.get(box).findLast(({x, y, w, h}) => px >= x && px <= x + w && py >= y && py <= y + h)?.color
    ?? (box.drawCard === false ? '#fff' : box.color);
  // Edges and node shapes are PDF paths, and labels are actual PDF text.
  for (const wire of wires) {
    page.drawSvgPath(wire.path, {x: originX, y: originY, scale, borderColor: pdfColor(wire.color), borderWidth: wire.width});
  }
  for (const box of boxes) {
    if (box.drawCard !== false)
      page.drawSvgPath(roundedBox(box.w, box.h, box.radius), {x: x(box.x), y: y(box.y), scale, color: pdfColor(box.color)});
    const behind = box.drawCard === false ? '#fff' : box.color;
    // A translucent background lies on the ones drawn before it, such as that of the callout around it.
    for (const shape of box.shapes) {
      const color = pdfColor(shape.color, behindAt(box, shape.x + shape.w / 2, shape.y + shape.h / 2));
      paintedShapes.get(box).push({...shape, color: `rgb(${[color.red, color.green, color.blue].map(part => Math.round(part * 255)).join(',')})`});
      page.drawRectangle({x: x(shape.x), y: y(shape.y + shape.h), width: shape.w * scale, height: shape.h * scale, color});
    }
    for (const task of box.tasks) {
      const {square, fill, border, check} = taskShapes(task);
      const at = {x: x(task.x), y: y(task.y), scale};
      page.drawSvgPath(square, {...at, color: pdfColor(fill), borderColor: pdfColor(border), borderWidth: 1});
      if (check) {
        page.drawSvgPath(check.path, {...at, borderColor: pdfColor(check.color), borderWidth: check.width,
          borderLineCap: LineCapStyle.Round});
      }
    }
    // Formulas and diagrams are paths too. A path is drawn with its y axis up the page, so the matrix turns that of the layout over.
    for (const {d, matrix: [a, b, c, e, left, top], fill, fillOpacity, stroke, strokeOpacity, width: line, dash, round, clip: window} of box.paths) {
      page.pushOperators(pushGraphicsState(),
        ...window ? [rectangle(x(window.x), y(window.y + window.h), window.w * scale, window.h * scale), clip(), endPath()] : [],
        concatTransformationMatrix(a * scale, -b * scale, -c * scale, e * scale, x(left), y(top)));
      page.drawSvgPath(d, {x: 0, y: 0, ...fill && {color: pdfColor(fill, behind), ...fillOpacity < 1 && {opacity: fillOpacity}},
        ...stroke && {borderColor: pdfColor(stroke, behind), ...strokeOpacity < 1 && {borderOpacity: strokeOpacity}, borderWidth: line, borderDashArray: dash,
          borderLineCap: round ? LineCapStyle.Round : LineCapStyle.Butt}});
      page.pushOperators(popGraphicsState());
    }
    for(const photo of box.photos??[]){
      if(!embeddedPhotos.has(photo.bytes))embeddedPhotos.set(photo.bytes,await pdf.embedPng(photo.bytes));
      page.drawImage(embeddedPhotos.get(photo.bytes),{x:x(photo.x),y:y(photo.y+photo.h),width:photo.w*scale,height:photo.h*scale});
    }
  }

  const lines = boxes.flatMap(box => box.lines.map(line => ({...line, behind: behindAt(box, (line.left + line.right) / 2, line.top + line.height / 2)})));
  let missingGlyphs = false;
  if (lines.length) {
    const coverage = new Map();
    const embedded = new Map();
    const selected = new Map();
    const read = name => {
      if (!coverage.has(name)) coverage.set(name, readPdfFont(loadFont, name));
      return coverage.get(name);
    };
    async function findFont(text) {
      const wantsEmoji = emojiPresentation.test(text);
      if (wantsEmoji && canDraw(await read(emojiFont), text)) return emojiFont;
      for (const name of pdfFontOrder(language, text)) {
        if (canDraw(await read(name), text)) return name;
      }
      if (!wantsEmoji && canDraw(await read(emojiFont), text)) return emojiFont;
      return null;
    }
    function selectFont(text) {
      if (!selected.has(text)) selected.set(text, findFont(text));
      return selected.get(text);
    }
    for (const line of lines) {
      const {runs, missing} = await groupText(line.segments, selectFont);
      missingGlyphs ||= missing;
      const size = line.size * scale;
      const color = pdfColor(line.color, line.behind);
      // Turned text has its own axes, from its start; the y axis of the page goes up.
      const [cos, sin] = line.turn ? [Math.cos(line.turn.angle), -Math.sin(line.turn.angle)] : [1, 0];
      const start = line.turn ? at => [x(line.turn.x) + at * scale * cos, y(line.turn.y) + at * scale * sin] : at => [x(at), y(line.baseline)];
      if (line.background) {
        page.drawRectangle({x: x(line.left), y: y(line.top + line.height),
          width: (line.right - line.left) * scale, height: line.height * scale, color: pdfColor(line.background, line.behind)});
      }
      for (const run of runs) {
        if (!embedded.has(run.font)) embedded.set(run.font, await embedFont(pdf, page, await read(run.font)));
        const {font, key} = embedded.get(run.font);
        const naturalWidth = font.widthOfTextAtSize(run.text, size);
        if (!naturalWidth) continue;
        const horizontalScale = (run.right - run.left) * scale / naturalWidth;
        const weight = line.bold && run.font !== emojiFont, slant = line.italic ? 0.21 : 0;
        page.pushOperators(
          pushGraphicsState(),
          setFillingColor(color),
          setStrokingColor(color),
          setLineWidth(size * 0.035),
          beginText(),
          setFontAndSize(key, size),
          setTextRenderingMode(weight ? TextRenderingMode.FillAndOutline : TextRenderingMode.Fill),
          setTextMatrix(horizontalScale * cos, horizontalScale * sin, slant * cos - sin, slant * sin + cos, ...start(run.left)),
          showText(font.encodeText(run.text)),
          endText(),
          popGraphicsState()
        );
      }
      const decorate = offset => page.drawLine({start: {x: x(line.left), y: y(offset)},
        end: {x: x(line.right), y: y(offset)}, thickness: scale, color});
      if (line.underline && !line.turn) decorate(line.baseline + 2);
      if (line.strike && !line.turn) decorate(line.baseline - line.size * 0.3);
      if (line.href) addLink(pdf, page, line.href, [x(line.left), y(line.top + line.height), x(line.right), y(line.top)]);
    }
  }

  return {content: await pdf.save({useObjectStreams}), missingGlyphs};
}
