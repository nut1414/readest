import { it, expect, vi } from 'vitest';
import { DocumentLoader } from '@/libs/document';
import { Overlayer } from 'foliate-js/overlayer.js';
import type { Renderer } from '@/types/view';
import { MigakuMarks } from '@/plugins/migaku/marks';
import { useSettingsStore } from '@/store/settingsStore';
import type { SystemSettings } from '@/types/settings';
it('aligns a tracked paw to the first word of a vertical EPUB in the actual paginator', async () => {
  await import('foliate-js/paginator.js');
  const url = new URL('../../fixtures/data/sample-vertical-rl.epub', import.meta.url).href;
  const file = new File([await (await fetch(url)).arrayBuffer()], 'test.epub', {
    type: 'application/epub+zip',
  });
  const { book } = await new DocumentLoader(file).open();
  const el = document.createElement('foliate-paginator') as Renderer;
  Object.assign(el.style, {
    width: '390px',
    height: '650px',
    position: 'absolute',
    top: '0',
    left: '0',
  });
  el.setAttribute('max-column-count', '1');
  el.addEventListener('create-overlayer', (e) => {
    const { doc, attach } = (e as CustomEvent).detail;
    attach(new Overlayer(doc));
  });
  document.body.appendChild(el);
  el.open(book);
  const ready = new Promise<void>((resolve) =>
    el.addEventListener('stabilized', () => resolve(), { once: true }),
  );
  await el.goTo({ index: 0 });
  await ready;
  await new Promise((r) => setTimeout(r, 300));
  const { doc, overlayer } = el.getContents().find((c) => c.index === 0)!;
  const svg = (overlayer as Overlayer).element as SVGSVGElement;
  const word = doc.querySelector('h1')!.firstChild!;
  const range = doc.createRange();
  range.setStart(word, 0);
  range.setEnd(word, 3);
  const frame = doc.defaultView!.frameElement!.getBoundingClientRect();
  const box = range.getBoundingClientRect();
  useSettingsStore.setState({
    settings: {
      migaku: {
        enabled: true,
        url: 'http://proxy.test',
        token: 't',
        language: 'ja',
        showMarks: true,
        markStyle: 'underline',
      },
    } as SystemSettings,
  });
  vi.spyOn(window, 'fetch').mockImplementation(async (_, init) => {
    const text = String(init?.body);
    const at = text.indexOf(range.toString());
    const start = new TextEncoder().encode(text.slice(0, at)).length;
    return new Response((at >= 0 ? '[' + start + ',9,8]\n' : '') + '{"done":true}\n');
  });
  const marks = new MigakuMarks(
    () => range,
    () => false,
    (e) => {
      throw Error(e);
    },
    () => svg,
  );
  try {
    marks.refresh();
    await vi.waitFor(() => expect(svg.querySelector('[data-migaku-paw]')).toBeTruthy());
    const icon = svg.querySelector('[data-migaku-paw]')!.getBoundingClientRect();
    expect(icon.y + icon.height / 2).toBeCloseTo(frame.y + box.y + box.height / 2, 0);
    expect(icon.x + icon.width / 2).toBeLessThan(frame.x + box.left);
    expect(icon.x + icon.width / 2).toBeGreaterThan(frame.x + box.left - 6);
    expect((overlayer as Overlayer).hitTest({ x: box.x + 2, y: box.y + 2 })).toEqual([]);
  } finally {
    marks.dispose();
    vi.restoreAllMocks();
    el.destroy();
    el.remove();
  }
}, 15000);
