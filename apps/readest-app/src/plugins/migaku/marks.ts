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
import { createMarkers, ink, type MarkName } from './marker';
import { registerMigakuWords } from './taps';
import { chunksOf, collectSegments, rangesFor, type SegmentChunk } from './text';

/**
 * Draws status bars and paws on foliate's overlay. CSS Custom Highlights
 * provide background tints and a fallback for readers without an overlay.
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
  markers?: SVGElement;
  paintChunks: SegmentChunk[];
}

type HighlightWindow = Window & {
  Highlight?: new (...ranges: Range[]) => unknown;
  CSS?: { highlights?: Map<string, unknown> };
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
::highlight(migaku-unknown) { background-color: #fe467022; }
::highlight(migaku-learning) { background-color: #ff93452b; }
::highlight(migaku-tracked) { background-color: #c6a5fa38; }`;
  }
  const weight = settings.lineWeight === 'bold' ? 2 : settings.lineWeight === 'thin' ? 1 : 1.5;
  const bar = (color: string) =>
    `text-decoration: underline solid ${color} ${weight}px; text-underline-offset: 0.16em;`;
  return `${root}
::highlight(migaku-unknown) { ${bar(ink['migaku-unknown'])} }
::highlight(migaku-learning) { ${bar(ink['migaku-learning'])} }
::highlight(migaku-tracked) { ${bar(ink['migaku-tracked'])} }`;
};

/** UTF-16 ranges in `text` of the marked spans, grouped by highlight name. */
export const markedRanges = (
  text: string,
  spans: readonly Span[],
  settings: Pick<MigakuSettings, 'trackedOnly' | 'showUnknown' | 'showLearning' | 'pawSize'> = {},
) => {
  const marked = spans.filter(([, , flags]) => {
    const tracked = !!(flags & TRACKED_FLAG);
    if (settings.trackedOnly && !tracked) return false;
    if (tracked && settings.pawSize !== 'off') return true;
    const status = flags % 8;
    return (
      (status === WordState.Unknown && settings.showUnknown !== false) ||
      (status === WordState.Learning && settings.showLearning !== false)
    );
  });
  const offsets = byteOffsetsToUtf16(
    text,
    marked.flatMap(([start, length]) => [start, start + length]),
  );
  return marked.map(([, , flags], i) => {
    const tracked = !!(flags & TRACKED_FLAG);
    const status = flags % 8;
    let name: MarkName | null = null;
    if (status === WordState.Unknown && settings.showUnknown !== false)
      name = tracked ? 'migaku-tracked' : 'migaku-unknown';
    if (status === WordState.Learning && settings.showLearning !== false) name = 'migaku-learning';
    return {
      start: offsets[2 * i]!,
      end: offsets[2 * i + 1]!,
      name,
      tracked: tracked && settings.pawSize !== 'off',
    };
  });
};

const hasPageMarks = (settings: MigakuSettings) =>
  isMigakuReady(settings) &&
  settings.showMarks &&
  (settings.showUnknown !== false || settings.showLearning !== false || settings.pawSize !== 'off');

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
    private readonly getOverlay?: (doc: Document) => SVGSVGElement | undefined,
    private readonly dark = false,
  ) {}

  /** Paints what is cached for the visible section and fetches what is missing. */
  refresh() {
    if (this.disposed) return;
    const settings = getMigakuSettings();
    const range = this.getRange();
    const doc = range?.startContainer.ownerDocument;
    if (!hasPageMarks(settings)) {
      this.queue = [];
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
    if (first < 0) {
      this.queue = [];
      this.docs.get(doc)!.paintChunks = [];
      this.paint(doc);
      return;
    }
    const visible = chunks.slice(first, last + 1);
    const ahead: SegmentChunk[] = [];
    let bytes = 0;
    for (const chunk of settings.preload === false ? [] : chunks.slice(last + 1)) {
      bytes += utf8Length(chunk.text);
      if (bytes > LOOKAHEAD_BYTES) break;
      ahead.push(chunk);
    }
    const unique = (list: SegmentChunk[]) => [...new Set(list.filter(stale).map((c) => c.text))];
    // Limit geometry reads to this page and its lookahead, even after the
    // entire chapter has entered the analysis cache.
    this.docs.get(doc)!.paintChunks = [...visible, ...ahead];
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
      oldState.markers?.remove();
      this.docs.delete(old);
    }
    let state = this.docs.get(doc);
    if (!state) {
      const observer = new MutationObserver(() => {
        const current = this.docs.get(doc);
        if (current) current.chunks = null;
        registerMigakuWords(doc, []);
      });
      observer.observe(doc.body, { childList: true, subtree: true, characterData: true });
      state = { chunks: null, observer, paintChunks: [] };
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
    if (!state) return;
    const settings = getMigakuSettings();
    if (!hasPageMarks(settings)) return this.clear();
    // The text may have been replaced while a page request was in flight.
    if (!state.chunks) return this.refresh();
    const eink = this.isEink();
    const overlay = this.getOverlay?.(doc);
    const underline = !registry || !win?.Highlight || eink || settings.markStyle !== 'highlight';
    const markers = overlay && createMarkers(doc, this.dark, eink, underline, settings);
    const groups = new Map<string, Range[]>(HIGHLIGHTS.map((name) => [name, []]));
    const words: Range[][] = [];
    for (const chunk of state.paintChunks) {
      const entry = this.cache.get(chunk.text);
      if (!entry) continue;
      const style = getComputedStyle(chunk.segment.block);
      const vertical = style.writingMode.startsWith('vertical');
      const lineHeight = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.2;
      for (const mark of markedRanges(chunk.text, entry.spans, settings)) {
        const ranges = rangesFor(chunk.segment, chunk.start + mark.start, chunk.start + mark.end);
        if (settings.tapLookup && (overlay || (mark.name && registry && win?.Highlight)))
          words.push(ranges);
        markers?.add(ranges, mark.name, mark.tracked, vertical, lineHeight);
        if (mark.name && (!overlay || !underline)) groups.get(mark.name)!.push(...ranges);
      }
    }
    registerMigakuWords(doc, words);
    state.markers?.remove();
    if (markers && overlay) {
      state.markers = markers.finish();
      overlay.append(state.markers);
    }
    if (registry && win?.Highlight) {
      for (const [name, ranges] of groups) {
        if (ranges.length) registry.set(name, new win.Highlight(...ranges));
        else registry.delete(name);
      }
    }
    // Unloaded sections lose their window; let them go.
    for (const old of this.painted) if (!old.defaultView) this.painted.delete(old);
    this.painted.add(doc);
  }

  private clear() {
    for (const doc of this.painted) {
      registerMigakuWords(doc, []);
      this.docs.get(doc)?.markers?.remove();
      const registry = (doc.defaultView as HighlightWindow | null)?.CSS?.highlights;
      HIGHLIGHTS.forEach((name) => registry?.delete(name));
    }
    this.painted.clear();
  }
}
