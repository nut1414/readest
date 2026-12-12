'use client';

import clsx from 'clsx';
import React, { useEffect, useState } from 'react';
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

  const trimmed = word.trim();
  useEffect(() => {
    if (!ready || !trimmed) return;
    let cancelled = false;
    setCandidates([]);
    setSelected(0);
    setBusy(true);
    setMessage(_('Looking up in Migaku…'));
    const { text, at, length } = resolveContext(range, trimmed);
    resolveWord(getMigakuSettings(), text, at, length)
      .catch((error: unknown) => {
        // A span the proxy can't place: retry with the word alone.
        if (error instanceof MigakuError && error.status === 409) throw error;
        if (text === trimmed) throw error;
        return resolveWord(
          getMigakuSettings(),
          trimmed,
          0,
          new TextEncoder().encode(trimmed).length,
        );
      })
      .then((words) => {
        if (cancelled) return;
        setCandidates(words);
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
  }, [ready, trimmed, range]);

  if (!ready) return null;
  const current = candidates[selected];

  const save = async (change: { status: MigakuStatus } | { tracked: boolean }) => {
    if (!current) return;
    setBusy(true);
    try {
      const saved = await updateWord(getMigakuSettings(), current, change);
      setCandidates((list) => list.map((w) => (sameIdentity(w, saved) ? saved : w)));
      eventDispatcher.dispatch(MIGAKU_STATUS_CHANGED);
    } catch (error) {
      eventDispatcher.dispatch('toast', {
        type: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setBusy(false);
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
      data-migaku-word-bar
    >
      <span className='text-base-content/70 font-medium'>{_('Migaku')}</span>
      {candidates.length > 1 && (
        <select
          className='select select-xs eink-bordered max-w-[12rem]'
          value={selected}
          onChange={(e) => setSelected(Number(e.target.value))}
          aria-label={_('Reading')}
        >
          {candidates.map((w, i) => (
            <option key={`${w.term}|${w.secondary}|${w.partOfSpeech}`} value={i}>
              {[w.term, w.secondary, w.partOfSpeech].filter(Boolean).join(' · ')}
            </option>
          ))}
        </select>
      )}
      {current ? (
        <div className='flex flex-wrap items-center gap-1'>
          {STATUSES.map((status) => (
            <button
              key={status}
              type='button'
              disabled={busy}
              aria-pressed={current.status === status}
              onClick={() => save({ status })}
              className={clsx(
                'btn btn-xs eink-bordered',
                current.status === status ? 'btn-contrast' : 'btn-ghost',
              )}
            >
              {statusLabel[status]}
            </button>
          ))}
          <button
            type='button'
            disabled={busy}
            aria-pressed={current.tracked}
            onClick={() => save({ tracked: !current.tracked })}
            className={clsx(
              'btn btn-xs eink-bordered',
              current.tracked ? 'btn-contrast' : 'btn-ghost',
            )}
          >
            <svg aria-hidden='true' viewBox='0 0 24 24' className='size-4'>
              <path
                d={PAW}
                fill={current.tracked ? 'currentColor' : 'none'}
                stroke='currentColor'
                strokeWidth={current.tracked ? 0 : 1.5}
              />
            </svg>
            {current.tracked ? _('Tracked') : _('Track')}
          </button>
        </div>
      ) : (
        <span className='text-base-content/60 text-xs'>{message}</span>
      )}
    </div>
  );
};

export default MigakuWordBar;
