import { fetch as tauriFetch } from '@tauri-apps/plugin-http';
import { isTauriAppPlatform } from '@/services/environment';
import { useSettingsStore } from '@/store/settingsStore';
import type { MigakuSettings } from '@/types/settings';
import { tlsFetch } from '@/utils/tls';
import {
  isMigakuWord,
  parseSpans,
  utf8Length,
  type MigakuStatus,
  type MigakuWord,
  type Span,
} from './protocol';

export const MIGAKU_GATEWAY = 'https://migaku.loopback.observer';

export const keyManagementUrl = (value: string) => {
  const base = value.trim().replace(/\/+$/u, '');
  if (!/^https?:\/\/[^/\s@?#\\]+[^\s@?#\\]*$/u.test(base) || !URL.canParse(base)) return null;
  return base + '/keys';
};

export const DEFAULT_MIGAKU_SETTINGS: MigakuSettings = {
  enabled: false,
  url: '',
  token: '',
  language: 'ja',
  showMarks: true,
  markStyle: 'underline',
  showUnknown: true,
  showLearning: true,
  learningCheck: true,
  tapLookup: false,
  wordShortcuts: false,
  trackedOnly: false,
  pawSize: 'normal',
  lineWeight: 'normal',
  preload: true,
};

export const getMigakuSettings = (): MigakuSettings => ({
  ...DEFAULT_MIGAKU_SETTINGS,
  ...useSettingsStore.getState().settings?.migaku,
});

export const isMigakuReady = (settings: MigakuSettings) =>
  settings.enabled && !!settings.url && !!settings.token;

export class MigakuError extends Error {
  constructor(
    message: string,
    readonly status = 0,
  ) {
    super(message);
  }
}

// The proxy answers 503, before doing any work, while its browser worker is
// busy; every call retries then. Setting a status or tracked flag is idempotent.
const RETRY_DELAYS = [400, 800, 1600];
const TIMEOUT_MS = 15_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const request = async (
  settings: MigakuSettings,
  method: 'POST' | 'PATCH',
  path: string,
  body: string,
  contentType: string,
): Promise<string> => {
  const fetch = isTauriAppPlatform() ? tauriFetch : window.fetch.bind(window);
  for (let attempt = 0; ; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    let status: number;
    try {
      const response = await tlsFetch(
        fetch,
        settings.url + path,
        {
          method,
          body,
          signal: controller.signal,
          headers: {
            Authorization: `Bearer ${settings.token}`,
            'Content-Type': contentType,
          },
        },
        isTauriAppPlatform() && settings.allowSelfSignedCert === true,
      );
      // Read every body, errors too, so the connection is released; the
      // timeout covers the read.
      const text = await response.text();
      if (response.ok) return text;
      status = response.status;
    } catch (error) {
      throw new MigakuError(
        controller.signal.aborted
          ? 'Migaku proxy request timed out'
          : `Could not reach the Migaku proxy: ${String(error)}`,
      );
    } finally {
      clearTimeout(timer);
    }
    const delay = RETRY_DELAYS[attempt];
    if (status === 503 && delay !== undefined) {
      await sleep(delay);
      continue;
    }
    if (status === 401) {
      throw new MigakuError(
        'Migaku rejected this API key. Check it or create a new one in Manage API keys.',
        status,
      );
    }
    throw new MigakuError(`Migaku proxy returned HTTP ${status}`, status);
  }
};

const languageQuery = (settings: MigakuSettings) =>
  `language=${encodeURIComponent(settings.language)}`;

export const analyzeText = async (settings: MigakuSettings, text: string): Promise<Span[]> => {
  const body = await request(
    settings,
    'POST',
    `/v1/pages/analyze?${languageQuery(settings)}`,
    text,
    'text/plain; charset=utf-8',
  );
  const spans = parseSpans(body, utf8Length(text));
  if (!spans) throw new MigakuError('Invalid Migaku page response');
  return spans;
};

/** Word identities at a UTF-8 byte offset of `text`; `length` requires an exact span. */
export const resolveWord = async (
  settings: MigakuSettings,
  text: string,
  at: number,
  length: number,
): Promise<MigakuWord[]> => {
  const body = await request(
    settings,
    'POST',
    `/v1/pages/resolve?${languageQuery(settings)}&at=${at}&length=${length}`,
    text,
    'text/plain; charset=utf-8',
  );
  const words = (JSON.parse(body) as { words?: unknown }).words;
  if (
    !Array.isArray(words) ||
    !words.every(isMigakuWord) ||
    words.some((w) => w.language !== settings.language || !w.term.trim())
  ) {
    throw new MigakuError('Invalid Migaku word response');
  }
  return words;
};

export const updateWord = async (
  settings: MigakuSettings,
  word: MigakuWord,
  change: { status: MigakuStatus } | { tracked: boolean },
): Promise<MigakuWord> => {
  const { language, term, secondary, partOfSpeech } = word;
  const body = await request(
    settings,
    'PATCH',
    '/v1/word',
    JSON.stringify({ language, term, secondary, partOfSpeech, ...change }),
    'application/json',
  );
  const saved = (JSON.parse(body) as { word?: unknown }).word;
  if (
    !isMigakuWord(saved) ||
    saved.language !== language ||
    saved.term !== term ||
    saved.secondary !== secondary ||
    saved.partOfSpeech !== partOfSpeech ||
    ('status' in change ? saved.status !== change.status : saved.tracked !== change.tracked)
  ) {
    throw new MigakuError('Could not verify the updated Migaku status');
  }
  return saved;
};

/** Checks the URL and token by analyzing a one-character page. */
export const testConnection = (settings: MigakuSettings) => analyzeText(settings, 'あ');
