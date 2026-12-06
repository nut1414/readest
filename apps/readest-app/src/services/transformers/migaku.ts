import { getMigakuSettings } from '@/plugins/migaku/client';
import { wrapRubyBases } from '@/plugins/migaku/text';
import type { Transformer } from './types';

/**
 * Readies ruby base text for Migaku page marks while the section loads. Runs
 * whenever Migaku is on, marks or not, so turning marks on mid-chapter works.
 */
export const migakuTransformer: Transformer = {
  name: 'migaku',

  transform: async (ctx) => {
    if (!getMigakuSettings().enabled || !/<ruby\b/i.test(ctx.content)) return ctx.content;
    return wrapRubyBases(ctx.content);
  },
};
