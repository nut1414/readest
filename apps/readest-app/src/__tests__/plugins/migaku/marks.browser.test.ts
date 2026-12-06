import { afterEach, describe, expect, it, vi } from 'vitest';
import { useSettingsStore } from '@/store/settingsStore';
import type { SystemSettings } from '@/types/settings';
import { MigakuMarks } from '@/plugins/migaku/marks';

// The book page as foliate renders it: a section document in an iframe, with
// furigana the analyzer must not see.
const SECTION = `<!doctype html><html><head></head><body>
<p>私は<ruby>漢<rt>かん</rt>字<rt>じ</rt></ruby>を<em>読む</em>。</p>
<p>猫が好き。</p></body></html>`;

const bytes = (text: string) => new TextEncoder().encode(text).length;

// A stand-in proxy: 漢字 is unknown, 読む learning and tracked, 猫 known.
const analyze = (body: string) => {
  const rows: string[] = [];
  for (const [word, flags] of [
    ['漢字', 0],
    ['読む', 9],
    ['猫', 2],
  ] as const) {
    const at = body.indexOf(word);
    if (at >= 0) rows.push(`[${bytes(body.slice(0, at))},${bytes(word)},${flags}]`);
  }
  rows.sort((a, b) => Number(a.slice(1).split(',')[0]) - Number(b.slice(1).split(',')[0]));
  return [...rows, '{"done":true}', ''].join('\n');
};

const openSection = async () => {
  const iframe = document.createElement('iframe');
  iframe.style.width = '600px';
  iframe.style.height = '400px';
  document.body.append(iframe);
  const doc = iframe.contentDocument!;
  doc.open();
  doc.write(SECTION);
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
    useSettingsStore.setState({
      settings: {
        migaku: {
          enabled: true,
          url: 'http://proxy.test',
          token: 'secret',
          language: 'ja',
          showMarks: true,
          markStyle: 'underline',
        },
      } as SystemSettings,
    });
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
      (message) => {
        throw new Error(message);
      },
    );
    marks.refresh();

    const registry = (doc.defaultView as unknown as { CSS: { highlights: HighlightRegistry } }).CSS
      .highlights;
    await vi.waitFor(() => expect(registry.get('migaku-unknown')?.size).toBe(2));
    const text = (name: string) => [...(registry.get(name) ?? [])].map((r) => r.toString());

    expect(bodies).toEqual(['私は漢字を読む。\n猫が好き。']);
    expect(text('migaku-unknown')).toEqual(['漢', '字']);
    expect(text('migaku-learning')).toEqual(['読む']);
    expect(text('migaku-tracked')).toEqual(['読む']);
    // Bare ruby base text is wrapped so WebKit paints its mark; CFIs skip the wrapper.
    expect([...doc.querySelectorAll('ruby > rb[cfi-skip]')].map((rb) => rb.textContent)).toEqual([
      '漢',
      '字',
    ]);
    expect(doc.getElementById('readest-migaku-marks')?.textContent).toContain(
      '::highlight(migaku-unknown)',
    );

    marks.dispose();
    expect(registry.get('migaku-unknown')).toBeUndefined();
  });
});
