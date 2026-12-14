# Migaku word progress

A port of the KOReader `migaku.koplugin` to Readest. It talks to a self-hosted
[Migaku proxy](https://github.com/nut1414/migaku-proxy) and needs a proxy build
with `POST /v1/pages/analyze`, `POST /v1/pages/resolve` and `PATCH /v1/word`.

## Set up

Settings → Integrations → Language Learning → **Migaku**. Keep the suggested gateway or enter your own proxy URL. Open **Manage API keys**, sign in through Cloudflare Access and create a key for this reader. Paste it in **API key** (existing reader tokens also work), choose the Migaku language code (`ja` for Japanese),
then **Test Connection** and **Save**. The same page turns the integration and
its page marks on or off, switches between underline and highlight marks, and
can accept a self-signed certificate.

The native apps send requests through Tauri's HTTP client, so the proxy needs no
CORS headers and plain `http://` works on iOS. The web build would need CORS.

## On the page

| Mark | Meaning |
| --- | --- |
| Rose underline | Unknown |
| Orange underline | Learning, with a small check unless the tracking paw is shown |
| Lavender underline | Tracked unknown |
| Purple paw | Tracked, independent of learning status |
| No underline | Known, ignored or unresolved |

The colors follow Migaku 1.33.0.5. Adjacent words have separate rounded bars.
A tracked word has one small paw even across a line break or several ruby bases.
With **Highlight Instead of Underline** on, a light tint replaces the bar.
E-ink uses dotted, dashed and solid monochrome lines. In vertical text the marks
sit on the left, clear of furigana.

In **Page marks**, turn unknown and learning bars on or off independently.
**Tracked words only** filters both bars and highlights. **Tracking paw** can be
off, small, default or large. To see only paws, turn off both kinds of bars.
**Learning checkmarks** hides or shows the small check independently of the
orange bar. **Underline weight** adjusts the stroke. Turn **Analyze ahead** off to send
only paragraphs intersecting the current page. With both bars and the paw off,
the reader skips automatic page analysis.

To open definitions with one tap, enable **Tap marked words** in **Page marks**.
Tap the base text of a marked word. Migaku supplies the exact word boundaries,
including across ruby bases. Unmarked text and margins keep their usual tap
actions. You can still select text manually.

The **Migaku** row in the dictionary shows the resolved word and reading.
Choose a reading first if Migaku returns several matches. Tap **Unknown**,
**Learning**, **Known**, **Ignored**, **Track** or **Untrack** to change progress.

**Word shortcuts** is off by default. When enabled, use **K** for Known, **L**
for Learning, **U** for Unknown, **I** for Ignored and **T** to toggle tracking
while the dictionary is open. Shortcuts leave form controls alone.

## Offline Japanese dictionaries

The Android and iOS sideload builds include JMdict for Japanese words with
English definitions and JMnedict for proper names. Select a spelling or kana
reading in a book. JMdict uses Hikidashi for conjugations and shows the
original expression alongside its dictionary form, for example 読んでいました → 読む.
It also retries stretched hiragana such as すっごーい. Both work from the
first launch without a Migaku account, download or import.

In **Manage Dictionaries**, drag the sources to change their order or switch
either one off. For local-only dictionary searches, also disable online
providers such as Wiktionary and Wikipedia. Migaku page analysis is a
separate network feature.

JMdict and JMnedict © [Electronic Dictionary Research and Development
Group](https://www.edrdg.org/edrdg/licence.html). The original data and the
reindexed lookup files are licensed under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).
The sideload scripts run `scripts/build-japanese.mjs` after the static export.
It verifies the SHA-256 hashes of the pinned [jmdict-simplified release](https://github.com/scriptin/jmdict-simplified/releases/tag/3.6.2%2B20261208010459),
caches both source archives in `.cache/japanese`, and indexes spellings,
readings, tags and glosses into sorted files under `out/japanese`.
Use `--reuse-frontend` on the second sideload script to package the same export.

## How it works

- `src/plugins/migaku/` holds the plugin: wire format (`protocol.ts`), HTTP
  client (`client.ts`), book text extraction without ruby readings (`text.ts`)
  and the page marks controller (`marks.ts`).
- Bars and paws share the reader's SVG overlay without taking taps or changing
  layout. Background tints use the CSS Custom Highlight API in the section iframe. WebKit paints a highlight on ruby
  base text only inside `<rb>`, so bare base text is wrapped in
  `<rb cfi-skip>`, which leaves CFIs unchanged.
- Text is analyzed per paragraph in requests of at most 8 KiB, visible
  paragraphs first and then about 8 KiB of lookahead. Results are cached by
  paragraph text for 10 minutes and dropped after a status change.

## Folder imports

In **Import Books → Import from folder**, select **Read books in place** and
**Create groups from subfolders**. View the library grouped by **Groups** to
browse the folder hierarchy. For example, a volume in
`Books/LN/JP/Series/05` keeps all five levels. When re-importing a registered
folder, **Apply structure to existing books** replaces manual grouping for
matching files. Leave it off to keep your existing groups.

Open **In-place imports** in the same dialog to browse by source path, even
for books imported flat. **Clear this folder** includes all its subfolders.
**Clear all imports** covers every registered in-place folder. Review the
count and confirm. This removes local library entries and disconnects the
selected roots. It stops overlapping watches, including any watched parent.
Original files, copied books, notes and cloud copies are preserved. A future
sync can restore synced entries.

## Sideload builds

On Android, `scripts/build-android-sideload.sh` builds a signed ARM64 APK
into `dist/`. Use JDK 21 and set `ANDROID_HOME` to an Android SDK with platform
36, build tools 36.0.0 and NDK 28.2.13676358. The package
`com.bilingify.readest.migaku` has its own library and can be installed alongside
Readest. Keep the private signing files in `~/.android/readest-migaku/` secure
and backed up to sign future updates with the same key.

`scripts/build-ios-sideload.sh` builds an unsigned IPA into `dist/` at the repo
root. To release a new iOS build of the same upstream version, set
`IOS_BUILD_NUMBER` to a higher integer when building and checking the IPA.
The default is 1. Keep ReadestWidget and ShareExtension when signing in Feather, Sideloadly
or AltStore.

### Feather release check

After packaging, use the Feather skill to validate the device IPA against the
[shared source](https://feather.loopback.observer/repo.json). Run this dry check
from the repository root on the Mac with Python 3.11 or newer.

```sh
version=$(node -p "require('./apps/readest-app/package.json').version")
python3 "$HOME/.agents/skills/feather/scripts/feather.py" \
  "dist/Readest-Migaku-$version-build${IOS_BUILD_NUMBER:-1}-unsigned.ipa" \
  --icon data/icons/readest-book.png --name "Readest Migaku" \
  --description "Read EPUB books with Migaku word tracking, offline Japanese definitions and proper names from JMdict and JMnedict."
```

Feather downloads are public and persistent. Only add `--publish` when a public
Feather release is explicitly requested and the bundled configuration has been
checked for secrets. The helper merges by bundle ID and verifies the download.
Keep existing apps and versions in the shared source. A new build with changed
bytes needs a higher version or build number across the app and both extensions.
