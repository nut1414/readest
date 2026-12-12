'use client';

import { useEffect } from 'react';
import { useThemeStore } from '@/store/themeStore';
import { useReaderStore } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';
import { eventDispatcher } from '@/utils/event';
import { MigakuMarks } from '@/plugins/migaku/marks';

export const MIGAKU_STATUS_CHANGED = 'migaku-status-changed';

/** Keeps Migaku word marks on the book's visible page. Renders nothing. */
const MigakuMarksLayer: React.FC<{ bookKey: string }> = ({ bookKey }) => {
  const view = useReaderStore((state) => state.getView(bookKey));
  const dark = useThemeStore((state) => state.isDarkMode);
  const migaku = useSettingsStore((state) => state.settings?.migaku);

  useEffect(() => {
    if (!view || !migaku?.enabled) return;
    const marks = new MigakuMarks(
      () => view.lastLocation?.range,
      () => !!useReaderStore.getState().getViewSettings(bookKey)?.isEink,
      (message) => eventDispatcher.dispatch('toast', { type: 'error', message }),
      (doc) => {
        const content = view.renderer.getContents().find((entry) => entry.doc === doc);
        return (content?.overlayer as { element?: SVGSVGElement } | undefined)?.element;
      },
      dark,
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Page turns and relayouts settle in bursts; analyze once they stop.
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(() => marks.refresh(), 150);
    };
    const invalidate = () => marks.invalidate();
    view.addEventListener('relocate', schedule);
    view.renderer.addEventListener('stabilized', schedule);
    eventDispatcher.on(MIGAKU_STATUS_CHANGED, invalidate);
    schedule();
    return () => {
      clearTimeout(timer);
      view.removeEventListener('relocate', schedule);
      view.renderer.removeEventListener('stabilized', schedule);
      eventDispatcher.off(MIGAKU_STATUS_CHANGED, invalidate);
      marks.dispose();
    };
  }, [view, bookKey, migaku, dark]);

  return null;
};

export default MigakuMarksLayer;
