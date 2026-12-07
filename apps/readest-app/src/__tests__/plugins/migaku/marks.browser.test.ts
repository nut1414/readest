import { afterEach, describe, expect, it, vi } from 'vitest';
import { useSettingsStore } from '@/store/settingsStore';
import type { SystemSettings } from '@/types/settings';
import { MigakuMarks } from '@/plugins/migaku/marks';
import { wrapRubyBases } from '@/plugins/migaku/text';

// The book page as foliate renders it: a section document in an iframe, with
// furigana the analyzer must not see.
const SECTION = `<!doctype html><html><head></head><body>
<p>私は<ruby>漢<rt>かん</rt>字<rt>じ</rt></ruby>を<em>読む</em>。</p>
<p>猫が好き。</p></body></html>`;

const bytes = (text: string) => new TextEncoder().encode(text).length;

// A stand-in proxy: 漢字 is unknown, 読む learning and tracked, 猫 known,
// 好き unknown and tracked.
const STATUS: [string, number][] = [
  ['漢字', 0],
  ['読む', 9],
  ['猫', 2],
  ['好き', 8],
];
const analyze = (body: string, status = STATUS) => {
  const rows: string[] = [];
  for (const [word, flags] of status) {
    const at = body.indexOf(word);
    if (at >= 0) rows.push(`[${bytes(body.slice(0, at))},${bytes(word)},${flags}]`);
  }
  rows.sort((a, b) => Number(a.slice(1).split(',')[0]) - Number(b.slice(1).split(',')[0]));
  return [...rows, '{"done":true}', ''].join('\n');
};

const settings = {
  migaku: {
    enabled: true,
    url: 'http://proxy.test',
    token: 'secret',
    language: 'ja',
    showMarks: true,
    markStyle: 'underline',
  },
} as SystemSettings;

const throwError = (message: string) => {
  throw new Error(message);
};

// `source` is what the section loader hands foliate, after the transformers.
const openSection = async (source = wrapRubyBases(SECTION)) => {
  const iframe = document.createElement('iframe');
  iframe.style.width = '600px';
  iframe.style.height = '400px';
  document.body.append(iframe);
  const doc = iframe.contentDocument!;
  doc.open();
  doc.write(source);
  doc.close();
  return { iframe, doc };
};

type HighlightRegistry = Map<string, Set<Range>>;

describe('MigakuMarks', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.querySelectorAll('iframe').forEach((f) => f.remove());
  });

  it('highlights unknown and learning words on the page, without furigana', async () => {
    useSettingsStore.setState({ settings });
    const bodies: string[] = [];
    vi.spyOn(window, 'fetch').mockImplementation(async (_url, init) => {
      const body = String(init?.body);
      bodies.push(body);
      return new Response(analyze(body), { status: 200 });
    });

    const { doc } = await openSection();
    const visible = doc.createRange();
    visible.selectNodeContents(doc.body);
    const marks = new MigakuMarks(
      () => visible,
      () => false,
      throwError,
    );
    marks.refresh();

    const registry = (doc.defaultView as unknown as { CSS: { highlights: HighlightRegistry } }).CSS
      .highlights;
    await vi.waitFor(() => expect(registry.get('migaku-unknown')?.size).toBe(2));
    const text = (name: string) => [...(registry.get(name) ?? [])].map((r) => r.toString());

    expect(bodies).toEqual(['私は漢字を読む。\n猫が好き。']);
    expect(text('migaku-unknown')).toEqual(['漢', '字']);
    expect(text('migaku-learning')).toEqual(['読む']);
    expect(text('migaku-tracked')).toEqual(['好き']);
    expect(doc.getElementById('readest-migaku-marks')?.textContent).toContain(
      '::highlight(migaku-unknown)',
    );

    marks.dispose();
    expect(registry.get('migaku-unknown')).toBeUndefined();
    expect(doc.getElementById('readest-migaku-marks')).toBeNull();
  });

  it('leaves the live page alone, so selections and foliate ranges survive', async () => {
    useSettingsStore.setState({ settings });
    vi.spyOn(window, 'fetch').mockImplementation(
      async (_url, init) => new Response(analyze(String(init?.body)), { status: 200 }),
    );
    const { doc } = await openSection(SECTION);
    const kan = doc.querySelector('ruby')!.firstChild!;
    const selection = doc.createRange();
    selection.selectNodeContents(kan);
    const visible = doc.createRange();
    visible.selectNodeContents(doc.body);
    const marks = new MigakuMarks(
      () => visible,
      () => false,
      throwError,
    );
    marks.refresh();

    const registry = (doc.defaultView as unknown as { CSS: { highlights: HighlightRegistry } }).CSS
      .highlights;
    await vi.waitFor(() => expect(registry.get('migaku-learning')?.size).toBe(1));
    expect(selection.toString()).toBe('漢');
    expect(visible.toString()).toContain('私は漢');
    marks.dispose();
  });

  it('drops an answer that arrives after a status change', async () => {
    useSettingsStore.setState({ settings });
    let answerFirst: (() => void) | undefined;
    vi.spyOn(window, 'fetch')
      .mockImplementationOnce(
        (_url, init) =>
          new Promise((resolve) => {
            answerFirst = () => resolve(new Response(analyze(String(init?.body)), { status: 200 }));
          }),
      )
      .mockImplementation(
        async (_url, init) =>
          new Response(analyze(String(init?.body), [['漢字', 2]]), { status: 200 }),
      );
    const { doc } = await openSection();
    const visible = doc.createRange();
    visible.selectNodeContents(doc.body);
    const marks = new MigakuMarks(
      () => visible,
      () => false,
      throwError,
    );
    marks.refresh();
    await vi.waitFor(() => expect(answerFirst).toBeDefined());
    // 漢字 became known while the first analyze was out.
    marks.invalidate();
    answerFirst!();

    const registry = (doc.defaultView as unknown as { CSS: { highlights: HighlightRegistry } }).CSS
      .highlights;
    await vi.waitFor(() => expect(window.fetch).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(registry.get('migaku-unknown')?.size ?? 0).toBe(0);
    marks.dispose();
  });
});
