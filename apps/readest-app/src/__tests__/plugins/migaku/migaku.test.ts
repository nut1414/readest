import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  byteOffsetsToUtf16,
  chunkText,
  packTexts,
  parseSpans,
  splitSpans,
  utf8Length,
  type MigakuWord,
} from '@/plugins/migaku/protocol';
import { markedRanges } from '@/plugins/migaku/marks';
import { fetch as tauriFetch } from '@tauri-apps/plugin-http';
import {
  DEFAULT_MIGAKU_SETTINGS,
  keyManagementUrl,
  testConnection,
  updateWord,
} from '@/plugins/migaku/client';
import { migakuTransformer } from '@/services/transformers/migaku';
import { useSettingsStore } from '@/store/settingsStore';
import type { SystemSettings } from '@/types/settings';
import type { TransformContext } from '@/services/transformers/types';

vi.mock('@tauri-apps/plugin-http', () => ({ fetch: vi.fn() }));
vi.mock('@/services/environment', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isTauriAppPlatform: () => true,
}));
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
  it('keeps tracking independent of the word color', () => {
    const text = '猫が犬を見た';
    const ranges = markedRanges(text, [
      [0, 3, 0],
      [3, 3, 2],
      [6, 3, 9],
      [9, 3, 8],
      [12, 6, 3],
    ]);
    expect(ranges).toEqual([
      { start: 0, end: 1, name: 'migaku-unknown', tracked: false },
      { start: 2, end: 3, name: 'migaku-learning', tracked: true },
      { start: 3, end: 4, name: 'migaku-tracked', tracked: true },
    ]);
    expect(
      markedRanges('猫犬', [
        [0, 3, 10],
        [3, 3, 11],
      ]),
    ).toEqual([
      { start: 0, end: 1, name: null, tracked: true },
      { start: 1, end: 2, name: null, tracked: true },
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

  it('wraps bare ruby base text of the section source in a cfi-skip rb', () => {
    const source = `<p>私は<ruby>漢<rt>かん</rt>字<rp>(</rp><rt>じ</rt></ruby>と<ruby class="x"><rb>猫</rb><rt>ねこ</rt><br/></ruby></p>`;
    expect(wrapRubyBases(source)).toBe(
      '<p>私は<ruby><rb cfi-skip="">漢</rb><rt>かん</rt><rb cfi-skip="">字</rb><rp>(</rp><rt>じ</rt></ruby>と<ruby class="x"><rb>猫</rb><rt>ねこ</rt><br/></ruby></p>',
    );
    document.body.innerHTML = wrapRubyBases(html);
    expect(collectSegments(document.body)[0]!.text).toBe('私は漢字を読む。');
  });

  it('keeps lines split by <br> apart', () => {
    document.body.innerHTML = '<p>猫だ<br/>犬だ</p>';
    expect(collectSegments(document.body)[0]!.text).toBe('猫だ\n犬だ');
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

  it('leaves the whitespace around a selection out of resolve', () => {
    document.body.innerHTML = '<p>猫が <em>走る</em> 。</p>';
    const p = document.querySelector('p')!;
    const range = document.createRange();
    range.setStart(p.firstChild!, 2);
    range.setEnd(p.lastChild!, 1);
    expect(resolveContext(range, ' 走る ')).toEqual({ text: '猫が 走る 。', at: 7, length: 6 });
    expect(resolveContext(undefined, ' 走る\n')).toEqual({ text: '走る', at: 0, length: 6 });
  });
});

describe('updateWord', () => {
  afterEach(() => vi.mocked(tauriFetch).mockReset());

  it('rejects a successful response for the wrong reading or change', async () => {
    const word: MigakuWord = {
      language: 'ja',
      term: '生',
      secondary: 'なま',
      partOfSpeech: 'n',
      status: 'KNOWN',
      tracked: false,
    };
    const settings = { ...DEFAULT_MIGAKU_SETTINGS, url: 'http://proxy.test', token: 'test' };
    for (const response of [{ ...word, secondary: 'せい', tracked: true }, word]) {
      vi.mocked(tauriFetch).mockResolvedValueOnce(Response.json({ word: response }));
      await expect(updateWord(settings, word, { tracked: true })).rejects.toThrow('verify');
    }
  });
  it('retries while the proxy is busy', async () => {
    const word: MigakuWord = {
      language: 'ja',
      term: '猫',
      secondary: 'ねこ',
      partOfSpeech: '',
      status: 'LEARNING',
      tracked: false,
    };
    const fetch = vi
      .mocked(tauriFetch)
      .mockResolvedValueOnce(new Response('busy', { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ word }), { status: 200 }));
    const settings = {
      enabled: true,
      url: 'http://proxy.test',
      token: 't',
      language: 'ja',
      showMarks: true,
      markStyle: 'underline' as const,
    };
    await expect(updateWord(settings, word, { status: 'LEARNING' })).resolves.toEqual(word);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

describe('migaku transformer', () => {
  const source = '<p><ruby>漢<rt>かん</rt></ruby></p>';
  const saved = useSettingsStore.getState().settings;
  afterEach(() => useSettingsStore.setState({ settings: saved }));
  const run = (migaku: Partial<SystemSettings['migaku']>) => {
    useSettingsStore.setState({ settings: { ...saved, migaku } as SystemSettings });
    return migakuTransformer.transform({ content: source } as TransformContext);
  };

  it('prepares ruby while Migaku is on, page marks or not, so marks can be turned on mid-chapter', async () => {
    expect(await run({ enabled: true, showMarks: false })).toBe(
      '<p><ruby><rb cfi-skip="">漢</rb><rt>かん</rt></ruby></p>',
    );
    expect(await run({ enabled: false })).toBe(source);
  });
});

describe('Migaku gateway', () => {
  it('links to key management on the configured proxy without credentials', () => {
    expect(keyManagementUrl(' https://reader.test/base/ ')).toBe('https://reader.test/base/keys');
    expect(keyManagementUrl('https://user:pass@reader.test')).toBeNull();
    expect(keyManagementUrl('javascript:alert(1)')).toBeNull();
    expect(keyManagementUrl('https://reader.test/?token=secret')).toBeNull();
  });

  it('explains how to replace rejected credentials without retrying', async () => {
    const fetch = vi.mocked(tauriFetch).mockResolvedValueOnce(new Response('', { status: 401 }));
    await expect(
      testConnection({ ...DEFAULT_MIGAKU_SETTINGS, url: 'https://reader.test', token: 'bad' }),
    ).rejects.toThrow(/API key/);
    expect(fetch).toHaveBeenCalledTimes(1);
    fetch.mockReset();
  });
});

it('filters marks by status and keeps tracked paws independent of bars', () => {
  const spans: [number, number, number][] = [
    [0, 3, 0],
    [3, 3, 9],
    [6, 3, 8],
    [9, 3, 10],
  ];
  expect(markedRanges('猫犬馬鳥', spans, { trackedOnly: true, showLearning: false })).toEqual([
    { start: 1, end: 2, name: null, tracked: true },
    { start: 2, end: 3, name: 'migaku-tracked', tracked: true },
    { start: 3, end: 4, name: null, tracked: true },
  ]);
  expect(markedRanges('猫犬馬鳥', spans, { showUnknown: false, pawSize: 'off' })).toEqual([
    { start: 1, end: 2, name: 'migaku-learning', tracked: false },
  ]);
});
