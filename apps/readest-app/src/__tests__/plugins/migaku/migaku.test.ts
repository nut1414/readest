import { describe, expect, it } from 'vitest';
import {
  byteOffsetsToUtf16,
  chunkText,
  packTexts,
  parseSpans,
  splitSpans,
  utf8Length,
} from '@/plugins/migaku/protocol';
import { markedRanges } from '@/plugins/migaku/marks';
import { collectSegments, rangesFor, resolveContext, wrapRubyBases } from '@/plugins/migaku/text';

describe('parseSpans', () => {
  it('reads rows and the done marker', () => {
    expect(parseSpans('[0,3,0]\n[3,6,9]\n{"done":true}\n', 9)).toEqual([
      [0, 3, 0],
      [3, 6, 9],
    ]);
  });

  it('rejects truncated, overlapping, out-of-range and unknown-flag responses', () => {
    expect(parseSpans('[0,3,0]\n', 9)).toBeNull();
    expect(parseSpans('[0,3,0]\n{"done":true}', 9)).toBeNull();
    expect(parseSpans('[0,6,0]\n[3,3,0]\n{"done":true}\n', 9)).toBeNull();
    expect(parseSpans('[6,6,0]\n{"done":true}\n', 9)).toBeNull();
    expect(parseSpans('[0,3,6]\n{"done":true}\n', 9)).toBeNull();
    expect(parseSpans('{"done":true}\n[0,3,0]\n', 9)).toBeNull();
  });
});

describe('UTF-8 offsets', () => {
  it('maps byte offsets of mixed-width text to UTF-16 offsets', () => {
    const text = 'a食べ𠮷る';
    // a=1 byte, 食=3, べ=3, 𠮷=4 (surrogate pair), る=3
    expect(byteOffsetsToUtf16(text, [0, 1, 4, 7, 11, 14])).toEqual([0, 1, 2, 3, 5, 6]);
  });

  it('chunks long text at sentence ends within the byte limit', () => {
    const text = 'あいう。えお。かきくけこ';
    const chunks = chunkText(text, 15);
    expect(chunks.map((c) => text.slice(c.start, c.end))).toEqual([
      'あいう。',
      'えお。',
      'かきくけこ',
    ]);
    for (const c of chunks) expect(utf8Length(text.slice(c.start, c.end))).toBeLessThanOrEqual(15);
  });

  it('packs texts with newlines and splits spans back per text', () => {
    const [batch, ...rest] = packTexts(['猫が', '犬'], 100);
    expect(rest).toEqual([]);
    expect(batch!.body).toBe('猫が\n犬');
    const split = splitSpans(
      [
        [0, 3, 0],
        [3, 3, 2],
        [7, 3, 1],
      ],
      batch!.parts,
    );
    expect(split.get('猫が')).toEqual([
      [0, 3, 0],
      [3, 3, 2],
    ]);
    expect(split.get('犬')).toEqual([[0, 3, 1]]);
  });
});

describe('markedRanges', () => {
  it('marks only unknown and learning words, plus tracked ones', () => {
    const text = '猫が犬を見た';
    const ranges = markedRanges(text, [
      [0, 3, 0],
      [3, 3, 2],
      [6, 3, 9],
      [12, 6, 3],
    ]);
    expect(ranges).toEqual([
      { start: 0, end: 1, names: ['migaku-unknown'] },
      { start: 2, end: 3, names: ['migaku-learning', 'migaku-tracked'] },
    ]);
  });
});

describe('book text', () => {
  const html = `<body><p>私は<ruby>漢<rt>かん</rt>字<rt>じ</rt></ruby>を<em>読む</em>。</p><p>次</p></body>`;

  it('leaves ruby readings out and maps offsets back to DOM ranges', () => {
    document.body.innerHTML = html;
    const segments = collectSegments(document.body);
    expect(segments.map((s) => s.text)).toEqual(['私は漢字を読む。', '次']);
    expect(rangesFor(segments[0]!, 2, 4).map(String)).toEqual(['漢', '字']);
    expect(rangesFor(segments[0]!, 5, 7).map(String)).toEqual(['読む']);
  });

  it('wraps bare ruby base text in a cfi-skip rb, leaving Word Lens ruby alone', () => {
    document.body.innerHTML = `${html}<p><ruby class="wl-gloss" cfi-skip="">猫<rt>cat</rt></ruby></p>`;
    wrapRubyBases(document.body);
    expect(document.querySelector('p')!.innerHTML).toBe(
      '私は<ruby><rb cfi-skip="">漢</rb><rt>かん</rt><rb cfi-skip="">字</rb><rt>じ</rt></ruby>を<em>読む</em>。',
    );
    expect(document.querySelector('.wl-gloss')!.innerHTML).toBe('猫<rt>cat</rt>');
    expect(collectSegments(document.body)[0]!.text).toBe('私は漢字を読む。');
  });

  it('sends the paragraph and byte offset of a selection to resolve', () => {
    document.body.innerHTML = html;
    const em = document.querySelector('em')!.firstChild!;
    const range = document.createRange();
    range.setStart(em, 0);
    range.setEnd(em, 2);
    expect(resolveContext(range, '読む')).toEqual({ text: '私は漢字を読む。', at: 15, length: 6 });
    expect(resolveContext(undefined, '読む')).toEqual({ text: '読む', at: 0, length: 6 });
  });
});
