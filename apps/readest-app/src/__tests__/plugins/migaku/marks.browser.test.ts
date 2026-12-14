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

// The browser runner can fetch its own resources while a section is opening.
// Only the test proxy should consume mock responses or count as an analysis.
const mockProxy = () => {
  const fetch = window.fetch.bind(window);
  const proxy = vi.fn<(url: RequestInfo | URL, init?: RequestInit) => Promise<Response>>();
  vi.spyOn(window, 'fetch').mockImplementation((input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    return url.startsWith('http://proxy.test/') ? proxy(input, init) : fetch(input, init);
  });
  return proxy;
};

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
    mockProxy().mockImplementation(async (_url, init) => {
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
    mockProxy().mockImplementation(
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
    const proxy = mockProxy()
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
    await vi.waitFor(() => expect(proxy).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(registry.get('migaku-unknown')?.size ?? 0).toBe(0);
    marks.dispose();
  });
});

describe('Migaku reader overlay', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.querySelectorAll('iframe, svg[data-test-overlay]').forEach((node) => node.remove());
  });

  it.each([
    'horizontal-tb',
    'vertical-rl',
  ])('separates words and centers one paw across ruby in %s', async (writingMode) => {
    useSettingsStore.setState({ settings });
    mockProxy().mockImplementation(
      async (_url, init) =>
        new Response(
          analyze(String(init?.body), [
            ['漢字', 8],
            ['読む', 9],
            ['猫', 10],
            ['好き', 0],
          ]),
        ),
    );
    const { doc } = await openSection();
    doc.body.style.cssText = `writing-mode:${writingMode};font:24px/2 serif`;
    const overlay = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    overlay.dataset['testOverlay'] = '';
    document.body.append(overlay);
    const visible = doc.createRange();
    visible.selectNodeContents(doc.body);
    const before = doc.body.innerHTML;
    const marks = new MigakuMarks(
      () => visible,
      () => false,
      throwError,
      () => overlay,
    );
    marks.refresh();
    await vi.waitFor(() => expect(overlay.querySelectorAll('[data-migaku-paw]')).toHaveLength(3));
    expect(doc.body.innerHTML).toBe(before);
    const bar = overlay.querySelector('[stroke="#c6a5fa"]') as SVGPathElement;
    const paw = overlay.querySelector('[data-migaku-paw]') as SVGPathElement;
    expect(paw.getAttribute('fill')).toBe('#672fc3');
    expect(overlay.querySelector('[stroke="#ff934580"]')).toBeTruthy();
    expect(overlay.querySelector('[stroke="#fe467080"]')).toBeTruthy();
    const bases = [...doc.querySelectorAll('rb')].map((node) => {
      const range = doc.createRange();
      range.selectNodeContents(node);
      return range.getBoundingClientRect();
    });
    const first = bases[0]!;
    const last = bases[1]!;
    const box = bar.getBBox();
    const icon = paw.getBoundingClientRect();
    expect(icon.width).toBeLessThanOrEqual(8);
    const root = overlay.getBoundingClientRect();
    if (writingMode === 'vertical-rl') {
      expect(box.x).toBeLessThan(first.left);
      expect(box.height).toBeLessThan(last.bottom - first.top);
      expect(icon.top + icon.height / 2 - root.top).toBeCloseTo((first.top + last.bottom) / 2, 0);
    } else {
      expect(box.y).toBeGreaterThan(first.bottom);
      expect(box.width).toBeLessThan(last.right - first.left);
      expect(icon.left + icon.width / 2 - root.left).toBeCloseTo((first.left + last.right) / 2, 0);
    }
    marks.refresh();
    expect(overlay.querySelectorAll('[data-migaku-paw]')).toHaveLength(3);
    marks.dispose();
    expect(overlay.children).toHaveLength(0);
  });

  it.each([
    false,
    true,
  ])('keeps a single paw when a word wraps in tight lines (e-ink %s)', async (eink) => {
    useSettingsStore.setState({
      settings: { ...settings, migaku: { ...settings.migaku!, markStyle: 'highlight' } },
    });
    mockProxy().mockResolvedValue(new Response(analyze('東京大学', [['東京大学', 9]])));
    const { doc } = await openSection(
      '<!doctype html><body><p style="width:2em;font:18px/1.35 serif">東京大学</p></body>',
    );
    const overlay = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    overlay.dataset['testOverlay'] = '';
    document.body.append(overlay);
    const visible = doc.createRange();
    visible.selectNodeContents(doc.body);
    const marks = new MigakuMarks(
      () => visible,
      () => eink,
      throwError,
      () => overlay,
      true,
    );
    marks.refresh();
    await vi.waitFor(() => expect(overlay.querySelectorAll('[data-migaku-paw]')).toHaveLength(1));
    const paw = overlay.querySelector('[data-migaku-paw]')!;
    expect(paw.getAttribute('fill')).toBe(eink ? '#fff' : '#b272ff');
    const text = doc.createRange();
    text.selectNodeContents(doc.querySelector('p')!);
    const lines = text.getClientRects();
    expect(lines.length).toBe(2);
    expect(paw.getBoundingClientRect().bottom - overlay.getBoundingClientRect().top).toBeLessThan(
      lines[1]!.top,
    );
    const bar = overlay.querySelector('[stroke]');
    if (eink) {
      expect(bar?.getAttribute('stroke-dasharray')).toBe('4 3');
      expect(bar?.getAttribute('d')?.match(/M/g)).toHaveLength(3);
    } else {
      expect(bar).toBeNull();
      expect(doc.getElementById('readest-migaku-marks')?.textContent).toContain('#ff93452b');
    }
    marks.dispose();
  });
});

it('uses the selected stroke and paw size and skips lookahead when disabled', async () => {
  useSettingsStore.setState({
    settings: {
      ...settings,
      migaku: { ...settings.migaku!, lineWeight: 'thin', pawSize: 'compact', preload: false },
    },
  });
  const bodies: string[] = [];
  mockProxy().mockImplementation(async (_url, init) => {
    const body = String(init?.body);
    bodies.push(body);
    return new Response(analyze(body), { status: 200 });
  });
  const { doc, iframe } = await openSection();
  doc.body.style.cssText = 'font:24px/2 serif';
  const visible = doc.createRange();
  visible.selectNodeContents(doc.querySelector('p')!);
  const overlay = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  document.body.append(overlay);
  const marks = new MigakuMarks(
    () => visible,
    () => false,
    throwError,
    () => overlay,
  );
  try {
    marks.refresh();
    await vi.waitFor(() => expect(overlay.querySelector('[data-migaku-paw]')).toBeTruthy());
    expect(bodies.join('')).not.toContain('猫');
    expect(overlay.querySelector('[stroke]')?.getAttribute('stroke-width')).toBe('1');
    expect(
      overlay.querySelector('[data-migaku-paw]')!.getBoundingClientRect().width,
    ).toBeLessThanOrEqual(6);
  } finally {
    marks.dispose();
    iframe.remove();
    overlay.remove();
    vi.restoreAllMocks();
  }
});

it('does not send text for analysis when every visible marker is off', async () => {
  useSettingsStore.setState({
    settings: {
      ...settings,
      migaku: { ...settings.migaku!, showUnknown: false, showLearning: false, pawSize: 'off' },
    },
  });
  const fetch = mockProxy().mockResolvedValue(new Response(analyze('')));
  const { doc, iframe } = await openSection();
  const visible = doc.createRange();
  visible.selectNodeContents(doc.body);
  const marks = new MigakuMarks(
    () => visible,
    () => false,
    throwError,
  );
  try {
    marks.refresh();
    await Promise.resolve();
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    marks.dispose();
    iframe.remove();
    vi.restoreAllMocks();
  }
});

it.each([
  'horizontal-tb',
  'vertical-rl',
])('marks Learning once, prioritizes the paw, and taps only base text in %s', async (writingMode) => {
  useSettingsStore.setState({
    settings: { ...settings, migaku: { ...settings.migaku!, tapLookup: true } },
  });
  mockProxy().mockImplementation(
    async (_url, init) =>
      new Response(
        analyze(String(init?.body), [
          ['漢字', 1],
          ['読む', 9],
        ]),
      ),
  );
  const { doc, iframe } = await openSection();
  doc.body.style.cssText = 'font:24px/2 serif;writing-mode:' + writingMode;
  const overlay = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const visible = doc.createRange();
  visible.selectNodeContents(doc.body);
  const marks = new MigakuMarks(
    () => visible,
    () => false,
    throwError,
    () => overlay,
  );
  try {
    marks.refresh();
    await vi.waitFor(() => expect(overlay.querySelectorAll('[data-migaku-paw]')).toHaveLength(1));
    expect(overlay.querySelectorAll('[data-migaku-check]')).toHaveLength(1);
    const { migakuWordAt } = await import('@/plugins/migaku/taps');
    const at = (selector: string) => {
      const rect = doc.querySelector(selector)!.getBoundingClientRect();
      return migakuWordAt(doc, rect.x + rect.width * 0.45, rect.y + rect.height / 2);
    };
    expect(at('rb')?.word).toBe('漢字');
    expect(at('rb:last-of-type')?.word).toBe('漢字');
    expect(at('rt')).toBeNull();
    expect(migakuWordAt(doc, 2, 2)).toBeNull();
    const hit = at('em')!;
    expect(hit.range.toString()).toBe('読む');
    useSettingsStore.setState({
      settings: {
        ...settings,
        migaku: { ...settings.migaku!, tapLookup: false, learningCheck: false },
      },
    });
    marks.refresh();
    expect(at('rb')).toBeNull();
    expect(overlay.querySelectorAll('[data-migaku-check]')).toHaveLength(0);
    expect(overlay.querySelectorAll('[data-migaku-paw]')).toHaveLength(1);
  } finally {
    marks.dispose();
    iframe.remove();
  }
});
