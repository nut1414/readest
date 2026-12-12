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
| Orange underline | Learning, including tracked learning words |
| Lavender underline | Tracked unknown |
| Purple paw | Tracked, independent of learning status |
| No underline | Known, ignored or unresolved |

The colors follow Migaku 1.33.0.5. Adjacent words have separate rounded bars.
A tracked word has one small paw even across a line break or several ruby bases.
With **Highlight Instead of Underline** on, a light tint replaces the bar.
E-ink uses dotted, dashed and solid monochrome lines. In vertical text the marks
sit on the left, clear of furigana.

Select a word to open the dictionary. The **Migaku** row at the top shows its
status; tap **Unknown**, **Learning**, **Known**, **Ignored** or **Track** to
change it. When Migaku has several readings, pick one from the list first.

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

## Sideload build

`scripts/build-ios-sideload.sh` builds an unsigned IPA into `dist/` at the repo
root. Sign and install it with Sideloadly or AltStore.
