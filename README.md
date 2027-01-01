<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/codetoframe-logo-horizontal-dark.svg">
    <img src="docs/brand/codetoframe-logo-horizontal.svg" alt="CodeToFrame — the page, as a frame" width="760">
  </picture>
</p>

<h1 align="center">CodeToFrame</h1>

<p align="center"><strong>Copy a rendered webpage and paste it into Figma Desktop or Figma in the browser as editable layers.</strong></p>

<p align="center">
  <a href="https://github.com/aindragt/CodeToFrame/releases/latest"><img alt="Release" src="https://img.shields.io/github/v/release/aindragt/CodeToFrame?label=release&color=1e6f50"></a>
  <a href="extension/manifest.json"><img alt="Version" src="https://img.shields.io/github/package-json/v/aindragt/CodeToFrame?label=version&color=d9730d"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-007ec6"></a>
  <a href="https://github.com/aindragt/CodeToFrame/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/aindragt/CodeToFrame/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <img alt="Platform: Chrome / Chromium desktop" src="https://img.shields.io/badge/platform-Chrome%20%2F%20Chromium%20desktop-546e7a">
  <img alt="Figma schema: v110" src="https://img.shields.io/badge/Figma%20schema-v110-6f42c1">
  <img alt="Engine: Rust → WebAssembly" src="https://img.shields.io/badge/engine-Rust%20%E2%86%92%20WebAssembly-b7410e">
  <img alt="Privacy: local only, no server" src="https://img.shields.io/badge/privacy-local%20only%2C%20no%20server-0f766e">
  <a href="https://github.com/aindragt/CodeToFrame/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/aindragt/CodeToFrame?color=bf8700"></a>
</p>

CodeToFrame is a Chrome extension backed by a Rust engine compiled to
WebAssembly. It turns the page in your browser tab into native Figma layers —
frames, text with real font outlines, gradients, shadows, borders, icons and
images — and writes them to the clipboard in Figma's own paste format. Press
`Ctrl+V` on a Figma canvas and the page appears as editable layers.

No Figma plugin, no CodeToFrame account, no server, no upload. Everything runs
locally in your browser.

## Quick start

1. **Install** — download the `codetoframe-extension-*.zip` asset from the
   [latest release](https://github.com/aindragt/CodeToFrame/releases/latest),
   unzip it, open `chrome://extensions`, turn on **Developer mode** and click
   **Load unpacked** on the unzipped folder ([details](#installation)).
2. **Capture** — open any page and press `Ctrl+Shift+E`, or click the
   CodeToFrame toolbar icon and press **Capture this page**
   ([details](#usage)).
3. **Paste** — in Figma Desktop or on `figma.com`, click the canvas and press
   `Ctrl+V`. The page lands as editable layers in a viewport-sized frame;
   select it and press **Present** to scroll the page inside it.

## Table of contents

- [Quick start](#quick-start)
- [Why CodeToFrame](#why-codetoframe)
- [Features](#features)
- [Release highlights](#release-highlights)
- [How it works](#how-it-works)
- [Installation](#installation)
- [Usage](#usage)
- [Known limitations](#known-limitations)
- [FAQ](#faq)
- [Development](#development)
- [Permissions & privacy](#permissions--privacy)
- [Documentation](#documentation)
- [License](#license)

## Why CodeToFrame

- **Editable layers, not a screenshot.** Every box becomes a `FRAME` or
  `RECTANGLE`, every text block a `TEXT` layer with real glyph outlines, every
  image an image fill — select, edit and restyle the result in Figma.
- **The page's own fonts.** `@font-face` faces are matched by family, weight,
  style and `unicode-range` — including variable fonts, declared italics and
  kerning — instead of replacing everything with one fallback font.
- **CSS-faithful paint.** Linear, radial, conic and repeating gradients, drop
  and inset shadows, dashed/dotted/per-side borders, mixed-colour, `double` and
  `outline` borders, multi-layer backgrounds, `background-position` sprites and
  pinned repeat strips, pseudo-element text and badges, form-control values and
  placeholders, and images with `object-fit` / `background-size`.
- **Icons and logos.** Simple inline `<svg>` icons become editable `VECTOR`
  layers; complex SVGs (gradients, `<use>`, masks, filters, text,
  rotation/skew, opacity) are rasterised sharply at 4x their CSS box as image
  fills.
- **A desktop-sized frame that scrolls.** A whole page lands as a
  browser-viewport frame with Figma prototype scrolling turned on, so
  **Present** scrolls the page inside it while `position: fixed` bars stay
  fixed.
- **Nothing to install in Figma, nothing uploaded.** No plugin, no Figma
  account, no server: conversion runs inside the tab and in a local WASM
  engine, and fonts and images are fetched without credentials and embedded in
  the payload.

## Features

| Area | What gets converted |
|---|---|
| **Layers & layout** | Nested `FRAME` / `RECTANGLE` layers with fills, fill alpha / CSS opacity and corner radius; solid, dashed, dotted and per-side borders as strokes; mixed-colour, `double`, `groove`/`ridge`/`inset`/`outset` and `outline` borders as bar layers; `::before` / `::after` pseudo-element boxes and inline generated text |
| **Viewport & scrolling** | Whole-page captures framed at the browser viewport (`documentElement.clientWidth x clientHeight`) with the overflow set as Figma prototype scrolling — vertical, horizontal or both, Clip content on; `position: fixed` bars become Figma fixed children that stay still while the content scrolls; `position: sticky` elements are flagged sticky |
| **Text** | Real glyph outlines; TrueType, CFF/OTF (plain and CID-keyed), `.ttc`, WOFF, WOFF2 and variable `wght` fonts; page `@font-face` matching (weight ranges, declared italics, `unicode-range`, same-origin and CORS CSS); GPOS kerning; CSS `letter-spacing`; underline and line-through (`text-decoration-line`); Inter Regular/Medium/SemiBold/Bold fallback; multi-line wrapping; `<br>`; `white-space: pre` / `pre-wrap` / `pre-line`; left/center/right alignment; inline words kept in one text block |
| **Gradients** | `linear-gradient`, `radial-gradient`, `conic-gradient` and the `repeating-*` forms, any stops and per-stop alpha, colour hints, `in <colour-space>` interpolation across 16 CSS colour spaces |
| **Vectors** | Simple inline `<svg>` (solid fill/stroke `path`, `rect`, `circle`, `ellipse`, `line`, `polygon`, `polyline`, translated or scaled `<g>`) becomes editable `VECTOR` nodes with a vector network: straight and cubic segments, filled regions, even-odd holes, strokes with caps, joins and dash patterns |
| **Images** | `<img>`, CSS `background-image` and `content: url()`: PNG, JPEG, WebP, GIF, `data:` URLs and rasterised SVG; `background-position` sprites and single-axis repeat strips cut out of the source bitmap as child rects; complex inline `<svg>` rasterised at 4x with computed styles, `currentColor`, `<use>` symbols and `url(#id)` gradients; `object-fit` / `background-size` (stretch, fit, cover, tile) |
| **Form controls** | `<input type="image">` paints its bitmap; text, search, email, url, tel, password and number inputs paint their value or placeholder as a text layer (passwords as bullets) |
| **Effects** | Drop shadows, multiple shadows and inset shadows from `box-shadow` |

Every item above was pasted into Figma Desktop and verified against the scene
JSON, the clipboard copy-back and — for visual features — Chrome's pixels; Figma
in the browser (`figma.com`) was spot-checked with the real extension.
Measurements and edge cases are in [docs/VERIFICATION.md](docs/VERIFICATION.md).

## Release highlights

### v0.7.1 — Popup capture works without clicking the page first

Capturing from the toolbar popup used to fail with `Clipboard was blocked: click
the page once, then run the capture again` unless you quickly clicked the page
after pressing the button. The popup window takes focus away from the page, and
the content script's `navigator.clipboard.write` refuses to write while its
document is unfocused. The clipboard write now runs in an extension offscreen
document (`extension/offscreen.html`, the new `offscreen` permission), which
uses the extension's `clipboardWrite` permission and needs no page focus: press
**Capture this page** and paste into Figma. The shortcut, the context menu and
the payload are unchanged.

Release notes: [docs/releases/v0.7.1.md](docs/releases/v0.7.1.md) ·
[v0.7.0](docs/releases/v0.7.0.md)

### v0.7.0 — New popup, capture toast and fidelity fixes

The popup and the in-page capture toast were redesigned and translated to
English. The converter also closes gaps found on a live site: background
sprites and repeat strips are cut out of the source bitmap, form controls paint
their value, placeholder or image, and CSS `letter-spacing` and text decoration
reach the `TEXT` layers.

- **Popup and toast.** The popup gets an ink masthead, paper / pine body, a
  brand-green capture button dressed as a selection frame, idle / capturing /
  copied / truncated / error panels with a count strip, numbered steps and a
  credit footer. The toast is a Shadow DOM card with a status tile, counts,
  `Press Ctrl+V in Figma` keycaps and a draining progress bar. All English,
  theme-aware, 360 px wide with every popup state under the 600 px cap.
- **Live indofood.com capture.** Captured in Chrome 159 at a 1524 x 756
  viewport and pasted into `figma.com` as a `body` frame: the language icons,
  logo, search box placeholder and button, single blue nav strip, slider photo
  with 5 dots and the division strip match the live page.
- **Converter fixes.** `background-position` sprites and single-axis repeat
  strips become cropped child rects; `<input type="image">` and text inputs
  paint their bitmap and value / placeholder (passwords as bullets);
  `letter-spacing` and underline / line-through are forwarded to the engine,
  which no longer leaks the template's -1.8 tracking into every text node.

![The CodeToFrame popup in its idle, capturing, copied, truncated and error states, light and dark](docs/assets/popup-states.png)

![The capture toast: Page copied to clipboard, 7 elements · 1 page font, Press Ctrl+V in Figma](docs/assets/toast.png)

Release notes: [docs/releases/v0.7.0.md](docs/releases/v0.7.0.md) · older
releases: [v0.6.0](docs/releases/v0.6.0.md) · [v0.5.1](docs/releases/v0.5.1.md) ·
[v0.5.0](docs/releases/v0.5.0.md) · [v0.4.0](docs/releases/v0.4.0.md) ·
[v0.3.3](docs/releases/v0.3.3.md) · [v0.3.2](docs/releases/v0.3.2.md) ·
[v0.3.1](docs/releases/v0.3.1.md) · [v0.3.0](docs/releases/v0.3.0.md)

## How it works

![CodeToFrame architecture: Chrome tab → CodeToFrame extension (content script + Rust/WASM engine) → clipboard → Figma Desktop](docs/assets/architecture.svg)

1. **Capture** — the content script reads the rendered DOM and computed
   styles, resolves `@font-face` rules and fetches the referenced fonts and
   images.
2. **Convert** — the Rust/WASM engine lays out text with real font metrics and
   kerning, draws glyph outlines and encodes the scene as a `fig-kiwi`
   payload in Figma's clipboard format.
3. **Paste** — `Ctrl+V` in Figma Desktop or in a design file on `figma.com`
   turns the clipboard payload into native layers.

Design notes and the reverse-engineered details are in
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Installation

### Option A — Install from a release (recommended)

1. Download the `codetoframe-extension-*.zip` asset from the
   [latest release](https://github.com/aindragt/CodeToFrame/releases/latest) and
   unzip it.
2. Open `chrome://extensions` in Chrome and turn on **Developer mode**.
3. Click **Load unpacked** and select the unzipped folder (the one that contains
   `manifest.json`).

To update later, replace the files in that folder and press **Reload** on the
CodeToFrame card in `chrome://extensions`. Chrome keeps the old toolbar icon and
scripts until the extension is reloaded (or the browser is restarted).

### Option B — Build from source

Requirements: [Rust](https://rustup.rs) with the `wasm32-unknown-unknown` target
and Node.js 22+.

```bash
rustup target add wasm32-unknown-unknown
npm install
npm run build
```

Then open `chrome://extensions`, enable **Developer mode**, click **Load
unpacked** and select the `extension/` folder. (`extension/codeframe_core.wasm`
is a build artifact and is not committed.) After pulling an update, press
**Reload** on the CodeToFrame card so the new popup, scripts and toolbar icon
are picked up.

### Requirements

- **Chrome or Chromium desktop on Windows** — the verified platform. Other
  operating systems have not been tested.
- **Figma Desktop or Figma in the browser (`figma.com`)** — the paste path is
  verified in both; the full verification matrix was measured in Figma Desktop.
- A Chrome Web Store listing is not available yet (tracked in
  [issue #1](https://github.com/aindragt/CodeToFrame/issues/1)); load the
  extension unpacked as above.

## Usage

1. Open the page you want to copy.
2. Trigger a capture in one of three ways:
   - press `Ctrl+Shift+E`, or
   - click the CodeToFrame toolbar icon and click **Capture this page**, or
   - right-click the page and choose **CodeToFrame: capture this page**.
3. A toast at the bottom of the page confirms the capture — for example
   `Page copied to clipboard` with `38 elements · 1 page font` and a
   `Press Ctrl+V in Figma` keycap row. The popup shows the same counts.
4. Switch to Figma Desktop or `figma.com` in a browser tab, click the canvas and
   press `Ctrl+V`.

**Good to know**

- Chrome does not allow extensions to run on `chrome://`,
  `chrome-extension://`, `devtools://`, `edge://`, `about:` and Chrome Web
  Store pages.
- CodeToFrame captures what the page renders: content that is off-screen or
  not yet loaded in a virtualised list is not included, and hidden subtrees
  (`display:none`, `visibility:hidden`, `opacity:0`, `sr-only` labels) are
  skipped.
- Large pages are capped at 2000 elements and 48 levels deep; the popup and
  the toast show a **Capture truncated.** warning when the cap is hit. More edge
  cases are in [Known limitations](#known-limitations).

## Known limitations

- **Fonts.** One face per text node: lines that need several faces (mixed
  scripts) are not split per character, missing characters are dropped with a
  warning, synthesized italics fall back to Inter, CFF2 variable fonts are
  rejected and `.ttc` uses the first face only. Up to 2 faces per family and 4
  candidates per text node, 40 files, 2.5 MB per file, 8 MB in total; fonts are
  requested with `credentials: "omit"`, so files behind cookies or without
  CORS are skipped. When no page face applies, bundled Inter replaces the
  browser's default font, so line widths and wrapping can differ; single-line
  labels in snug boxes are re-centered, long single-line text is never forced
  to wrap.
- **Borders.** `solid`, `dashed` and `dotted` with one colour across the
  visible sides become one stroke (independent side widths supported). Mixed
  colours/styles, `double`, `groove`, `ridge`, `inset`, `outset` and `outline`
  become plain bar rectangles: square corners, `double` is two bars per side
  (`w/3` thick with a `w/3` gap), non-stroke styles and dashed/dotted sides of
  a mixed border are drawn solid. `border-image` and `outline-style: auto` are
  not drawn.
- **Pseudo-elements.** Only `::before` and `::after`; `content: counter()` is
  not evaluated, and folded inline pseudo text shares the host's text style.
- **Icons.** Simple inline `<svg>` shapes (solid fill/stroke paths, rects,
  circles, ellipses, lines, polygons, polylines, translated or scaled `<g>`)
  become `VECTOR` nodes. Gradients and pattern paints, `<use>`, `<text>`,
  `<image>`, opacity below 1, rotation/skew or non-uniform transforms,
  masks/clip paths/filters, filled open subpaths and more than 24 shapes per
  SVG fall back to a PNG image fill rasterised at 4x the CSS box (max 1024
  px). External SVG sprites referenced by `<use href="file.svg#id">` are not
  fetched.
- **Images and CSS.** Same-origin, `data:` and CORS-enabled URLs only (up to
  120 images, 4 MB each, 16 MB total; up to 150 inline SVGs). Small external
  SVG images are upscaled up to 4x (longest side target 128 px). CSS filters,
  `mask-image`, `border-image` and `image-set()` are not applied.
- **Background sprites and strips.** `background-position` sprites and
  single-axis repeat strips are cut out of the source bitmap as child rects
  (crops are rounded to whole source pixels); a repeating layer whose tile size
  differs from the natural image size becomes a plain tile fill without phase,
  and 4-value `background-position` edge offsets are not resolved.
- **Form controls.** `<input type="image">` and text-like inputs are painted
  (value or placeholder; passwords as bullets). `<select>`, `<textarea>` values
  and `checkbox`, `radio`, `range`, `color`, `file` and `button` appearances are
  not painted, and input text is a single-line approximation.
- **Text decoration and spacing.** CSS `letter-spacing` and underline /
  line-through are carried; both decorations on one node fall back to
  underline, and decoration colour, style, thickness and `word-spacing` are not
  carried.
- **Viewport frame and scrolling.** The root frame clips to the viewport on the
  Figma canvas; the content past the fold is visible in Present, not on the
  canvas. `position: sticky` is only a flag: Figma sticks the layer to the top
  of its frame and has no CSS `top` offset. A `position: fixed` element inside
  a transformed, filtered, contained or `will-change` ancestor is not hoisted
  (that ancestor becomes its containing block in CSS too). Horizontal and
  both-axis scrolling are covered by converter tests and payload assertions,
  not by a Figma Present session, and Figma in the browser was not re-checked
  with a scrolling payload.
- **Figma format.** The engine targets Figma's schema v110. If Figma changes it,
  the payload needs re-deriving from a fresh capture.

The full list with measured tolerances is in
[docs/VERIFICATION.md](docs/VERIFICATION.md#detailed-limits-and-measured-edges).

## FAQ

**Is there a Figma plugin to install?**
No. CodeToFrame writes Figma's own clipboard format, so `Ctrl+V` on a Figma
canvas is all it takes — no plugin, no Figma account, no server.

**Does anything leave my browser?**
No. Conversion runs in the tab and in a local WebAssembly engine. Fonts and
images are fetched from the page's own origins with `credentials: "omit"` and
embedded in the payload; the page's URL and cookies never travel with it.

**Does it work in Figma in the browser?**
Yes — the paste path is verified on `figma.com` (see
[docs/VERIFICATION.md](docs/VERIFICATION.md#figma-in-the-browser-figmacom)),
most recently with a live `indofood.com` capture in v0.7.0. The full
verification matrix was measured in Figma Desktop, and the v0.6.0 scrolling
payloads were checked in Figma Desktop only.

**Does it work in other browsers or on macOS / Linux?**
Chrome or Chromium desktop on Windows is the verified platform; other browsers
and operating systems have not been tested.

**Is it on the Chrome Web Store?**
Not yet — tracked in [issue #1](https://github.com/aindragt/CodeToFrame/issues/1).
Install the release zip unpacked as described in [Installation](#installation).

## Development

```bash
npm run build      # build wasm into extension/codeframe_core.wasm
npm test           # wasm-feature and workspace Rust tests + DOM converter checks
npm run test:e2e   # load extension/ unpacked in a real Chrome, exercise shortcut + popup
npm run screenshots:popup  # rebuild the popup and toast proof images in docs/assets
```

`npm test` runs the `wasm` feature unit tests, the workspace Rust tests and
`tools/dom-convert-test.mjs`. `npm run test:e2e` loads the unpacked extension in
a temporary Chrome profile, triggers the OS-level `Ctrl+Shift+E` shortcut and
then the real action popup button (while the popup holds focus and the page does
not), and decodes the resulting clipboard payload. See
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#build-and-test) for details.

## Permissions & privacy

- `clipboardWrite` — write the generated Figma payload to the clipboard.
- `offscreen` — a hidden extension page (`extension/offscreen.html`) that
  performs the clipboard write while the page is unfocused, so capture from the
  toolbar popup works without clicking the page first. The page only listens for
  the clipboard payload from the extension's own service worker; it reads no
  tabs and no network.
- `activeTab` + `scripting` — inject the content script into the active tab only
  when you trigger a capture. The extension declares no static `content_scripts`
  and no `host_permissions`, so it has no standing access to your pages.
- `contextMenus` — the right-click capture entry.
- `web_accessible_resources` is limited to `codeframe_core.wasm`, so the injected
  script can load the engine; it grants no host access.

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — pipeline, engine design and
  why it is built this way
- [docs/VERIFICATION.md](docs/VERIFICATION.md) — feature verification matrix,
  measurements and detailed limits
- [docs/VECTOR-NODES.md](docs/VECTOR-NODES.md) — `VECTOR` node schema,
  `vectorNetworkBlob` wire format and the Figma Desktop paste proof
- [docs/brand/README.md](docs/brand/README.md) — logo files, colour palette
  and usage rules
- [docs/TODO.md](docs/TODO.md) — open follow-ups
- [spikes/clipboard-dump/STATUS-PASTE.md](spikes/clipboard-dump/STATUS-PASTE.md)
  — raw proof log from Figma Desktop and Figma in the browser
- Release notes — [v0.7.1](docs/releases/v0.7.1.md) (latest) and every older
  release in [docs/releases/](docs/releases/)

## License

CodeToFrame is released under the [MIT License](LICENSE).

Bundled font files remain under their own licenses: Inter
(`crates/core/assets/fonts/LICENSE-Inter.txt`) and the Source Sans 3 test
subsets (`crates/core/assets/fonts/LICENSE-SourceSans.txt`) are licensed under
the SIL Open Font License 1.1.
