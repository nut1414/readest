import type { MigakuSettings } from '@/types/settings';

// Migaku 1.33.0.5 uses the status bar for progress and a separate paw for
// tracking. Learning stays orange even when tracked.
export const ink = {
  'migaku-unknown': '#fe467080',
  'migaku-learning': '#ff934580',
  'migaku-tracked': '#c6a5fa',
};
export type MarkName = keyof typeof ink;
export const pawColor = (dark: boolean) => (dark ? '#b272ff' : '#672fc3');

// Four toes and a pad, drawn on a 24-unit square. Shared with the Track button.
export const PAW = [
  'M1 12a2.6 2.8 0 1 0 5.2 0a2.6 2.8 0 1 0-5.2 0',
  'M4.7 5.8a2.7 3 0 1 0 5.4 0a2.7 3 0 1 0-5.4 0',
  'M12 5a2.7 3 0 1 0 5.4 0a2.7 3 0 1 0-5.4 0',
  'M17.8 10.5a2.6 2.8 0 1 0 5.2 0a2.6 2.8 0 1 0-5.2 0',
  'M6 18C6 14 9 10.5 12 10.5S19 14 19 17C19 22 15 19.5 13 20S6 23 6 18Z',
].join(' ');

const svg = (tag: 'g' | 'path') => document.createElementNS('http://www.w3.org/2000/svg', tag);

// Read just the text fragments, never the ruby container. Rejoin adjacent base
// characters on a line, but keep a wrap or a column break as separate strokes.
function wordLines(ranges: Range[], vertical: boolean) {
  const lines: { start: number; end: number; edge: number; size: number }[] = [];
  for (const range of ranges) {
    for (const rect of range.getClientRects()) {
      if (!rect.width || !rect.height) continue;
      const start = vertical ? rect.top : rect.left;
      const end = vertical ? rect.bottom : rect.right;
      const edge = vertical ? rect.left : rect.bottom;
      const size = vertical ? rect.width : rect.height;
      const last = lines.at(-1);
      if (
        last &&
        Math.abs(edge - last.edge) < size * 0.3 &&
        start <= last.end + size &&
        end >= last.start - size
      ) {
        last.start = Math.min(last.start, start);
        last.end = Math.max(last.end, end);
        last.edge = vertical ? Math.min(last.edge, edge) : Math.max(last.edge, edge);
      } else {
        lines.push({ start, end, edge, size });
      }
    }
  }
  return lines;
}

// A passive group in foliate's SVG stays out of the book DOM and annotation
// hit testing. Batch all the strokes of one color into one path.
export function createMarkers(
  doc: Document,
  dark: boolean,
  eink: boolean,
  underline: boolean,
  settings: Pick<MigakuSettings, 'pawSize' | 'lineWeight' | 'learningCheck'> = {},
) {
  const group = svg('g');
  group.setAttribute('aria-hidden', 'true');
  group.setAttribute('pointer-events', 'none');
  group.setAttribute('fill', 'none');
  group.setAttribute('stroke-linecap', 'round');
  const paths = new Map<MarkName, string[]>();
  // WebKit reports unzoomed text rects, as in foliate's Overlayer.
  if (/AppleWebKit/.test(navigator.userAgent) && !/Chrome/.test(navigator.userAgent)) {
    const zoom = Number(getComputedStyle(doc.body).zoom) || 1;
    group.setAttribute('transform', `scale(${zoom})`);
  }
  const pawScale =
    settings.pawSize === 'compact' ? 6 / 9 : settings.pawSize === 'large' || eink ? 1 : 8 / 9;
  const width = settings.lineWeight === 'thin' ? 1 : settings.lineWeight === 'bold' ? 2 : 1.5;
  const mono = dark ? '#fff' : '#000';
  function add(
    ranges: Range[],
    name: MarkName | null,
    tracked: boolean,
    vertical: boolean,
    lineHeight: number,
  ) {
    const check = !tracked && name === 'migaku-learning' && settings.learningCheck !== false;
    if (!underline && !tracked && !check) return;
    const lines = wordLines(ranges, vertical);
    if (!lines.length) return;
    const longest = lines.reduce((a, b) => (a.end - a.start >= b.end - b.start ? a : b));
    for (const line of lines) {
      const { start, end, edge, size } = line;
      const center = (start + end) / 2;
      const inset = Math.min(2, (end - start) * 0.12);
      const direction = vertical ? -1 : 1;
      // The next line can use its entire half of the leading for furigana.
      const gap = Math.max(0, (lineHeight - size) / 2);
      const across = edge + direction * Math.min(1.25, gap / 2);
      const iconSize =
        (tracked || check) && line === longest
          ? (tracked ? pawScale : 8 / 9) *
            Math.min(9, size * 0.42, end - start, Math.max(5, gap + 3))
          : 0;
      // Fit the icon into a break in the line so it needs no extra line height.
      if (iconSize) {
        const icon = svg('path');
        // Tight leading leaves little room before the next line's ruby.
        const offset = edge + direction * Math.max(-0.5, Math.min(2.4, gap - iconSize * 0.45));
        const x = (vertical ? offset : center) - iconSize / 2;
        const y = (vertical ? center : offset) - iconSize / 2;
        if (check) {
          icon.setAttribute('data-migaku-check', '');
          icon.setAttribute('d', 'M3 12l6 6L21 5');
          icon.setAttribute('stroke', eink ? mono : '#ff9345');
          icon.setAttribute('stroke-width', '4');
          icon.setAttribute('stroke-linejoin', 'round');
        } else {
          icon.setAttribute('data-migaku-paw', '');
          icon.setAttribute('d', PAW);
          icon.setAttribute('fill', eink ? mono : pawColor(dark));
        }
        icon.setAttribute('transform', `translate(${x} ${y}) scale(${iconSize / 24})`);
        group.append(icon);
      }
      if (!name || !underline) continue;
      const strokes = paths.get(name) ?? [];
      paths.set(name, strokes);
      const stroke = (from: number, to: number) => {
        if (to <= from) return;
        strokes.push(vertical ? `M${across} ${from}V${to}` : `M${from} ${across}H${to}`);
      };
      if (iconSize) {
        stroke(start + inset, center - iconSize / 2 - 1);
        stroke(center + iconSize / 2 + 1, end - inset);
      } else stroke(start + inset, end - inset);
    }
  }

  function finish() {
    for (const [name, strokes] of paths) {
      const path = svg('path');
      path.setAttribute('stroke', eink ? mono : ink[name]);
      path.setAttribute('stroke-width', String(width));
      if (eink && name !== 'migaku-tracked') {
        path.setAttribute('stroke-dasharray', name === 'migaku-unknown' ? '0.1 3' : '4 3');
      }
      path.setAttribute('d', strokes.join(''));
      group.append(path);
    }
    return group;
  }
  return { add, finish };
}
