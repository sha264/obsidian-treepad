function measureLabel(label, stageRect, zoom, metrics, range, segmenter) {
  const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
  const lines = [];
  for (let textNode = walker.nextNode(); textNode; textNode = walker.nextNode()) {
    const parent = textNode.parentElement;
    const style = getComputedStyle(parent);
    const size = parseFloat(style.fontSize);
    const bold = Number(style.fontWeight) >= 600;
    const italic = style.fontStyle !== 'normal';
    const color = style.color;
    const background = style.backgroundColor === 'rgba(0, 0, 0, 0)' ? null : style.backgroundColor;
    const underline = Boolean(parent.closest('a'));
    const strike = Boolean(parent.closest('del'));
    const font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    metrics.font = font;
    const {fontBoundingBoxAscent, fontBoundingBoxDescent} = metrics.measureText('あ');
    const baselineOffset = (fontBoundingBoxAscent - fontBoundingBoxDescent) / 2;
    let line;
    for (const {segment, index} of segmenter.segment(textNode.data)) {
      range.setStart(textNode, index);
      range.setEnd(textNode, index + segment.length);
      const rect = range.getBoundingClientRect();
      if (!rect.width) continue;
      const left = (rect.left - stageRect.left) / zoom;
      const right = (rect.right - stageRect.left) / zoom;
      const top = (rect.top - stageRect.top) / zoom;
      if (!line || Math.abs(line.top - top) > 1) {
        const height = rect.height / zoom;
        line = {left, right, top, height, baseline: top + height / 2 + baselineOffset,
          font, size, bold, italic, color, background, underline, strike, segments: []};
        lines.push(line);
      }
      line.left = Math.min(line.left, left);
      line.right = Math.max(line.right, right);
      line.segments.push({text: segment, left, right});
    }
  }
  return lines;
}

export function measureTreeForExport(stage, nodes, zoom) {
  const metrics = document.createElement('canvas').getContext('2d');
  if (!metrics) throw new Error('Text metrics are unavailable');
  const range = document.createRange();
  const segmenter = new Intl.Segmenter();
  const stageRect = stage.getBoundingClientRect();
  const wires = Array.from(stage.querySelectorAll('.wires path'), wire => ({
    path: wire.getAttribute('d'),
    color: wire.getAttribute('stroke'),
    width: Number(wire.getAttribute('stroke-width'))
  }));
  const boxes = nodes.map(({element, x, y, w, h, source}) => {
    const label = element.querySelector('.label');
    return {x, y, w, h, radius: source.type === 'virtual' && (!label || label.hidden) ? 4 : 6,
      color: getComputedStyle(element).getPropertyValue('--node-background').trim(),
      lines: label ? measureLabel(label, stageRect, zoom, metrics, range, segmenter) : []};
  });
  return {wires, boxes};
}
