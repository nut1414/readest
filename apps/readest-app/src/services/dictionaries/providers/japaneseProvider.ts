import {
  dictionaryForms,
  wordClassesOf,
  type WordClass,
} from '@johnmorrisdotca/hikidashi/deinflect';
import type { DictionaryProvider } from '../types';

type Sense = [tags: string[], glosses: string[]];
type Entry = [written: string, reading: string, senses: Sense[], common: number];
type Shard = Record<string, Entry[]>;
type Index = { starts: string[]; tags: Record<string, string> };

// Keep the exact spelling first. Only relax emphatic hiragana on a miss,
// without swallowing the long vowels in katakana words or changing names.
function* forms(term: string, names: boolean): Generator<{ base: string; wordClass?: WordClass }> {
  yield { base: term };
  if (names || term.length > 256) return;
  yield* dictionaryForms(term);
  const plain = term.replace(/(\p{Script=Hiragana})[ー〜～]+(?=[いく]|$)/gu, '$1');
  if (plain !== term) {
    yield { base: plain };
    yield* dictionaryForms(plain);
  }
}

// The index holds the first key of each shard, in JavaScript string order.
function shardFor(starts: string[], term: string) {
  let low = 0;
  let high = starts.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (starts[mid]! <= term) low = mid + 1;
    else high = mid;
  }
  return low - 1;
}

function render(container: HTMLElement, entries: Entry[], tags: Index['tags'], names: boolean) {
  const doc = container.ownerDocument;
  const content = doc.createDocumentFragment();
  const more = doc.createElement('details');
  const summary = doc.createElement('summary');
  summary.textContent = '+' + (entries.length - 5);
  more.append(summary);
  entries.forEach(([written, reading, senses], i) => {
    const section = doc.createElement('section');
    section.className = 'mb-2';
    const title = doc.createElement('strong');
    title.lang = 'ja';
    title.textContent = written && reading ? written + '【' + reading + '】' : written || reading;
    section.append(title);
    for (const [labels, glosses] of senses) {
      const line = doc.createElement('div');
      if (labels.length) {
        const tag = doc.createElement('small');
        tag.className = 'opacity-70';
        const expanded = labels.map((label) => tags[label] ?? label).join(', ');
        tag.title = expanded;
        tag.textContent = (names ? expanded : labels.join(', ')) + ' · ';
        line.append(tag);
      }
      line.append(glosses.join('; '));
      section.append(line);
    }
    (i < 5 ? content : more).append(section);
  });
  if (entries.length > 5) content.append(more);
  container.replaceChildren(content);
}

export function createJapaneseProvider(id: string, label: string): DictionaryProvider {
  const names = label === 'JMnedict';
  const base = '/japanese/' + label.toLowerCase() + '/';
  const read = async <T>(file: string): Promise<T> => {
    const response = await fetch(base + file + '.json');
    if (!response.ok) throw new Error('Missing bundled dictionary file ' + file);
    return response.json();
  };
  let index: Promise<Index> | undefined;
  const shards = new Map<number, Promise<Shard>>();
  // Requests are shared between successive selections. Cancel rendering per caller.
  function loadShard(number: number) {
    const pending =
      shards.get(number) ??
      read<Shard>(String(number)).catch((error) => {
        if (shards.get(number) === pending) shards.delete(number);
        throw error;
      });
    shards.delete(number);
    shards.set(number, pending);
    if (shards.size > 4) shards.delete(shards.keys().next().value!);
    return pending;
  }

  return {
    id,
    label,
    kind: 'builtin',
    async lookup(query, { container, signal, lang }) {
      const term = query.trim().normalize('NFKC');
      const empty = { ok: false, reason: 'empty' } as const;
      if (
        signal.aborted ||
        !term ||
        (!lang?.startsWith('ja') &&
          !/[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}]/u.test(term))
      )
        return empty;
      try {
        index ??= read<Index>('index').catch((error) => {
          index = undefined;
          throw error;
        });
        const { starts, tags } = await index;
        for (const { base, wordClass } of forms(term, names)) {
          if (signal.aborted) return empty;
          const number = shardFor(starts, base);
          if (number < 0) continue;
          const shard = await loadShard(number);
          if (signal.aborted) return empty;
          if (!Object.hasOwn(shard, base)) continue;
          const matches = shard[base]!.filter(
            ([, , senses]) =>
              !wordClass ||
              senses.some(([labels]) => wordClassesOf(base, labels).includes(wordClass)),
          );
          if (!matches.length) continue;
          matches.sort((a, b) => b[3] - a[3]);
          render(container, matches, tags, names);
          if (term !== base) {
            const form = container.ownerDocument.createElement('div');
            form.className = 'mb-1 text-sm opacity-75';
            form.lang = 'ja';
            form.textContent = term + ' → ' + base;
            container.prepend(form);
          }
          return { ok: true, headword: base, sourceLabel: label };
        }
        return empty;
      } catch {
        return { ok: false, reason: 'error' };
      }
    },
    dispose() {
      index = undefined;
      shards.clear();
    },
  };
}
