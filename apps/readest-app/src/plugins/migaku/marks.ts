import type { MigakuSettings } from '@/types/settings';
import { analyzeText, getMigakuSettings, isMigakuReady } from './client';
import {
  byteOffsetsToUtf16,
  packTexts,
  splitSpans,
  TRACKED_FLAG,
  utf8Length,
  WordState,
  type Span,
} from './protocol';
import { chunksOf, collectSegments, rangesFor, type SegmentChunk } from './text';

/**
 * Draws Migaku word status on the visible section with the CSS Custom
 * Highlight API, so the book's DOM, layout and selection stay untouched.
 *
 * Text is analyzed per block (paragraph) and cached by its text, which keeps
 * marks across page turns and relayouts. Each refresh asks for the blocks on
 * screen first, then a lookahead of the blocks that follow.
 */

const HIGHLIGHTS = ['migaku-unknown', 'migaku-learning', 'migaku-tracked'] as const;
const STYLE_ID = 'readest-migaku-marks';
const LOOKAHEAD_BYTES = 8192;
const CACHE_TTL_MS = 10 * 60_000;
const CACHE_LIMIT = 4000;

interface CacheEntry {
  spans: Span[];
  at: number;
}

interface DocState {
  chunks: SegmentChunk[] | null;
  observer: MutationObserver;
}

type HighlightWindow = Window & {
  Highlight?: new (...ranges: Range[]) => unknown;
  CSS?: { highlights?: Map<string, unknown> };
};

// Migaku's own status colors (browser extension 1.33): a solid bar under the
// word, red for unknown, orange for learning, lavender for tracked unknown.
const MIGAKU = {
  unknown: 'rgba(254,70,112,0.5)', // #fe467080
  learning: 'rgba(255,147,69,0.5)', // #ff934580
  tracked: '#c6a5fa',
};

export const marksStyle = (settings: MigakuSettings, eink: boolean): string => {
  // Vertical text keeps its right side for furigana; marks go on the left.
  const root = ':root { text-underline-position: left; }';
  if (eink) {
    // No color on e-ink, so the line style tells the states apart.
    return `${root}
::highlight(migaku-unknown) { text-decoration: underline dotted currentColor 2px; text-underline-offset: 0.2em; }
::highlight(migaku-learning) { text-decoration: underline double currentColor 1px; text-underline-offset: 0.2em; }
::highlight(migaku-tracked) { text-decoration: underline solid currentColor 2px; text-underline-offset: 0.2em; }`;
  }
  if (settings.markStyle === 'highlight') {
    return `${root}
::highlight(migaku-unknown) { background-color: rgba(254,70,112,0.25); }
::highlight(migaku-learning) { background-color: rgba(255,147,69,0.3); }
::highlight(migaku-tracked) { background-color: rgba(198,165,250,0.45); }`;
  }
  const bar = (color: string) =>
    `text-decoration: underline solid ${color} 2px; text-underline-offset: 0.25em;`;
  return `${root}
::highlight(migaku-unknown) { ${bar(MIGAKU.unknown)} }
::highlight(migaku-learning) { ${bar(MIGAKU.learning)} }
::highlight(migaku-tracked) { ${bar(MIGAKU.tracked)} }`;
};

/** UTF-16 ranges in `text` of the marked spans, grouped by highlight name. */
export const markedRanges = (text: string, spans: readonly Span[]) => {
  const marked = spans.filter(([, , flags]) => flags % 8 <= WordState.Learning);
  const offsets = byteOffsetsToUtf16(
    text,
    marked.flatMap(([start, length]) => [start, start + length]),
  );
  return marked.map(([, , flags], i) => ({
    start: offsets[2 * i]!,
    end: offsets[2 * i + 1]!,
    // As in Migaku, tracking recolors an unknown word; a learning one stays orange.
    names: [
      flags % 8 === WordState.Learning
        ? 'migaku-learning'
        : flags & TRACKED_FLAG
          ? 'migaku-tracked'
          : 'migaku-unknown',
    ],
  }));
};

export class MigakuMarks {
  private cache = new Map<string, CacheEntry>();
  private inflight = new Set<string>();
  private queue: ReturnType<typeof packTexts> = [];
  private pumping = false;
  private docs = new Map<Document, DocState>();
  private painted = new Set<Document>();
  private reportedError = '';
  private disposed = false;
  // Bumped on invalidate, so answers to requests sent before it are dropped.
  private generation = 0;

  constructor(
    private readonly getRange: () => Range | null | undefined,
    private readonly isEink: () => boolean,
    private readonly onError: (message: string) => void,
  ) {}

  /** Paints what is cached for the visible section and fetches what is missing. */
  refresh() {
    if (this.disposed) return;
    const settings = getMigakuSettings();
    const range = this.getRange();
    const doc = range?.startContainer.ownerDocument;
    if (!isMigakuReady(settings) || !settings.showMarks) {
      this.clear();
      return;
    }
    if (!range || !doc?.body) return;
    const chunks = this.chunksFor(doc, settings);
    const now = Date.now();
    const stale = (chunk: SegmentChunk) => {
      const entry = this.cache.get(chunk.text);
      return (!entry || now - entry.at > CACHE_TTL_MS) && !this.inflight.has(chunk.text);
    };

    let first = -1;
    let last = -1;
    chunks.forEach((chunk, i) => {
      if (range.intersectsNode(chunk.segment.block)) {
        if (first < 0) first = i;
        last = i;
      }
    });
    if (first < 0) return;
    const visible = chunks.slice(first, last + 1);
    const ahead: SegmentChunk[] = [];
    let bytes = 0;
    for (const chunk of chunks.slice(last + 1)) {
      bytes += utf8Length(chunk.text);
      if (bytes > LOOKAHEAD_BYTES) break;
      ahead.push(chunk);
    }
    const unique = (list: SegmentChunk[]) => [...new Set(list.filter(stale).map((c) => c.text))];
    this.queue = [...packTexts(unique(visible)), ...packTexts(unique(ahead))];
    this.paint(doc);
    void this.pump();
  }

  /** Drops cached status, e.g. after a word's status changed, and fetches again. */
  invalidate() {
    this.generation++;
    this.cache.clear();
    this.inflight.clear();
    this.refresh();
  }

  dispose() {
    this.disposed = true;
    this.queue = [];
    this.clear();
    for (const [doc, state] of this.docs) {
      state.observer.disconnect();
      doc.getElementById(STYLE_ID)?.remove();
    }
    this.docs.clear();
  }

  private chunksFor(doc: Document, settings: MigakuSettings): SegmentChunk[] {
    // Unloaded sections lose their window; let them go.
    for (const [old, oldState] of this.docs) {
      if (old.defaultView) continue;
      oldState.observer.disconnect();
      this.docs.delete(old);
    }
    let state = this.docs.get(doc);
    if (!state) {
      const observer = new MutationObserver(() => {
        const current = this.docs.get(doc);
        if (current) current.chunks = null;
      });
      observer.observe(doc.body, { childList: true, subtree: true, characterData: true });
      state = { chunks: null, observer };
      this.docs.set(doc, state);
    }
    let style = doc.getElementById(STYLE_ID);
    if (!style) {
      style = doc.createElement('style');
      style.id = STYLE_ID;
      (doc.head ?? doc.documentElement).append(style);
    }
    const css = marksStyle(settings, this.isEink());
    if (style.textContent !== css) style.textContent = css;
    if (!state.chunks) {
      state.chunks = collectSegments(doc.body).flatMap(chunksOf);
    }
    return state.chunks;
  }

  private async pump() {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.queue.length && !this.disposed) {
        const batch = this.queue.shift()!;
        const texts = batch.parts.map((p) => p.text);
        const generation = this.generation;
        texts.forEach((t) => this.inflight.add(t));
        try {
          const spans = await analyzeText(getMigakuSettings(), batch.body);
          if (generation !== this.generation) continue;
          const at = Date.now();
          for (const [text, own] of splitSpans(spans, batch.parts)) {
            this.cache.delete(text);
            this.cache.set(text, { spans: own, at });
          }
          // Map order is insertion order: drop the oldest entries past the cap.
          for (const key of this.cache.keys()) {
            if (this.cache.size <= CACHE_LIMIT) break;
            this.cache.delete(key);
          }
          this.reportedError = '';
        } catch (error) {
          if (generation !== this.generation) continue;
          this.queue = [];
          const message = error instanceof Error ? error.message : String(error);
          if (message !== this.reportedError) {
            this.reportedError = message;
            this.onError(message);
          }
        } finally {
          if (generation === this.generation) texts.forEach((t) => this.inflight.delete(t));
        }
        const doc = this.getRange()?.startContainer.ownerDocument;
        if (doc && !this.disposed) this.paint(doc);
      }
    } finally {
      this.pumping = false;
    }
  }

  private paint(doc: Document) {
    const win = doc.defaultView as HighlightWindow | null;
    const registry = win?.CSS?.highlights;
    const state = this.docs.get(doc);
    if (!win?.Highlight || !registry || !state) return;
    const chunks = this.chunksFor(doc, getMigakuSettings());
    const groups = new Map<string, Range[]>(HIGHLIGHTS.map((name) => [name, []]));
    for (const chunk of chunks) {
      const entry = this.cache.get(chunk.text);
      if (!entry) continue;
      for (const mark of markedRanges(chunk.text, entry.spans)) {
        const ranges = rangesFor(chunk.segment, chunk.start + mark.start, chunk.start + mark.end);
        mark.names.forEach((name) => groups.get(name)!.push(...ranges));
      }
    }
    for (const [name, ranges] of groups) registry.set(name, new win.Highlight(...ranges));
    // Unloaded sections lose their window; let them go.
    for (const old of this.painted) if (!old.defaultView) this.painted.delete(old);
    this.painted.add(doc);
  }

  private clear() {
    for (const doc of this.painted) {
      const registry = (doc.defaultView as HighlightWindow | null)?.CSS?.highlights;
      HIGHLIGHTS.forEach((name) => registry?.delete(name));
    }
    this.painted.clear();
  }
}
