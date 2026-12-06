/**
 * Wire format of the Migaku proxy's page API (see nut1414/migaku-proxy).
 *
 * `POST /v1/pages/analyze` takes up to 8 KiB of UTF-8 text and answers with
 * NDJSON rows `[startByte,byteLength,flags]` followed by `{"done":true}`.
 * The low three bits of `flags` are the word state; bit 3 marks a tracked word.
 */

export const PAGE_LIMIT_BYTES = 8192;
export const RESPONSE_LIMIT_BYTES = 65536;

export const enum WordState {
  Unknown = 0,
  Learning = 1,
  Known = 2,
  Ignored = 3,
  Unresolved = 4,
  Ambiguous = 5,
}

export const TRACKED_FLAG = 8;

/** One analyzed word: UTF-8 byte offset and length in the request body, and its flags. */
export type Span = [start: number, length: number, flags: number];

export type MigakuStatus = 'UNKNOWN' | 'LEARNING' | 'KNOWN' | 'IGNORED';

export interface MigakuWord {
  language: string;
  term: string;
  secondary: string;
  partOfSpeech: string;
  status: MigakuStatus;
  tracked: boolean;
}

const STATUSES: readonly string[] = ['UNKNOWN', 'LEARNING', 'KNOWN', 'IGNORED'];

export const isMigakuWord = (value: unknown): value is MigakuWord => {
  if (!value || typeof value !== 'object') return false;
  const word = value as Record<string, unknown>;
  return (
    typeof word['status'] === 'string' &&
    STATUSES.includes(word['status']) &&
    typeof word['language'] === 'string' &&
    typeof word['term'] === 'string' &&
    typeof word['secondary'] === 'string' &&
    typeof word['partOfSpeech'] === 'string' &&
    typeof word['tracked'] === 'boolean'
  );
};

const validFlags = (flags: number) => flags <= 5 || (flags >= 8 && flags <= 11);

/**
 * Parses an analyze response for a body of `size` bytes. Returns null for any
 * malformed, overlapping, out-of-range or truncated response, so a partial
 * answer never paints marks in the wrong place.
 */
export const parseSpans = (body: string, size: number): Span[] | null => {
  if (body.length > RESPONSE_LIMIT_BYTES || !body.endsWith('\n')) return null;
  const lines = body.slice(0, -1).split('\n');
  if (lines.pop() !== '{"done":true}') return null;
  const spans: Span[] = [];
  let previousEnd = 0;
  for (const line of lines) {
    const match = /^\[(\d+),(\d+),(\d+)\]$/u.exec(line);
    if (!match) return null;
    const start = Number(match[1]);
    const length = Number(match[2]);
    const flags = Number(match[3]);
    if (start < previousEnd || length < 1 || start + length > size || !validFlags(flags)) {
      return null;
    }
    spans.push([start, length, flags]);
    previousEnd = start + length;
  }
  return spans;
};

const encoder = new TextEncoder();

export const utf8Length = (text: string): number => encoder.encode(text).length;

const codePointBytes = (codePoint: number) =>
  codePoint < 0x80 ? 1 : codePoint < 0x800 ? 2 : codePoint < 0x10000 ? 3 : 4;

/**
 * Converts ascending UTF-8 byte offsets in `text` to UTF-16 string offsets.
 * An offset inside a multi-byte character maps to that character's start.
 */
export const byteOffsetsToUtf16 = (text: string, byteOffsets: readonly number[]): number[] => {
  const result: number[] = [];
  let bytes = 0;
  let index = 0;
  for (const target of byteOffsets) {
    while (index < text.length) {
      const codePoint = text.codePointAt(index)!;
      const size = codePointBytes(codePoint);
      if (bytes + size > target) break;
      bytes += size;
      index += codePoint > 0xffff ? 2 : 1;
    }
    result.push(index);
  }
  return result;
};

/** A piece of text to analyze, and where it sits in its source string (UTF-16). */
export interface TextChunk {
  start: number;
  end: number;
}

/**
 * Splits `text` into chunks of at most `limit` UTF-8 bytes, cutting after
 * sentence punctuation where possible and between characters otherwise.
 */
export const chunkText = (text: string, limit = PAGE_LIMIT_BYTES): TextChunk[] => {
  if (utf8Length(text) <= limit) return [{ start: 0, end: text.length }];
  const chunks: TextChunk[] = [];
  let start = 0;
  let bytes = 0;
  let lastBreak = -1;
  let bytesAtBreak = 0;
  let index = 0;
  while (index < text.length) {
    const codePoint = text.codePointAt(index)!;
    const width = codePoint > 0xffff ? 2 : 1;
    const size = codePointBytes(codePoint);
    if (bytes + size > limit) {
      const cut = lastBreak > start ? lastBreak : index;
      chunks.push({ start, end: cut });
      bytes = cut === index ? 0 : bytes - bytesAtBreak;
      start = cut;
      lastBreak = -1;
      continue;
    }
    bytes += size;
    index += width;
    if ('。！？!?.\n'.includes(String.fromCodePoint(codePoint))) {
      lastBreak = index;
      bytesAtBreak = bytes;
    }
  }
  if (start < text.length) chunks.push({ start, end: text.length });
  return chunks;
};

/**
 * Packs texts into request bodies joined by newlines, each at most `limit`
 * bytes. Every text must already fit the limit on its own.
 */
export const packTexts = (texts: readonly string[], limit = PAGE_LIMIT_BYTES) => {
  const batches: { body: string; parts: { text: string; byteStart: number }[] }[] = [];
  let current: (typeof batches)[number] | null = null;
  let size = 0;
  for (const text of texts) {
    const bytes = utf8Length(text);
    if (current && size + 1 + bytes <= limit) {
      current.parts.push({ text, byteStart: size + 1 });
      current.body += '\n' + text;
      size += 1 + bytes;
    } else {
      current = { body: text, parts: [{ text, byteStart: 0 }] };
      batches.push(current);
      size = bytes;
    }
  }
  return batches;
};

/** Splits spans of a packed body back onto its parts, rebased to each part's start. */
export const splitSpans = (
  spans: readonly Span[],
  parts: readonly { text: string; byteStart: number }[],
): Map<string, Span[]> => {
  const result = new Map<string, Span[]>();
  for (const part of parts) {
    const end = part.byteStart + utf8Length(part.text);
    result.set(
      part.text,
      spans
        .filter(([start, length]) => start >= part.byteStart && start + length <= end)
        .map(([start, length, flags]) => [start - part.byteStart, length, flags]),
    );
  }
  return result;
};
