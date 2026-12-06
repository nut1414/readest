import { getMigakuSettings, isMigakuReady } from '@/plugins/migaku/client';
import { wrapRubyBases } from '@/plugins/migaku/text';
import type { Transformer } from './types';

/** Readies ruby base text for Migaku page marks while the section loads. */
export const migakuTransformer: Transformer = {
  name: 'migaku',

  transform: async (ctx) => {
    const settings = getMigakuSettings();
    if (!isMigakuReady(settings) || !settings.showMarks || !/<ruby\b/i.test(ctx.content)) {
      return ctx.content;
    }
    return wrapRubyBases(ctx.content);
  },
};
