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
    // Links keep their underline in the PDF and PNG; Obsidian's tags, shown in the tag color, have none.
    const underline = Boolean(parent.closest('.tp-link'));
    // An external link opens from the PDF too: its address as the browser normalized it (ASCII, percent-encoded).
    // Internal links have no address outside the app.
    const href = parent.closest('a.tp-link[data-link-kind=external]')?.href ?? null;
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
          font, size, bold, italic, color, background, underline, strike, href, segments: []};
        lines.push(line);
      }
      line.left = Math.min(line.left, left);
      line.right = Math.max(line.right, right);
      line.segments.push({text: segment, left, right});
    }
  }
  return lines;
}

// A task's checkbox as the tree shows it: where it is, whether it is checked, and its accent color (the fill of a
// checked box). The PDF and PNG draw it themselves (drawTask), as a native control has no text to measure.
function measureTask(label, stageRect, zoom) {
  const checkbox = label.querySelector(':scope > .node-task');
  if (!checkbox) return null;
  const rect = checkbox.getBoundingClientRect();
  if (!rect.width) return null;
  const accent = getComputedStyle(checkbox).accentColor;
  return {x: (rect.left - stageRect.left) / zoom, y: (rect.top - stageRect.top) / zoom,
    size: Math.min(rect.width, rect.height) / zoom, checked: checkbox.checked,
    color: accent === 'auto' ? getComputedStyle(label).color : accent};
}

/**
 * The checkbox of a task as paths in its own box (0 to size), shared by the PDF and the PNG: a rounded square, white
 * with a grey border, or filled with the accent color and a white check mark when checked.
 * @param {{size: number, checked: boolean, color: string}} task
 */
export function taskShapes({size, checked, color}) {
  const radius = size * .2, inset = .5;
  const square = `M ${radius} ${inset} H ${size - radius} Q ${size - inset} ${inset} ${size - inset} ${radius}
    V ${size - radius} Q ${size - inset} ${size - inset} ${size - radius} ${size - inset}
    H ${radius} Q ${inset} ${size - inset} ${inset} ${size - radius} V ${radius} Q ${inset} ${inset} ${radius} ${inset} Z`;
  return checked
    ? {square, fill: color, border: color,
      check: {path: `M ${size * .22} ${size * .52} L ${size * .42} ${size * .72} L ${size * .78} ${size * .3}`,
        color: '#fff', width: size * .13}}
    : {square, fill: '#fff', border: '#767676', check: null};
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
      task: label && !label.hidden ? measureTask(label, stageRect, zoom) : null,
      lines: label ? measureLabel(label, stageRect, zoom, metrics, range, segmenter) : []};
  });
  return {wires, boxes};
}
