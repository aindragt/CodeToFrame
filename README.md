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
  <a href="https://github.com/aindragt/CodeToFrame/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/aindragt/CodeToFrame/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-1e6f50"></a>
  <a href="extension/manifest.json"><img alt="Version" src="https://img.shields.io/github/package-json/v/aindragt/CodeToFrame?label=version&color=1e6f50"></a>
  <img alt="Platform: Chrome / Chromium desktop" src="https://img.shields.io/badge/platform-Chrome%20%2F%20Chromium%20desktop-1e6f50">
  <img alt="Figma schema: v110" src="https://img.shields.io/badge/Figma%20schema-v110-1e6f50">
  <img alt="Engine: Rust → WebAssembly" src="https://img.shields.io/badge/engine-Rust%20%E2%86%92%20WebAssembly-1e6f50">
  <img alt="Privacy: local only, no server" src="https://img.shields.io/badge/privacy-local%20only%2C%20no%20server-1e6f50">
  <a href="https://github.com/aindragt/CodeToFrame/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/aindragt/CodeToFrame?color=1e6f50"></a>
</p>

CodeToFrame is a Chrome extension backed by a Rust engine compiled to
WebAssembly. It turns the page in your browser tab into native Figma layers —
frames, text with real font outlines, gradients, shadows, borders, icons and
images — and writes them to the clipboard in Figma's own paste format. Press
`Ctrl+V` on a Figma canvas and the page appears as editable layers.

No Figma plugin, no CodeToFrame account, no server, no upload. Everything runs
locally in your browser.

![github.com/aindragt/CodeToFrame in Chrome on the left, the same capture pasted into Figma Desktop as layers on the right, and the Figma copy-back rendered as layers below](docs/assets/github-vs-figma.png)

A real page, not a fixture: the live GitHub repository page captured by the
unpacked extension (v0.4.0) and pasted into a new Figma Desktop file. The
capture came out as **1110 layers** — 667 `FRAME`, 364 `TEXT`, 79
`ROUNDED_RECTANGLE`, 63 image fills for the Octicons, logos, avatar, badges and
README screenshots, 88 strokes, 13 shadows and 14,053 characters of text — and
Figma's copy-back returned all 1110 identical (same names, sizes, text, fills
and 42 image hashes). The README, the file table, the sidebar cards and the
footer are all there; the old v0.3.3 capture of the same page had 200 layers, no
icons, no borders and 12.5 % of the visible words. The details and the limits
seen on that page are in
[docs/VERIFICATION.md](docs/VERIFICATION.md#real-site-githubcomaindragtcodetoframe).

## Quick start

1. **Install the extension.** Download the `codetoframe-extension-*.zip` asset
   from the [latest release](https://github.com/aindragt/CodeToFrame/releases/latest),
   unzip it, open `chrome://extensions`, turn on **Developer mode** and click
   **Load unpacked** on the unzipped folder. More in
   [Installation](#installation).
2. **Capture a page.** Open any page and press `Ctrl+Shift+E`, or click the
   CodeToFrame toolbar icon and press **Capture this page**. More in
   [Usage](#usage).
3. **Paste into Figma.** In Figma Desktop or on `figma.com`, click the canvas
   and press `Ctrl+V`. The page lands as editable layers inside a
   viewport-sized frame — select it and press **Present** to scroll the page
   inside the frame.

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
  image an image fill. You can select, edit and restyle the result in Figma.
- **The page's own fonts.** `@font-face` faces are matched by family, weight,
  style and `unicode-range` — including variable fonts, declared italics and
  kerning — instead of replacing everything with one fallback font.
- **CSS-faithful paint.** Linear, radial, conic and repeating gradients (with
  colour hints and 16 interpolation colour spaces), drop and inset shadows,
  dashed/dotted/per-side borders, mixed-colour, `double` and `outline` borders
  drawn as bar layers, multi-layer backgrounds, pseudo-element text and badges,
  and images with `object-fit` / `background-size`.
- **Icons and logos.** Simple inline `<svg>` icons (solid fills and strokes:
  paths, rects, circles, ellipses, lines, polygons, polylines, translated
  `<g>`) become editable Figma `VECTOR` layers; complex SVGs (gradients,
  `<use>` symbols, masks, filters, text, rotation/skew, opacity) are
  rasterised sharply at 4x their CSS box as image fills, and small SVG images
  are upscaled the same way.
- **A desktop-sized frame that scrolls.** A whole page lands as a
  browser-viewport frame with Figma prototype scrolling turned on, so
  **Present** scrolls the page inside it while `position: fixed` bars stay
  fixed.
- **Private by design.** Conversion happens inside the tab and in a local WASM
  engine. Nothing is uploaded; fonts and images are fetched without credentials
  and embedded in the payload.
- **Nothing to install in Figma.** No plugin, no Figma account, no design tool
  integration — just the clipboard you already have.

## Features

| Area | What gets converted |
|---|---|
| **Layers & layout** | Page structure as nested `FRAME` and `RECTANGLE` layers with fills, fill alpha / CSS opacity and corner radius; solid, dashed, dotted and per-side borders as strokes; mixed-colour/styles, `double`, `groove`/`ridge`/`inset`/`outset` and `outline` borders as bar layers; `::before` / `::after` pseudo-element boxes and inline generated text |
| **Viewport & scrolling** | Whole-page captures land as a browser-viewport-sized frame (`documentElement.clientWidth x clientHeight`) with the page's overflow set as Figma prototype scrolling — vertical, horizontal or both, Clip content on — so **Present** scrolls the page inside the frame; `position: fixed` bars become Figma fixed children that stay still while the content scrolls; `position: sticky` elements are flagged sticky |
| **Text** | Real glyph outlines in Figma `derivedTextData`; TrueType, CFF/OTF (plain and CID-keyed), `.ttc`, WOFF, WOFF2 and variable `wght` fonts; page `@font-face` matching (weight ranges, declared italics, `unicode-range`, same-origin and CORS cross-origin CSS); GPOS kerning; bundled Inter Regular/Medium/SemiBold/Bold fallback; multi-line wrapping; `<br>` line breaks; `white-space: pre` / `pre-wrap` / `pre-line` code blocks; left/center/right alignment; inline words kept in one text block |
| **Gradients** | `linear-gradient`, `radial-gradient`, `conic-gradient`, the three `repeating-*` forms, any number of stops and per-stop alpha, colour hints, and `in <colour-space>` interpolation (`oklab`, `oklch`, `lab`, `lch`, `display-p3`, `hsl`, `hwb`, …) |
| **Vectors** | Simple inline `<svg>` (solid fill/stroke `path`, `rect`, `circle`, `ellipse`, `line`, `polygon`, `polyline`, translated or scaled `<g>`) becomes editable `VECTOR` nodes with a vector network: straight and cubic segments, filled regions, even-odd holes, strokes with caps, joins and dash patterns |
| **Images** | `<img>`, CSS `background-image` and `content: url()`: PNG, JPEG, WebP, GIF, `data:` URLs and rasterised SVG; complex inline `<svg>` rasterised at 4x with computed styles, `currentColor`, `<use>` symbols and `url(#id)` gradients; `object-fit` / `background-size` (stretch, fit, cover, tile); multi-layer background stacks |
| **Effects** | Drop shadows, multiple shadows and inset shadows from `box-shadow` |

Every item above was pasted into Figma Desktop and verified against the scene
JSON, the clipboard copy-back and — for visual features — Chrome's pixels. Figma
in the browser (`figma.com`) was spot-checked with the real extension and
pasted the same native layers:

![The fixture page pasted into a new design file on figma.com: layer tree with body, main, div.row and div.card, a text layer selected showing Inter typography, and the gradient card with its drop shadow on the canvas](docs/assets/figma-web-paste.png)

The measurements and edge cases are in [docs/VERIFICATION.md](docs/VERIFICATION.md).

## Release highlights

### v0.6.0 — Viewport frame with prototype scrolling

A whole-page capture is framed at the browser viewport and the page's overflow
becomes Figma prototype scrolling: the root frame is the viewport size with
Clip content on and Scroll overflow Vertical, and pressing **Present** scrolls
the page inside it. `position: fixed` bars — a sidebar, a top bar, a floating
button — become real Figma fixed children (the **FIXED** section in the Layers
panel) and stay in place while the content scrolls; `position: sticky` elements
are flagged sticky. On a 1247 x 704 dashboard fixture with 14 rows, Present
scrolled to the last rows and the closing card while the fixed sidebar, top bar
and floating button stayed put. The live GitHub page captured as a 1249 x 805
frame (`scrollDirection: VERTICAL`, 1234 layers) kept its scroll direction and
sticky box through paste and copy-back. Release notes:
[docs/releases/v0.6.0.md](docs/releases/v0.6.0.md).

![A Figma Desktop scratch file with the dashboard fixture pasted as a frame named body, 1247 x 704: the Layers panel shows FIXED (div#fab, div#topbar, div#sidebar) and SCROLLS (div.main) sections, the Design panel shows Clip content checked and fill F3F5F8](docs/assets/dashboard-viewport-figma.png)

![The same frame played as a prototype after scrolling: items 7 to 14 and the closing card are visible while the sidebar, the top bar and the floating + button stayed in place](docs/assets/dashboard-viewport-proto.png)

![A Figma Desktop scratch file with the live GitHub repository page pasted as a frame named body.logged-out, 1249 x 805, Clip content checked, fill 0D1117](docs/assets/github-viewport-figma.png)

### v0.5.1 — Vector nodes on the live GitHub page

Fixes a loop-closure rounding edge found on the live site and proves the vector
path on a real page: re-capturing `github.com/aindragt/CodeToFrame` with the
fixed converter turns 50 visible inline `<svg>` icons into 53 editable `VECTOR`
nodes (14 image fills left, down from 63); pasted into a new scratch Figma
Desktop file and copied back, all 1257 layers came back identical and every
vector network byte-for-byte. Release notes:
[docs/releases/v0.5.1.md](docs/releases/v0.5.1.md).

![A Figma Desktop scratch file showing the live GitHub repository page as editable layers, with the Code tab's <> Octicon selected: the Layers panel shows svg.octicon and the Properties panel shows Vector path, 16 x 16, fill #9198A1](docs/assets/github-vector-figma.png)

### v0.5.0 — Editable `VECTOR` layers

Adds editable `VECTOR` layers: a simple inline `<svg>` is pasted as a Figma
vector node instead of a bitmap. In a Figma Desktop paste test a fixture with
11 inline SVGs came out as 10 `VECTOR` nodes plus 2 raster fallbacks (opacity,
rotation); the clipboard copy-back returned all 25 layers with every vector
network byte-identical. Release notes:
[docs/releases/v0.5.0.md](docs/releases/v0.5.0.md).

![A Figma Desktop scratch file with the vector test frame selected: a title and a row of vector shapes (blue square, black arc, green rect, blue circle, magenta line, orange triangle, blue chevron, black donut, two red squares) plus two raster fallbacks (grey square, black octagon)](docs/assets/vector-nodes-figma.png)

Older releases: [v0.4.0](docs/releases/v0.4.0.md) — capture completeness;
[v0.3.3](docs/releases/v0.3.3.md) — popup UI redesign; [v0.3.2](docs/releases/v0.3.2.md)
— real-site proof; [v0.3.1](docs/releases/v0.3.1.md) — brand identity;
[v0.3.0](docs/releases/v0.3.0.md) — first stable release.

## How it works

![CodeToFrame architecture: Chrome tab → CodeToFrame extension (content script + Rust/WASM engine) → clipboard → Figma Desktop](docs/assets/architecture.svg)

1. **Capture** — the content script reads the rendered DOM and computed styles,
   resolves `@font-face` rules and fetches the referenced fonts and images.
2. **Convert** — the Rust/WASM engine lays out text with real font metrics and
   kerning, draws glyph outlines and encodes the scene as a `fig-kiwi` payload in
   Figma's clipboard format.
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
  verified in both. The full verification matrix was measured in Figma Desktop;
  Figma in the browser was spot-checked with the fixture shown above.
- A Chrome Web Store listing is not available yet (tracked in
  [issue #1](https://github.com/aindragt/CodeToFrame/issues/1)); load the
  extension unpacked as above.

## Usage

1. Open the page you want to copy.
2. Trigger a capture in one of three ways:
   - press `Ctrl+Shift+E`, or
   - click the CodeToFrame toolbar icon and click **Capture this page**, or
   - right-click the page and choose **CodeToFrame: capture this page**.
3. A toast at the bottom of the page confirms the capture, for example
   `CodeToFrame: 38 elemen, 1 font halaman siap - tekan Ctrl+V di Figma`.
4. Switch to Figma Desktop or `figma.com` in a browser tab, click the canvas and
   press `Ctrl+V`.

<p align="center">
  <img src="docs/assets/popup.png" alt="The CodeToFrame popup after a capture, light theme: 19 elemen, 11 teks, 2 kotak, and the next step, tekan Ctrl+V" width="340">
  &nbsp;
  <img src="docs/assets/popup-dark.png" alt="The same CodeToFrame popup after a capture in the dark theme" width="340">
</p>

*The popup after a capture, in light and dark. Idle, success and error states in
both themes: [docs/assets/popup-states.png](docs/assets/popup-states.png).*

**Good to know**

- Chrome does not allow extensions to run on `chrome://`, `chrome-extension://`,
  `devtools://`, `edge://`, `about:` and Chrome Web Store pages.
- CodeToFrame captures what the page renders: content that is off-screen or not
  yet loaded in a virtualised list is not included. Hidden subtrees
  (`display:none`, `visibility:hidden`, `opacity:0`) and visually hidden
  `sr-only` labels are skipped — they contribute no layers and no text.
- Large pages are capped at 2000 elements and 48 levels deep; the popup shows a
  **Hasil terpotong** (truncated) warning when the cap is hit.
- **Pseudo-elements** (`::before` / `::after`): inline generated text is folded
  into the host's text layer; positioned or block pseudos become child layers
  with their background, border, shadow, text or `content: url()` image.
- **Icons** with a simple shape (solid fill/stroke) become editable `VECTOR`
  layers; anything more complex (gradients, `<use>`, masks, filters, text,
  rotation/skew, opacity) comes out as a sharp 4x bitmap image fill.
- **System fonts.** Fonts the page uses without an `@font-face` rule (a locally
  installed font such as GitHub's `Mona Sans VF`) cannot be read by an
  extension, so that text falls back to bundled Inter and may wrap differently.

## Known limitations

- **One font face per text node.** Lines that need several faces or files (for
  example mixed scripts) are not split per character; characters missing from
  the chosen font are dropped with a warning. Synthesized italics fall back to
  Inter, CFF2 variable fonts are rejected, and `.ttc` uses the first face only.
- **Font fetching.** Up to 2 faces per family and 4 candidates per text node,
  40 files, 2.5 MB per file and 8 MB in total. Fonts are requested with
  `credentials: "omit"`, so files behind cookies or without CORS are skipped.
- **Fallback width differences.** When no page face applies, the bundled Inter
  replaces the browser's default font (often Arial or a system UI font), so
  line widths and wrapping can differ from the page. Single-line labels in snug
  boxes are re-centered; long single-line text is never forced to wrap.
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
No. The conversion runs in the tab and in a local WebAssembly engine. Fonts and
images are fetched from the page's own origins with `credentials: "omit"` and
embedded in the payload; the page's URL and cookies never travel with it.
Nothing is uploaded to CodeToFrame.

**Does it work in Figma in the browser?**
Yes. The paste path is verified on `figma.com` with the fixture shown above.
The full verification matrix was measured in Figma Desktop, and the v0.6.0
scrolling payloads were checked in Figma Desktop only.

**Does it work in other browsers or on macOS / Linux?**
Chrome or Chromium desktop on Windows is the verified platform; other browsers
and operating systems have not been tested.

**Why do some pages look slightly different after pasting?**
Fonts the page uses without an `@font-face` rule (locally installed system
fonts) cannot be read by an extension, so that text falls back to bundled Inter
and may wrap differently. [Known limitations](#known-limitations) has the full
list.

**Is it on the Chrome Web Store?**
Not yet — tracked in [issue #1](https://github.com/aindragt/CodeToFrame/issues/1).
Install the release zip unpacked as described in
[Installation](#installation).

**Is there a limit on page size?**
Yes: 2000 elements and 48 levels deep, 40 font files (2.5 MB each, 8 MB
total), 120 images (4 MB each, 16 MB total) and 150 inline SVGs. The popup
shows a **Hasil terpotong** (truncated) warning when the element cap is hit.

**Which Figma schema does the payload target?**
Figma's schema v110 (fig-kiwi). If Figma changes it, the payload needs
re-deriving from a fresh capture.

## Development

```bash
npm run build      # build wasm into extension/codeframe_core.wasm
npm test           # wasm-feature and workspace Rust tests + DOM converter checks
npm run test:e2e   # load extension/ unpacked in a real Chrome, exercise shortcut + popup
```

`npm test` runs the `wasm` feature unit tests, the workspace Rust tests and
`tools/dom-convert-test.mjs`. `npm run test:e2e` loads the unpacked extension in
a temporary Chrome profile, triggers both the OS-level `Ctrl+Shift+E` shortcut
and the popup button, and decodes the resulting clipboard payload. See
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#build-and-test) for details.

## Permissions & privacy

- `clipboardWrite` — write the generated Figma payload to the clipboard.
- `activeTab` + `scripting` — inject the content script into the active tab only
  when you trigger a capture. The extension declares no static `content_scripts`
  and no `host_permissions`, so it has no standing access to your pages.
- `contextMenus` — the right-click capture entry.
- `web_accessible_resources` is limited to `codeframe_core.wasm`, so the injected
  script can load the engine; it grants no host access.

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — pipeline, engine design and why
  it is built this way
- [docs/VERIFICATION.md](docs/VERIFICATION.md) — feature verification matrix,
  measurements and detailed limits
- [docs/VECTOR-NODES.md](docs/VECTOR-NODES.md) — `VECTOR` node schema,
  `vectorNetworkBlob` wire format and the Figma Desktop paste proof
- [docs/brand/README.md](docs/brand/README.md) — logo files, colour palette and
  usage rules
- [docs/TODO.md](docs/TODO.md) — open follow-ups
- [spikes/clipboard-dump/STATUS-PASTE.md](spikes/clipboard-dump/STATUS-PASTE.md)
  — raw proof log from Figma Desktop and Figma in the browser
- Release notes — [v0.6.0](docs/releases/v0.6.0.md) (viewport frame with
  prototype scrolling, fixed children and sticky) · [v0.5.1](docs/releases/v0.5.1.md)
  (live GitHub vector capture: loop closure across a rounding boundary, 53
  `VECTOR` nodes) · [v0.5.0](docs/releases/v0.5.0.md) (editable `VECTOR` nodes
  for simple inline SVG icons) · [v0.4.0](docs/releases/v0.4.0.md) (capture
  completeness: inline SVG icons, pseudo-elements, border bars and outlines,
  `<br>` / `pre` text, 2000 elements / 48 levels) · [v0.3.3](docs/releases/v0.3.3.md)
  (popup UI redesign, light and dark) · [v0.3.2](docs/releases/v0.3.2.md)
  (real-site proof, hidden-text fix, transparent vector icons) ·
  [v0.3.1](docs/releases/v0.3.1.md) (brand identity and first icon set) ·
  [v0.3.0](docs/releases/v0.3.0.md) (first stable release)

## License

CodeToFrame is released under the [MIT License](LICENSE).

Bundled font files remain under their own licenses: Inter
(`crates/core/assets/fonts/LICENSE-Inter.txt`) and the Source Sans 3 test
subsets (`crates/core/assets/fonts/LICENSE-SourceSans.txt`) are licensed under
the SIL Open Font License 1.1.
