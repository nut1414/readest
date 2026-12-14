import { getCaretPointFromPoint } from '@/utils/sel';

// Index only the painted text runs. Keep the separate ruby bases together
// without inserting spans into the book or changing its selection.
const pages = new WeakMap<Document, Map<Node, Range[][]>>();

export function registerMigakuWords(doc: Document, words: Range[][]) {
  pages.delete(doc);
  if (!words.length) return;
  const index = new Map<Node, Range[][]>();
  for (const runs of words) {
    for (const { startContainer } of runs) {
      const entries = index.get(startContainer) ?? [];
      entries.push(runs);
      index.set(startContainer, entries);
    }
  }
  pages.set(doc, index);
}

export function migakuWordAt(doc: Document, x: number, y: number) {
  const index = pages.get(doc);
  if (!index) return null;
  const point = getCaretPointFromPoint(doc, x, y);
  if (!point) return null;
  for (const runs of index.get(point.node) ?? []) {
    const run = runs.find(
      (r) =>
        r.startContainer === point.node &&
        point.offset >= r.startOffset &&
        point.offset <= r.endOffset,
    );
    // Carets can snap to the nearest letter even in the page margin.
    if (
      !run ||
      !Array.from(run.getClientRects()).some(
        (r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom,
      )
    )
      continue;
    const range = runs[0]!.cloneRange();
    const last = runs.at(-1)!;
    range.setEnd(last.endContainer, last.endOffset);
    return { range, word: runs.map((r) => r.toString()).join('') };
  }
  return null;
}
