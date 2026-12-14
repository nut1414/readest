// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getEnabledProviders, __resetRegistryForTests } from '@/services/dictionaries/registry';
import { useCustomDictionaryStore } from '@/store/customDictionaryStore';

vi.hoisted(() => vi.stubEnv('NEXT_PUBLIC_BUNDLED_JAPANESE', '1'));

const providers = () =>
  getEnabledProviders({ settings: useCustomDictionaryStore.getState().settings, dictionaries: [] });
const lookup = (name: string, query: string, signal = new AbortController().signal) => {
  const provider = providers().find((p) => p.label === name)!;
  const container = document.createElement('div');
  return provider.lookup(query, { container, signal }).then((outcome) => ({ container, outcome }));
};

afterEach(() => {
  __resetRegistryForTests();
  useCustomDictionaryStore.setState(useCustomDictionaryStore.getInitialState());
  vi.restoreAllMocks();
});

describe('bundled Japanese dictionaries', () => {
  it('enables the word and name dictionaries ahead of web lookups without an import', () => {
    expect(
      providers()
        .slice(0, 2)
        .map((p) => p.label),
    ).toEqual(['JMdict', 'JMnedict']);
  });
  it('adds missing sources once when syncing older settings, preserving user choices', () => {
    const { applyRemoteDictionarySettings: sync } = useCustomDictionaryStore.getState();
    const prior = {
      providerOrder: ['dict:local', 'builtin:wikipedia'],
      providerEnabled: { 'builtin:wikipedia': true },
    };
    sync(prior);
    expect(useCustomDictionaryStore.getState().settings.providerOrder).toEqual([
      'dict:local',
      'builtin:jmdict',
      'builtin:jmnedict',
      'builtin:wikipedia',
    ]);
    sync({
      providerOrder: ['builtin:jmnedict', 'builtin:wikipedia', 'builtin:jmdict'],
      providerEnabled: { 'builtin:jmdict': false },
    });
    expect(providers().map((p) => p.label)).toEqual(['JMnedict', 'Wikipedia']);
    sync(prior);
    expect(providers().map((p) => p.label)).toEqual(['JMnedict', 'Wikipedia']);
  });
  it('retries failed reads and rejects a different verb class', async () => {
    vi.spyOn(window, 'fetch')
      .mockRejectedValueOnce(new Error('index unavailable'))
      .mockResolvedValueOnce(Response.json({ starts: ['あ'], tags: {} }))
      .mockResolvedValueOnce(new Response('', { status: 404 }))
      .mockResolvedValueOnce(Response.json({ 読む: [['読む', 'よむ', [[['n'], ['noun']]], 0]] }));
    expect((await lookup('JMdict', '読む')).outcome).toEqual({ ok: false, reason: 'error' });
    expect((await lookup('JMdict', '読む')).outcome).toEqual({ ok: false, reason: 'error' });
    expect((await lookup('JMdict', '読みました')).outcome).toEqual({ ok: false, reason: 'empty' });
    expect((await lookup('JMdict', '読む')).outcome.ok).toBe(true);
  });
  it('reads only local buckets, deinflects verbs and renders glosses as text', async () => {
    const fetch = vi.spyOn(window, 'fetch').mockImplementation(async (url) => {
      if (url === '/japanese/jmdict/index.json')
        return Response.json({ starts: ['あ', '読'], tags: { v5m: 'Godan verb' } });
      expect(url).toBe('/japanese/jmdict/1.json');
      return Response.json({
        読む: [['読む', 'よむ', [[['v5m'], ['to read', '<b>to count</b>']]], 1]],
      });
    });
    const { container, outcome } = await lookup('JMdict', '読みました');
    expect(outcome).toMatchObject({ ok: true, headword: '読む' });
    expect(container.textContent).toContain('よむ');
    expect(container.textContent).toContain('to read');
    expect(container.querySelector('b')).toBeNull();
    await lookup('JMdict', '読む');
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('shows the original expression and dictionary form, preserving lexical long vowels', async () => {
    vi.spyOn(window, 'fetch').mockImplementation(async (url) =>
      Response.json(
        url === '/japanese/jmdict/index.json'
          ? { starts: ['あ'], tags: {} }
          : {
              読む: [['読む', 'よむ', [[['v5m'], ['to read']]], 1]],
              すっごい: [['', 'すっごい', [[['adj-i'], ['amazing']]], 0]],
              コヒ: [['', 'コヒ', [[['n'], ['wrong']]], 0]],
            },
      ),
    );
    const result = await lookup('JMdict', '読んでいました');
    expect(result.outcome).toMatchObject({ ok: true, headword: '読む' });
    expect(result.container.textContent).toContain('読んでいました → 読む');
    expect((await lookup('JMdict', 'すっごーい')).container.textContent).toContain('amazing');
    expect((await lookup('JMdict', 'コーヒー')).outcome.ok).toBe(false);
  });
  it('uses name types, rejects stale lookups, and skips unrelated Latin text', async () => {
    const fetch = vi
      .spyOn(window, 'fetch')
      .mockImplementation(async (url) =>
        Response.json(
          url === '/japanese/jmnedict/index.json'
            ? { starts: ['あ'], tags: { surname: 'surname' } }
            : { 山田: [['山田', 'やまだ', [[['surname'], ['Yamada']]], 0]] },
        ),
      );
    const controller = new AbortController();
    const pending = lookup('JMnedict', '山田', controller.signal);
    controller.abort();
    expect((await pending).container.textContent).toBe('');
    const { container } = await lookup('JMnedict', '山田');
    expect(container.textContent).toContain('surname');
    expect(container.textContent).toContain('Yamada');
    fetch.mockClear();
    expect((await lookup('JMdict', 'ordinary')).outcome).toEqual({ ok: false, reason: 'empty' });
    expect(fetch).not.toHaveBeenCalled();
  });
});
