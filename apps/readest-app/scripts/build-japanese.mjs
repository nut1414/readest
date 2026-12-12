// Build-time only. The redistributed, reindexed data remains CC BY-SA 4.0.
// © Electronic Dictionary Research and Development Group, via scriptin/jmdict-simplified.
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { unzipSync } from 'fflate';

const release = '3.6.2+20261208010459';
const cache = '.cache/japanese';
const sources = [
  ['jmdict', 'jmdict-eng', '7588faf8783b5b99f3b8da6c0e2a6219038e38369081c36a25c81b1a58bbfa32'],
  ['jmnedict', 'jmnedict-all', 'd13502de1310b5ff7665f9f9172129ab6a726ca13764c3193732f31acea87a35'],
];

async function archive(name, hash) {
  const file = name + '-' + release + '.json.zip';
  const path = cache + '/' + file;
  const valid = (bytes) => createHash('sha256').update(bytes).digest('hex') === hash;
  const existing = await readFile(path).catch(() => null);
  if (existing && valid(existing)) return existing;
  const url =
    'https://github.com/scriptin/jmdict-simplified/releases/download/' +
    encodeURIComponent(release) +
    '/' +
    encodeURIComponent(file);
  const response = await fetch(url);
  if (!response.ok) throw new Error('Dictionary download failed: ' + response.status + ' ' + file);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!valid(bytes)) throw new Error('Dictionary checksum mismatch: ' + file);
  await writeFile(path, bytes);
  return bytes;
}

function convert(word, entries) {
  // Keep restricted readings and senses attached to the corresponding spellings.
  const permits = (list, key) => list.includes('*') || list.includes(key);
  for (const form of [...word.kanji, ...word.kana]) {
    const isReading = word.kana.includes(form);
    const written = isReading
      ? word.kanji.filter((k) => permits(form.appliesToKanji, k.text))
      : [form];
    const readings = isReading
      ? [form]
      : word.kana.filter((r) => permits(r.appliesToKanji, form.text));
    const senses = word.sense
      ? word.sense
          .filter(
            (s) =>
              (s.appliesToKanji.includes('*') ||
                written.some((k) => permits(s.appliesToKanji, k.text))) &&
              (s.appliesToKana.includes('*') ||
                readings.some((r) => permits(s.appliesToKana, r.text))),
          )
          .map((s) => [
            [...s.partOfSpeech, ...s.field, ...s.misc, ...s.dialect],
            s.gloss.map((g) => g.text),
          ])
      : word.translation.map((s) => [s.type, s.translation.map((g) => g.text)]);
    if (!senses.length) continue;
    const key = form.text.normalize('NFKC');
    const rows = entries.get(key) ?? [];
    rows.push([
      written.map((k) => k.text).join('、'),
      readings.map((r) => r.text).join('、'),
      senses,
      form.common ? 1 : 0,
    ]);
    entries.set(key, rows);
  }
}

async function build(id, name, hash) {
  const zip = await archive(name, hash);
  const [bytes] = Object.values(unzipSync(zip));
  const { words, tags, dictDate: date } = JSON.parse(new TextDecoder().decode(bytes));
  const entries = new Map();
  const count = words.length;
  for (const word of words) convert(word, entries);
  if (count < (id === 'jmdict' ? 200000 : 700000))
    throw new Error('Incomplete dictionary: ' + name);
  const dir = 'out/japanese/' + id;
  await mkdir(dir, { recursive: true });
  // UTF-16 order matches JS string comparisons in both WKWebView and Android.
  const keys = [...entries.keys()].sort();
  const starts = [];
  for (let i = 0; i < keys.length; i += 1024) {
    const shard = Object.fromEntries(keys.slice(i, i + 1024).map((key) => [key, entries.get(key)]));
    await writeFile(dir + '/' + starts.length + '.json', JSON.stringify(shard));
    starts.push(keys[i]);
  }
  await writeFile(dir + '/index.json', JSON.stringify({ release, date, count, starts, tags }));
  console.log(id, date, count, 'entries,', keys.length, 'keys,', starts.length, 'shards');
}

await mkdir(cache, { recursive: true });
for (const source of sources) await build(...source);
