# Architecture

CodeToFrame turns a rendered web page into native Figma layers without a Figma
plugin, a server, or an upload. A Chrome extension reads the page in the browser
tab, a Rust engine compiled to WebAssembly converts it into Figma's own clipboard
payload, and `Ctrl+V` in Figma Desktop does the rest.

![CodeToFrame architecture: Chrome tab -> CodeToFrame extension (content script + Rust/WASM engine) -> clipboard -> Figma Desktop](assets/architecture.svg)

## Pipeline

### 1. Capture — content script (`extension/`)

The extension declares no static `content_scripts` and no `host_permissions`.
`background.js` injects `wasm.js`, `dom-to-scene.js` and `content.js` into the
active tab only when the user triggers a capture (`Ctrl+Shift+E`, the popup
button, or the page context menu), using the `activeTab` permission.

`dom-to-scene.js` walks the rendered DOM and builds a JSON scene:

- **Viewport frame and scrolling.** A whole-page capture (the root is
  `document.body` or `document.documentElement` — the popup, shortcut and
  context-menu path — and `options.viewport !== false`) is framed at the
  browser viewport: the root frame is
  `documentElement.clientWidth x clientHeight` (falling back to `innerWidth`
  / `innerHeight`), filled with the body background, then the html background,
  then `#ffffff`, and its children keep page coordinates with origin `0,0`.
  When the page's `scrollWidth` / `scrollHeight` exceeds the viewport, the
  root frame gets `clip: true` and `scroll: "vertical"`, `"horizontal"` or
  `"both"`; a page that fits carries no scroll fields. A `position: fixed`
  element whose containing block is the viewport (no transformed, filtered,
  contained, `container-type` or `will-change` ancestor) is hoisted out of the
  DOM tree to the **last** children of the root frame, translated by
  `-scrollX / -scrollY` and marked `scrollBehavior: "fixed"` — only when the
  frame actually scrolls. A `position: sticky` element whose nearest scroll
  container is the page is flagged `scrollBehavior: "sticky"` on a vertically
  scrolling frame. `options.viewport: false`, and capturing a single element,
  restore the old full-page root frame.
- **Layers.** Boxes become `frame` / `rect` elements with fills, corner radius,
  borders, shadows and opacity from computed styles. Inline text stays inside its
  paragraph as one text block. A border whose visible sides share one colour and
  a strokeable style (`solid`, `dashed`, `dotted`) is an engine stroke; mixed
  colours/styles, `double`, `groove`/`ridge`/`inset`/`outset` and CSS `outline`
  become synthetic bar-rect children of the element (top/bottom full width,
  left/right between them; `double` is two bars of `w/3` with a `w/3` gap).
  `::before` / `::after` pseudo-elements are read from `getComputedStyle(el,
  pseudo)`: inline generated text is folded into the host's text run in reading
  order, positioned or block pseudos become child nodes (background, radius,
  border, shadow, text, `content: url()` image) placed against the nearest
  positioned ancestor (the host included) or the host's content box.
- **Text.** Each text node carries its string, font stack, weight, style, size,
  line height, measured ascent/baseline, alignment and the browser's line breaks.
  `<br>` becomes `\n` (capped at two in a row), `white-space: pre` / `pre-wrap`
  / `break-spaces` keep source whitespace and newlines, `pre-line` keeps
  newlines only; `pre` and `nowrap` send no wrapping width. Inline children are
  folded only when everything inside them is inline text (a wrapper holding an
  icon, image or block child becomes a frame, so nothing is dropped), and text
  origins are measured from the folded text nodes themselves. Single-line labels
  in snug boxes with equal side padding (badges, pills) are centred inside the
  content box.
- **Page fonts.** `@font-face` rules are collected from same-origin `<style>` and
  `<link>` CSSOM, following `@import` and nested `@media` / `@supports`, and from
  the CSS text of CORS-enabled cross-origin stylesheets. A text node's candidates
  are chosen by computed `font-family` order, weight distance to the rule's range,
  exact style (`italic`/`oblique` only match a declared non-normal face) and
  `unicode-range` coverage. `src` prefers WOFF2, then WOFF, then SFNT; `local()`,
  EOT and SVG sources are skipped. Fonts are fetched with `credentials: "omit"`,
  keyed by the SHA-1 of their bytes, and only the fonts referenced by a text node
  are copied into the scene's top-level `fonts` bank.
- **Images.** Visible `<img>` sources, CSS `background-image: url(...)` layers
  and `content: url(...)` pseudos are fetched, hashed with SHA-1 and stored in
  the top-level `images` map. External SVG is rasterised to PNG, upscaled by
  `min(4, max(1, 128 / longestSide))` for small icons.
- **Inline SVG.** A simple inline `<svg>` (solid fill/stroke `path`, `rect`,
  `circle`, `ellipse`, `line`, `polygon`, `polyline`, translated or scaled
  `<g>`) becomes `vector` children of the `<svg>` box's `FRAME`: one Figma
  `VECTOR` node per painted shape, with a vector network (vertices, straight
  and cubic segments, regions of closed-subpath segment indices, even-odd
  holes as two loops in one region; a subpath that returns to its start within
  1e-6 snaps its last vertex onto the start before rounding, and a network
  that still fails the closure check falls back to the raster). Anything the
  vector path cannot represent
  exactly — gradient or pattern paints, `<use>`, `<text>`, `<image>`, opacity,
  rotation/skew, masks, clip paths, filters, filled open subpaths, more than
  24 shapes — takes the raster path: the visible outermost inline `<svg>` is
  cloned with its computed presentation properties baked in as attributes,
  `<use href="#id">` targets and `url(#id)` references (gradients, clips,
  masks, filters, patterns) copied into a generated `<defs>`, serialised and
  drawn through a blob URL into a canvas at 4x its CSS box (max 1024 px), then
  hashed into the same image bank. Identical markup at the same CSS size is
  rasterised once; only used hashes are copied into the scene. The DOM
  children of an `<svg>` are never walked as boxes.
- **Limits.** Scenes are capped at 2000 elements and 48 levels deep
  (`stats.truncated`), 40 font files (2.5 MB each, 8 MB total), 120 images
  (4 MB each, 16 MB total) and 150 inline SVGs. At most 2 faces per family and
  4 candidates per text node are considered.

The page's own URL and cookies never travel with the payload; cross-origin
resources that refuse CORS are skipped and counted in the capture stats.

### 2. Rust engine (`crates/core`)

The same crate builds as a native library for the CLI and as
`wasm32-unknown-unknown` for the extension. It exports a plain C ABI — no
`wasm-bindgen` step.

- **Text layout.** Lines are broken from the browser's line breaks, content width
  and line-height, using the chosen font's advances and kerning. Alignment
  (left/center/right) offsets each line by its visible width. Baseline placement
  uses the measured browser ascent.
- **Fonts.** Outlines come from the font file itself:
  - TrueType `glyf` (including composite glyphs), static and variable;
  - CFF 1 (`CFF ` table: Type 2 charstrings, local/global subroutines, plain and
    CID-keyed `FDArray`/`FDSelect`; cubics converted to quadratic segments);
  - `.ttc` collections (first face);
  - WOFF 1 (per-table zlib, sfnt rebuilt) and WOFF 2 (brotli + `glyf`/`loca`
    reconstruction);
  - variable TrueType fonts with a `wght` axis, instanced at the node's CSS weight
    with `skrifa` (unhinted outlines, rounded advances) and GPOS `kern` variation
    deltas from the font's `ItemVariationStore`.

  One face is chosen per text node: the first candidate covering every
  non-whitespace character wins, otherwise bundled Inter if it covers the text,
  otherwise the best-covering candidate. Characters missing from the chosen font
  are dropped with a warning instead of being drawn as tofu.
- **Kerning.** The `GPOS` `kern` feature's pair positioning (lookup type 2,
  formats 1 and 2, directly or through type 9 extension lookups; first matching
  subtable wins, separate lookups add up, XAdvance only). Fonts without a GPOS
  `kern` feature fall back to the legacy `kern` table. Contextual kerning that
  depends on `GSUB` or mark attachment is not applied.
- **Paints and effects.** Gradients (linear, radial, conic and the three
  `repeating-*` forms, any stops, per-stop alpha, colour hints, and `in <colour-space>`
  interpolation across 16 CSS colour spaces) are converted in the DOM converter
  into Figma paint stops and transforms. Images become `IMAGE` paints backed by
  `Message.blobs`; `box-shadow` becomes `DROP_SHADOW` / `INNER_SHADOW` effects;
  borders become strokes with dash patterns and independent side weights.
- **Vector networks.** `scene/vector.rs` encodes and decodes the
  `vectorData.vectorNetworkBlob` layout (vertex and segment tables, regions as
  `styleID << 1 | windingBit` with loops of segment indices, trailing zero
  word) and validates every network — indices in range, each loop a closed
  chain of segments — before `emit_vector` clones the `VECTOR` template and
  pushes the blob; the converter mirrors the same check in JS
  (`vectorLayerValid`) so a bad shape falls back to the raster instead of
  failing the capture. Proven in Figma Desktop on a fixture and on the live
  GitHub page (53 `VECTOR` nodes): paste + copy-back byte-identical.
- **Prototype scrolling and layer order.** `scene/mod.rs` models Figma's
  prototype fields with two enums: `ScrollDirection` (`None`, `Horizontal`,
  `Vertical`, `Both`; `scrollDirection` enum 0..3, kiwi tag 159) and
  `ScrollBehavior` (`Scrolls`, `Fixed`, `Sticky`; `scrollBehavior` enum 0..2,
  tag 186, where fixed is `FIXED_WHEN_CHILD_OF_SCROLLING_FRAME` and sticky is
  `STICKY_SCROLLS`). `Frame` carries `scroll`, `clip` and `scroll_behavior`;
  `Rect`, `VectorSpec` and `TextSpec` carry `scroll_behavior`. Only
  non-default values are written on the node: `clip: true` turns the FRAME
  template's `frameMaskDisabled` off (Clip content on), a `scroll` direction
  adds `scrollDirection`, and a behavior other than `Scrolls` adds
  `scrollBehavior`. `wasm.rs` reads `scroll`, `clip` and `scrollBehavior` from
  the scene JSON. Every node's `parentIndex.position` is the key
  `position_key(index, count)` — a base-94 number over the printable range
  `!`..`~`, fixed width per parent: one digit up to 94 children, two digits
  beyond (index 0 -> `!!`, 93 -> `!~`, 94 -> `"!`, 95 -> `""`). The canvas
  keeps `"!"`. Figma Desktop keeps distinct position keys on paste; when all
  siblings share `"!"` it re-indexes them and moves the first child to the
  top, which pulls fixed children out of the trailing slots they need, so
  the distinct keys are what make fixed children survive paste. `emit_frame`,
  `emit_rect`, `emit_text` and `emit_vector` take the `position: &str` key
  from their parent.
- **Encoding.** The scene is encoded as a `fig-kiwi` message: a kiwi schema plus
  the message data, with glyph outlines, `derivedTextData`, paints and blobs, and
  the Figma layer metadata (`fontName`, `fontMetaData`, style overrides).

### 3. Clipboard (`extension/content.js`, `extension/background.js`, `extension/offscreen.js` + `extension/wasm.js`)

The engine writes an HTML clipboard payload in Figma's paste format: a
`data-buffer` attribute holding the base64-encoded fig-kiwi message. The content
script extracts the fragment between the Figma markers and sends the HTML and
the plain text to the background service worker (`copy-html`). The service
worker writes them through an offscreen document (`extension/offscreen.html`,
reason `CLIPBOARD`, the `offscreen` permission): a `copy` event handler calls
`clipboardData.setData("text/html", ...)` and `setData("text/plain", ...)`, and
`document.execCommand("copy")` runs it. The offscreen document has the
extension's `clipboardWrite` permission and needs neither page focus nor a user
gesture, so a capture started from the popup works while the popup window holds
focus. If the background path fails, the content script falls back to
`navigator.clipboard.write` on the page, which works when the page is focused.

### 4. Paste - Figma Desktop and Figma in the browser

`Ctrl+V` on a Figma canvas — in the desktop app or in a design file at
`figma.com` — reads the clipboard HTML, decodes `data-buffer` and creates
native layers. Figma does not re-lay out pasted text: it renders the
glyph outlines, positions and advances carried in `derivedTextData`, which is why
fonts travel inside the payload.

## Why it is built this way

**Why WASM.** A browser extension cannot run a native binary. Rust compiled to
`wasm32-unknown-unknown` gives the same engine to the extension and the CLI, with
no server in between.

**Why the clipboard carries only a fragment.** Chrome always writes its own
CF_HTML header and treats the `text/html` you give it as page content. Handing it
a whole CF_HTML document gets that document wrapped inside another one. Sending
only the fragment lets Chrome write the header, and Figma reads the
`data-buffer` attribute after parsing. Chrome's `navigator.clipboard.write`
re-serialises the fragment (the markers end up as `&lt;!--(figma)`); the
offscreen `execCommand("copy")` path keeps the string verbatim, which is the
same shape Figma itself puts on the Windows clipboard (raw `<!--(figma)` markers
inside the attribute, `StartHTML` 105, `StartFragment` 141, UTF-8 BOM) and the
Rust decoder accepts both.

**Why the clipboard is written from an offscreen document.**
`navigator.clipboard.write` in a content script needs the page document to be
focused, and the action popup window takes that focus away — capturing from the
popup failed with `Clipboard was blocked: click the page once, then run the
capture again` until the user clicked the page. The service worker cannot do the
write itself: its `navigator.clipboard.write` rejects `text/html` (`Type
text/html not supported on write`), and in the offscreen document it rejects
with `Document is not focused`. `document.execCommand("copy")` with a `copy`
event handler is the extension-context path that writes `text/html` without
focus.

**Why zstd needs the one-shot compressor.** Figma writes *single-segment* zstd
frames (frame header `0x60`). A streaming encoder cannot know the input length up
front, so it writes a streaming frame (`0x00`), and Figma rejects it even though
the decompressed bytes are identical. The wasm build skips zstd entirely and uses
raw deflate for the message chunk, which Figma also accepts — proven by paste.

**Why fonts travel with the payload.** Figma renders the glyph outlines we send
rather than looking up fonts by name. A text layer therefore embeds the outlines
of the font it uses; for pages that is the matched `@font-face` face, and when no
page face fits, the bundled Inter faces.

## Repository layout

```
crates/core          the engine: kiwi codec, scene builder, font outlines and layout
crates/cli           `codeframe` command for inspection and round-trip testing
extension/           Chrome extension (MV3): content script, DOM converter, WASM glue, popup, offscreen clipboard writer
tools/               build, test and measurement harnesses (not shipped)
fixtures/template/   node attribute templates frozen from a real Figma capture
docs/                architecture, verification matrix, release notes, README images
spikes/              reverse-engineering notes and raw proof logs (STATUS-PASTE.md)
```

## Build and test

Requires Rust with the `wasm32-unknown-unknown` target and Node.js 22+.

```bash
npm run build      # build wasm into extension/codeframe_core.wasm
npm test           # wasm-feature and workspace Rust tests + DOM converter checks
npm run test:e2e   # load extension/ unpacked in a real Chrome, exercise shortcut + popup
```

`npm test` runs the `wasm` feature unit tests
(`cargo test -p codeframe-core --lib --features wasm,no-zstd`), the rest of the
workspace tests, and `tools/dom-convert-test.mjs`. The DOM converter test includes
a real second origin for cross-origin stylesheets and checks page `@font-face`
matching (variable weight ranges, static weights, declared and synthesized
italics, family/weight fallback, missing-family fallback, `unicode-range`, face
inventory and relative URL resolution).

`tools/build-extension.mjs --watch` rebuilds the wasm on save. The e2e harness
(`tools/extension-manifest-e2e.mjs`) loads the unpacked extension in a temporary
Chrome profile, verifies the page is not injected before capture, then runs both
the OS `Ctrl+Shift+E` shortcut and the popup button and decodes the resulting
Windows clipboard payload. Its fixture serves a variable `@font-face` file and
asserts the captured text node is labelled `Fixture Sans` Bold, carries seven
glyphs and uses the weight-700 advance (`A` = 0.573 em, not the variable file's
200 default and not Inter).
