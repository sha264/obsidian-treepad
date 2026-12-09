import fontkit from '@pdf-lib/fontkit';
import {
  LineCapStyle, PageSizes, PDFDocument, PDFHexString, TextRenderingMode, beginText, endText, popGraphicsState,
  pushGraphicsState, rgb, setFillingColor, setFontAndSize, setLineWidth,
  setStrokingColor, setTextMatrix, setTextRenderingMode, showText
} from 'pdf-lib';
import {taskShapes} from './tree-export-layout.js';

/** @type {CanvasRenderingContext2D | null} */
let colorContext = null;

/**
 * Converts any CSS color the tree uses, including Obsidian's oklch() and translucent colors, to the sRGB
 * color it shows on the white page, the same way the PNG export composites it.
 * @param {string} value
 */
function pdfColor(value) {
  colorContext ??= Object.assign(document.createElement('canvas'), {width: 1, height: 1})
    .getContext('2d', {willReadFrequently: true});
  if (!colorContext) throw new Error('Canvas is unavailable');
  colorContext.fillStyle = '#fff';
  colorContext.fillRect(0, 0, 1, 1);
  colorContext.fillStyle = value;
  colorContext.fillRect(0, 0, 1, 1);
  const [red, green, blue] = colorContext.getImageData(0, 0, 1, 1).data;
  return rgb(red / 255, green / 255, blue / 255);
}

async function embedFont(pdf, page, loadFont, name) {
  const payload = new Uint8Array(await loadFont(name));
  // The browser can already have decompressed a font served with Content-Encoding: gzip.
  const bytes = payload[0] === 0x1f && payload[1] === 0x8b
    ? await new Response(new Blob([payload]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
    : payload;
  const tag = Array.from(crypto.getRandomValues(new Uint8Array(6)),
    byte => String.fromCharCode(65 + byte % 26)).join('');
  const font = await pdf.embedFont(bytes, {subset: true, customName: `${tag}+${name}`});
  return {font, key: page.node.newFontDictionary(font.name, font.ref), chars: new Set(font.getCharacterSet())};
}

const ignorable = /\p{Default_Ignorable_Code_Point}/u;
const emojiPresentation = /\p{Emoji_Presentation}|\uFE0F|\u20E3/u;
const canDraw = (font, text) => [...text].every(char => ignorable.test(char) || font.chars.has(char.codePointAt(0)));

function groupText(segments, japanese, emoji) {
  const runs = [];
  let missing = false;
  for (const {text, left, right} of segments) {
    const normalized = text.normalize('NFC');
    const font = emoji && emojiPresentation.test(text) && canDraw(emoji, normalized) ? emoji
      : canDraw(japanese, normalized) ? japanese
      : emoji && canDraw(emoji, normalized) ? emoji : null;
    missing ||= !font;
    const selectedFont = font || japanese;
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
 * @param {{loadFont: (name: string) => Promise<ArrayBuffer>}} options
 * `loadFont` receives a font name such as `NotoSansJP-Regular` and returns the gzip-compressed or plain TrueType data.
 * The Web app loads its font assets (web-pdf-fonts.js); the Obsidian plugin reads them from the plugin.
 * @returns {Promise<{content: Uint8Array, missingGlyphs: boolean}>}
 */
export async function createTreePdf({wires, boxes}, {width, height}, {loadFont}) {
  const pdf = await PDFDocument.create({updateMetadata: false});
  pdf.registerFontkit(fontkit);
  const [shortSide, longSide] = PageSizes.A4;
  const [pageWidth, pageHeight] = width > height ? [longSide, shortSide] : [shortSide, longSide];
  const page = pdf.addPage([pageWidth, pageHeight]);
  const margin = 28.35;
  const scale = Math.min((pageWidth - 2 * margin) / width, (pageHeight - 2 * margin) / height);
  const originX = (pageWidth - width * scale) / 2;
  const originY = (pageHeight + height * scale) / 2;
  const x = offset => originX + offset * scale;
  const y = offset => originY - offset * scale;

  // Edges and node shapes are PDF paths, and labels are actual PDF text.
  for (const wire of wires) {
    page.drawSvgPath(wire.path, {x: originX, y: originY, scale, borderColor: pdfColor(wire.color), borderWidth: wire.width});
  }
  for (const box of boxes) {
    page.drawSvgPath(roundedBox(box.w, box.h, box.radius), {x: x(box.x), y: y(box.y), scale, color: pdfColor(box.color)});
    if (box.task) {
      const {square, fill, border, check} = taskShapes(box.task);
      const at = {x: x(box.task.x), y: y(box.task.y), scale};
      page.drawSvgPath(square, {...at, color: pdfColor(fill), borderColor: pdfColor(border), borderWidth: 1});
      if (check) {
        page.drawSvgPath(check.path, {...at, borderColor: pdfColor(check.color), borderWidth: check.width,
          borderLineCap: LineCapStyle.Round});
      }
    }
  }

  const lines = boxes.flatMap(box => box.lines);
  let missingGlyphs = false;
  if (lines.length) {
    const japanese = await embedFont(pdf, page, loadFont, 'NotoSansJP-Regular');
    const needsEmoji = lines.some(line => line.segments.some(({text}) =>
      emojiPresentation.test(text) || !canDraw(japanese, text.normalize('NFC'))));
    const emoji = needsEmoji ? await embedFont(pdf, page, loadFont, 'NotoEmoji-Regular') : null;
    for (const line of lines) {
      const {runs, missing} = groupText(line.segments, japanese, emoji);
      missingGlyphs ||= missing;
      const size = line.size * scale;
      const color = pdfColor(line.color);
      if (line.background) {
        page.drawRectangle({x: x(line.left), y: y(line.top + line.height),
          width: (line.right - line.left) * scale, height: line.height * scale, color: pdfColor(line.background)});
      }
      for (const run of runs) {
        const naturalWidth = run.font.font.widthOfTextAtSize(run.text, size);
        if (!naturalWidth) continue;
        const horizontalScale = (run.right - run.left) * scale / naturalWidth;
        const weight = line.bold && run.font === japanese;
        page.pushOperators(
          pushGraphicsState(),
          setFillingColor(color),
          setStrokingColor(color),
          setLineWidth(size * 0.035),
          beginText(),
          setFontAndSize(run.font.key, size),
          setTextRenderingMode(weight ? TextRenderingMode.FillAndOutline : TextRenderingMode.Fill),
          setTextMatrix(horizontalScale, 0, line.italic ? 0.21 : 0, 1, x(run.left), y(line.baseline)),
          showText(run.font.font.encodeText(run.text)),
          endText(),
          popGraphicsState()
        );
      }
      const decorate = offset => page.drawLine({start: {x: x(line.left), y: y(offset)},
        end: {x: x(line.right), y: y(offset)}, thickness: scale, color});
      if (line.underline) decorate(line.baseline + 2);
      if (line.strike) decorate(line.baseline - line.size * 0.3);
      if (line.href) addLink(pdf, page, line.href, [x(line.left), y(line.top + line.height), x(line.right), y(line.top)]);
    }
  }

  return {content: await pdf.save(), missingGlyphs};
}
