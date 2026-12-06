import { chunkText } from './protocol';

/**
 * Book text as the analyzer sees it: one segment per run of text nodes that
 * share a block ancestor, with ruby readings (`rt`, `rp`) left out so furigana
 * never reaches the tokenizer or shifts byte offsets.
 */

const INLINE_TAGS = new Set([
  'a',
  'abbr',
  'b',
  'bdi',
  'bdo',
  'big',
  'cite',
  'code',
  'del',
  'dfn',
  'em',
  'font',
  'i',
  'ins',
  'kbd',
  'mark',
  'q',
  'rb',
  'rtc',
  'ruby',
  's',
  'samp',
  'small',
  'span',
  'strike',
  'strong',
  'sub',
  'sup',
  'time',
  'tt',
  'u',
  'var',
]);

const SKIPPED_TAGS = new Set(['rt', 'rp', 'script', 'style', 'noscript', 'template']);

interface Piece {
  node: Text;
  /** UTF-16 offset of this node's first character in the segment text. */
  start: number;
}

export interface Segment {
  block: Element;
  text: string;
  pieces: Piece[];
}

const blockOf = (node: Node): Element | null => {
  let element = node.parentElement;
  while (element && INLINE_TAGS.has(element.localName)) element = element.parentElement;
  return element;
};

const isSkipped = (node: Node) => {
  for (let element = node.parentElement; element; element = element.parentElement) {
    if (SKIPPED_TAGS.has(element.localName)) return true;
  }
  return false;
};

/**
 * WebKit paints `::highlight` marks on ruby base text only when the base sits
 * in an `<rb>`: bare text in a `<ruby>` gets no mark. Wraps such text in an
 * `<rb cfi-skip>`, which renders the same and leaves every CFI unchanged.
 * Word Lens glosses (their own `cfi-skip` ruby) are left alone.
 */
export const wrapRubyBases = (root: Element) => {
  for (const ruby of root.querySelectorAll('ruby:not([cfi-skip])')) {
    for (const node of [...ruby.childNodes]) {
      if (node.nodeType !== Node.TEXT_NODE || !/\S/u.test(node.textContent ?? '')) continue;
      const rb = root.ownerDocument.createElementNS(ruby.namespaceURI, 'rb');
      rb.setAttribute('cfi-skip', '');
      ruby.insertBefore(rb, node);
      rb.append(node);
    }
  }
};

/** Segments of `root` in document order. Whitespace-only segments are dropped. */
export const collectSegments = (root: Element): Segment[] => {
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const segments: Segment[] = [];
  let current: Segment | null = null;
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    if (!node.data || isSkipped(node)) continue;
    const block = blockOf(node);
    if (!block) continue;
    if (!current || current.block !== block) {
      current = { block, text: '', pieces: [] };
      segments.push(current);
    }
    current.pieces.push({ node, start: current.text.length });
    current.text += node.data;
  }
  return segments.filter((segment) => /\S/u.test(segment.text));
};

/** The segment containing `node`, built on its own. */
export const segmentAt = (node: Node): Segment | undefined => {
  const block = node.nodeType === Node.TEXT_NODE ? blockOf(node) : (node as Element);
  return block ? collectSegments(block).find((segment) => segment.block === block) : undefined;
};

/** UTF-16 offset in the segment text of a DOM boundary point, if it lies in a piece. */
export const offsetOf = (segment: Segment, node: Node, offset: number): number | undefined => {
  const piece = segment.pieces.find((p) => p.node === node);
  return piece ? piece.start + offset : undefined;
};

/**
 * DOM ranges covering the segment text between two UTF-16 offsets, one per
 * text node. A word split by ruby gets a range per base character run, so the
 * readings in between are never marked: WebKit paints a range that spans a
 * ruby on its `rt` text instead of the base.
 */
export const rangesFor = (segment: Segment, start: number, end: number): Range[] => {
  const ranges: Range[] = [];
  for (const piece of segment.pieces) {
    const from = Math.max(start, piece.start);
    const to = Math.min(end, piece.start + piece.node.data.length);
    if (from >= to) continue;
    const range = segment.block.ownerDocument.createRange();
    range.setStart(piece.node, from - piece.start);
    range.setEnd(piece.node, to - piece.start);
    ranges.push(range);
  }
  return ranges;
};

/** A piece of a segment small enough for one analyze request. */
export interface SegmentChunk {
  segment: Segment;
  start: number;
  text: string;
}

export const chunksOf = (segment: Segment): SegmentChunk[] =>
  chunkText(segment.text).map(({ start, end }) => ({
    segment,
    start,
    text: segment.text.slice(start, end),
  }));

/**
 * The text to send to `/v1/pages/resolve` for a selection: its paragraph (or
 * the analyzable chunk of it holding the selection) with the selection's UTF-8
 * byte offset and length, so the proxy resolves the word in context. Falls
 * back to the selected word alone when the selection can't be placed.
 */
export const resolveContext = (range: Range | undefined, word: string) => {
  const bytes = (text: string) => new TextEncoder().encode(text).length;
  const alone = { text: word, at: 0, length: bytes(word) };
  if (!range) return alone;
  const segment = segmentAt(range.startContainer);
  if (!segment) return alone;
  const start = offsetOf(segment, range.startContainer, range.startOffset);
  const end = offsetOf(segment, range.endContainer, range.endOffset);
  if (start === undefined || end === undefined || end <= start) return alone;
  const chunk = chunksOf(segment).find((c) => start >= c.start && end <= c.start + c.text.length);
  if (!chunk) return alone;
  return {
    text: chunk.text,
    at: bytes(chunk.text.slice(0, start - chunk.start)),
    length: bytes(chunk.text.slice(start - chunk.start, end - chunk.start)),
  };
};
