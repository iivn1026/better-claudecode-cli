import { cellWidth, clusters, stripAnsi } from '../core/text.mjs';

// SGR mouse coordinates are one-based. Skip the top border and both side gutters.
export function startSelection(lines, layout, point) {
  const right = layout.leftW - 2;
  const bottom = layout.box1H - 1;
  if (point.x < 3 || point.x > right || point.y < 2 || point.y > bottom) return null;
  // ScreenBuffer replaces its array on each paint. Hold the exact frame the user saw.
  return { lines, right, bottom, anchor: point };
}

export function selectChat({ lines, right, bottom, anchor }, point) {
  const end = {
    x: Math.max(3, Math.min(right, point.x)),
    y: Math.max(2, Math.min(bottom, point.y)),
  };
  if (anchor.x === end.x && anchor.y === end.y) return { lines, text: '' };
  const reversed = end.y < anchor.y || (end.y === anchor.y && end.x < anchor.x);
  const [first, last] = reversed ? [end, anchor] : [anchor, end];
  const highlighted = lines.slice();
  const rows = [];
  for (let y = first.y; y <= last.y; y++) {
    const from = y === first.y ? first.x : 3;
    const to = y === last.y ? last.x : right;
    let x = 1;
    let start;
    let text = '';
    for (const glyph of clusters(stripAnsi(lines[y - 1]))) {
      if (x > to) break;
      const width = cellWidth(glyph);
      if (x + width > from && width) {
        start ??= x;
        text += glyph;
      }
      x += width;
    }
    rows.push(text.trimEnd());
    // Paint over the selected cells only, preserving ANSI styles elsewhere.
    if (start) highlighted[y - 1] += '\x1b[' + start + 'G\x1b[0;7m' + text + '\x1b[0m';
  }
  return { lines: highlighted, text: rows.join('\n').trimEnd() };
}
