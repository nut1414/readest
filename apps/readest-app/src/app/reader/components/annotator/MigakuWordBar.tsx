'use client';

import clsx from 'clsx';
import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from '@/hooks/useTranslation';
import { useSettingsStore } from '@/store/settingsStore';
import { eventDispatcher } from '@/utils/event';
import {
  getMigakuSettings,
  isMigakuReady,
  MigakuError,
  resolveWord,
  updateWord,
} from '@/plugins/migaku/client';
import type { MigakuStatus, MigakuWord } from '@/plugins/migaku/protocol';
import { resolveContext } from '@/plugins/migaku/text';
import { PAW } from '@/plugins/migaku/marker';
import { MIGAKU_STATUS_CHANGED } from '../MigakuMarksLayer';

interface MigakuWordBarProps {
  word: string;
  range?: Range;
}

const STATUSES: MigakuStatus[] = ['UNKNOWN', 'LEARNING', 'KNOWN', 'IGNORED'];

const SHORTCUT: Record<MigakuStatus, string> = {
  UNKNOWN: 'U',
  LEARNING: 'L',
  KNOWN: 'K',
  IGNORED: 'I',
};
const STATUS_COLOR: Record<MigakuStatus, string> = {
  UNKNOWN: '#fe4670',
  LEARNING: '#ff9345',
  KNOWN: '#00c7a4',
  IGNORED: '#989eae',
};

const sameIdentity = (a: MigakuWord, b: MigakuWord) =>
  a.term === b.term && a.secondary === b.secondary && a.partOfSpeech === b.partOfSpeech;

/**
 * Migaku status of the looked-up word, with buttons to change it. Shown at the
 * top of the dictionary popup and sheet when the Migaku integration is on.
 */
const MigakuWordBar: React.FC<MigakuWordBarProps> = ({ word, range }) => {
  const _ = useTranslation();
  const migaku = useSettingsStore((state) => state.settings?.migaku);
  const ready = !!migaku && isMigakuReady(getMigakuSettings());
  const [candidates, setCandidates] = useState<MigakuWord[]>([]);
  const [selected, setSelected] = useState(0);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const bar = useRef<HTMLDivElement>(null);
  const request = useRef(0);
  const trimmed = word.trim();
  useEffect(() => {
    request.current++;
    setCandidates([]);
    if (!ready || !trimmed) return;
    let cancelled = false;
    setSelected(0);
    setBusy(true);
    setMessage(_('Looking up in Migaku…'));
    const { text, at, length } = resolveContext(range, trimmed);
    resolveWord(getMigakuSettings(), text, at, length)
      .then((words) => {
        if (cancelled) return;
        setCandidates(words);
        setSelected(words.length === 1 ? 0 : -1);
        setMessage(words.length ? '' : _('Migaku has no entry for this selection'));
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setMessage(
          error instanceof MigakuError && error.status === 409
            ? _('Migaku found more than one reading for this word')
            : error instanceof Error
              ? error.message
              : String(error),
        );
      })
      .finally(() => !cancelled && setBusy(false));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, trimmed, range, migaku?.language, migaku?.url, migaku?.token]);

  const current = candidates[selected];
  const shortcuts = ready && !!migaku?.wordShortcuts;
  useEffect(() => {
    if (!shortcuts || !current || busy) return;
    const onKey = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.repeat ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.shiftKey
      )
        return;
      // A scripted EPUB must not be able to issue edits through its own events.
      if (event.currentTarget !== window && !event.isTrusted) return;
      const target = event.composedPath()[0] as HTMLElement | undefined;
      if (
        target?.isContentEditable ||
        target?.closest?.('input, textarea, select, [role="textbox"], [role="combobox"]')
      )
        return;
      const key = event.key.toUpperCase();
      if (!/^[KLUIT]$/.test(key)) return;
      const button = bar.current?.querySelector<HTMLButtonElement>(
        '[aria-keyshortcuts="' + key + '"]',
      );
      if (!button || button.disabled) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      button.click();
    };
    const frame = range?.startContainer.ownerDocument?.defaultView;
    window.addEventListener('keydown', onKey, true);
    if (frame && frame !== window) frame.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      if (frame && frame !== window) frame.removeEventListener('keydown', onKey, true);
    };
  }, [shortcuts, current, busy, range]);

  if (!ready) return null;

  const save = async (change: { status: MigakuStatus } | { tracked: boolean }) => {
    if (busy || !current || ('status' in change && current.status === change.status)) return;
    const connection = getMigakuSettings();
    if (
      connection.token !== migaku.token ||
      connection.url !== migaku.url ||
      connection.language !== current.language ||
      !isMigakuReady(connection)
    )
      return;
    const id = request.current;
    setBusy(true);
    try {
      const saved = await updateWord(connection, current, change);
      if (id === request.current)
        setCandidates((list) => list.map((w) => (sameIdentity(w, saved) ? saved : w)));
      eventDispatcher.dispatch(MIGAKU_STATUS_CHANGED);
    } catch (error) {
      eventDispatcher.dispatch('toast', {
        type: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      if (id === request.current) setBusy(false);
    }
  };

  const statusLabel: Record<MigakuStatus, string> = {
    UNKNOWN: _('Unknown'),
    LEARNING: _('Learning'),
    KNOWN: _('Known'),
    IGNORED: _('Ignored'),
  };

  return (
    <div
      className='border-base-200 flex flex-wrap items-center gap-2 border-b px-4 pb-2 text-sm'
      ref={bar}
      data-migaku-word-bar
    >
      <span className='text-base-content/70 font-medium'>{_('Migaku')}</span>
      {current && candidates.length === 1 && (current.secondary || current.term !== trimmed) && (
        <span className='text-base-content/80 text-sm' lang={current.language}>
          {[current.term, current.secondary].filter(Boolean).join(' · ')}
        </span>
      )}
      {candidates.length > 1 && (
        <select
          className='select select-xs eink-bordered max-w-[12rem]'
          disabled={busy}
          value={selected}
          onChange={(e) => setSelected(Number(e.target.value))}
          aria-label={_('Reading')}
        >
          <option value={-1} disabled>
            {_('Choose a reading')}
          </option>
          {candidates.map((w, i) => (
            <option key={`${w.term}|${w.secondary}|${w.partOfSpeech}`} value={i}>
              {[w.term, w.secondary, w.partOfSpeech].filter(Boolean).join(' · ')}
            </option>
          ))}
        </select>
      )}
      {candidates.length ? (
        <div className='flex flex-wrap items-center gap-1'>
          {STATUSES.map((status) => (
            <button
              key={status}
              type='button'
              disabled={busy || !current}
              aria-keyshortcuts={shortcuts ? SHORTCUT[status] : undefined}
              aria-pressed={current?.status === status}
              onClick={() => save({ status })}
              className={clsx(
                'btn btn-xs eink-bordered',
                current?.status === status ? 'btn-contrast' : 'btn-ghost',
              )}
            >
              <span
                aria-hidden='true'
                className='size-1.5 shrink-0 rounded-full'
                style={{ backgroundColor: STATUS_COLOR[status] }}
              />
              {statusLabel[status]}
            </button>
          ))}
          <button
            type='button'
            disabled={busy || !current}
            aria-keyshortcuts={shortcuts ? 'T' : undefined}
            aria-pressed={current?.tracked}
            onClick={() => save({ tracked: !current?.tracked })}
            className={clsx(
              'btn btn-xs eink-bordered',
              current?.tracked ? 'btn-contrast' : 'btn-ghost',
            )}
          >
            <svg aria-hidden='true' viewBox='0 0 24 24' className='size-4'>
              <path
                d={PAW}
                fill={current?.tracked ? 'currentColor' : 'none'}
                stroke='currentColor'
                strokeWidth={current?.tracked ? 0 : 1.5}
              />
            </svg>
            {current?.tracked ? _('Untrack') : _('Track')}
          </button>
        </div>
      ) : (
        <span className='text-base-content/60 text-xs'>{message}</span>
      )}
    </div>
  );
};

export default MigakuWordBar;
