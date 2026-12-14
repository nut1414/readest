// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, it, expect, vi } from 'vitest';
import { useSettingsStore } from '@/store/settingsStore';
import type { SystemSettings } from '@/types/settings';
import { DEFAULT_MIGAKU_SETTINGS } from '@/plugins/migaku/client';
import MigakuWordBar from '@/app/reader/components/annotator/MigakuWordBar';

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/app/reader/components/MigakuMarksLayer', () => ({
  MIGAKU_STATUS_CHANGED: 'test-change',
}));
const initial = useSettingsStore.getState();
afterEach(() => {
  cleanup();
  useSettingsStore.setState(initial);
  vi.restoreAllMocks();
});
const word = {
  language: 'ja',
  term: '読む',
  secondary: 'よむ',
  partOfSpeech: 'v5m',
  status: 'UNKNOWN',
  tracked: false,
};
function setup(words = [word], wordShortcuts = true) {
  const migaku = {
    ...DEFAULT_MIGAKU_SETTINGS,
    enabled: true,
    url: 'https://proxy.test',
    token: 'test',
    wordShortcuts,
  };
  useSettingsStore.setState({ settings: { migaku } as SystemSettings });
  const fetch = vi.spyOn(window, 'fetch').mockImplementation(async (_url, init) => {
    if (init?.method === 'PATCH')
      return Response.json({ word: { ...word, ...JSON.parse(String(init.body)) } });
    return Response.json({ words });
  });
  render(<MigakuWordBar word='読みました' />);
  return fetch;
}
// Happy DOM dispatches through a proxy Window. Model a physical key for
// the shortcut handler, which ignores synthetic events from the book.
function pressKey(key: string, options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, ...options });
  Object.defineProperty(event, 'isTrusted', { value: true });
  fireEvent(window, event);
}
it('uses word shortcuts only for a resolved word, ignoring edits, modifiers and key repeats', async () => {
  const fetch = setup();
  const known = await screen.findByRole('button', { name: 'Known' });
  const input = document.createElement('input');
  document.body.append(input);
  fireEvent.keyDown(input, { key: 'k' });
  input.remove();
  pressKey('k', { ctrlKey: true });
  pressKey('k', { repeat: true });
  expect(fetch).toHaveBeenCalledTimes(1);
  pressKey('k');
  await waitFor(() => expect(known.getAttribute('aria-pressed')).toBe('true'));
  expect(JSON.parse(String(fetch.mock.calls[1]![1]?.body))).toMatchObject({
    term: '読む',
    secondary: 'よむ',
    status: 'KNOWN',
  });
  pressKey('t');
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
  expect(JSON.parse(String(fetch.mock.calls[2]![1]?.body))).toEqual({
    language: 'ja',
    term: '読む',
    secondary: 'よむ',
    partOfSpeech: 'v5m',
    tracked: true,
  });
});
it('requires choosing a reading before editing an ambiguous word', async () => {
  const fetch = setup([word, { ...word, secondary: 'よみ' }]);
  const select = await screen.findByRole('combobox');
  pressKey('k');
  expect((screen.getByRole('button', { name: 'Known' }) as HTMLButtonElement).disabled).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(1);
  fireEvent.change(select, { target: { value: '1' } });
  fireEvent.click(screen.getByRole('button', { name: 'Known' }));
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  expect(JSON.parse(String(fetch.mock.calls[1]![1]?.body)).secondary).toBe('よみ');
});
it('leaves shortcuts to the reader by default', async () => {
  const fetch = setup([word], false);
  await screen.findByRole('button', { name: 'Known' });
  pressKey('k');
  expect(fetch).toHaveBeenCalledTimes(1);
});
