# Verification

What has been proven in Figma Desktop and Figma in the browser, how it was
measured, and where the measured edges are. Every row below was pasted into
Figma Desktop and checked against the scene JSON and the clipboard copy-back,
and for visual features against Chrome's pixels as well — a node-count PASS once
hid a missing badge label and missing bold. The paste path was also spot-checked
in Figma in the browser (`figma.com`); see
[Figma in the browser](#figma-in-the-browser-figmacom),
[Real site](#real-site-githubcomaindragtcodetoframe) and
[Popup UI](#popup-ui). The raw log with every recorded result is
[`spikes/clipboard-dump/STATUS-PASTE.md`](../spikes/clipboard-dump/STATUS-PASTE.md).

## Verification matrix

| Piece | State |
|---|---|
| fig-kiwi payload (schema + message, byte-identical round trip) | proven |
| Paste into Figma Desktop from a locally built payload | proven, measured |
| Real font text (TrueType glyph outlines, `derivedTextData`) | proven |
| Chrome extension: generate + copy, then Ctrl+V in Figma | proven, measured |
| Paste into Figma in the browser (`figma.com` in Chrome, new Drafts design file) | proven, spot check with the real extension (13 of 13 layers came back identical in the clipboard copy-back: 5 `FRAME`, 6 `TEXT`, 1 `ROUNDED_RECTANGLE`; sizes, fills incl. a 3-stop linear gradient, drop shadow, corner radius, text strings, fonts and alignment unchanged. The UI shows editable `TEXT` and `FRAME` layers — see [Figma in the browser](#figma-in-the-browser-figmacom) and `STATUS-PASTE.md`) |
| Hidden and visually hidden content (`display:none`, `visibility:hidden`, `opacity:0`, `<script>` JSON payloads, `sr-only` 1x1 clip-rect / `clip-path` labels) | fixed in v0.3.2; unit cases in `tools/dom-convert-test.mjs`, real page re-checked on github.com (12 junk text layers before, 0 leak markers after; see [Real site](#real-site-githubcomaindragtcodetoframe) and `STATUS-PASTE.md`) |
| Real site: live `github.com/aindragt/CodeToFrame` captured by the unpacked extension, pasted into a new Figma Desktop file | proven, measured (v0.3.2: 200 layers pasted, 200/200 identical in the clipboard copy-back: 136 `FRAME`, 56 `TEXT`, 8 `ROUNDED_RECTANGLE`; v0.4.0, first run: 1013 layers pasted, 1013/1013 identical; v0.4.0 re-run after the page grew: 1110 layers - 667 `FRAME`, 364 `TEXT`, 79 `ROUNDED_RECTANGLE`, 63 `IMAGE` fills with the same 42 hashes, 88 strokes, 13 shadows, 14,053 characters of text - 1110/1110 identical in the clipboard copy-back; v0.5.1, fixed vector converter: 1257 layers - 768 `FRAME`, 395 `TEXT`, 41 `ROUNDED_RECTANGLE`, 53 `VECTOR`, 14 `IMAGE` fills (11 `<img>` + 3 raster SVG fallbacks) with 14 hashes, 95 stroke nodes, 14 effects, 16,050 characters - 1257/1257 identical in the clipboard copy-back, 53/53 `VECTOR` blobs byte-identical; see [Real site](#real-site-githubcomaindragtcodetoframe) and [Vector nodes on the live GitHub page](#vector-nodes-on-the-live-github-page-v051)) |
| Capture completeness (v0.4.0): inline `<svg>` icons rasterised at 4x (computed styles, `currentColor`, `<use>` symbols, `url(#id)` gradients), `::before`/`::after` text and boxes, mixed-colour / `double` / `outline` border bars, `<br>` and `pre` text, 2000-element / 48-level limits | proven in Chrome 159 (unit cases in `tools/dom-convert-test.mjs`; pixels sampled from the rasterised PNGs for `currentColor`, `<use>` and gradient fills) and on the live GitHub page (202 -> 1015 `nodeChanges` on the first run, 1112 on the re-run, 72/576 -> 563/576 and 623/636 visible text tokens, paste + copy-back 1013/1013 and 1110/1110 identical; see [Real site](#real-site-githubcomaindragtcodetoframe)) |
| Vector nodes (v0.5.0): a simple inline `<svg>` (solid fill/stroke paths, rects, circles, ellipses, lines, polygons, polylines, translated `<g>`) becomes editable `VECTOR` node(s) with a `vectorNetworkBlob`; everything else stays a 4x raster image fill | proven in Figma Desktop, measured (fixture with 11 inline SVGs -> 25 layers: 12 `FRAME`, 1 `TEXT`, 10 `VECTOR`, 2 `ROUNDED_RECTANGLE` fallbacks; paste into a new scratch file + copy-back 25/25 identical, all 10 network blobs byte-identical incl. the two-loop even-odd hole; v0.5.1 fixes loop closure across a rounding boundary and adds a JS mirror of `validate()`; live `github.com/aindragt/CodeToFrame` re-capture: 53 `VECTOR` nodes from 50 visible simple SVGs (3 icons with two shapes), 3 raster SVG fallbacks, 14 `IMAGE` fills, 1257/1257 layers identical in the clipboard copy-back, 53/53 `VECTOR` blobs byte-identical; see [Vector nodes](#vector-nodes-v050) and [Vector nodes on the live GitHub page](#vector-nodes-on-the-live-github-page-v051)) |
| Viewport frame with prototype scrolling (v0.6.0): whole-page capture framed at the browser viewport, overflow as `scrollDirection` + Clip content, `position: fixed` as Figma fixed children, `position: sticky` flagged, distinct sibling order keys | proven in Figma Desktop, measured (dashboard fixture 1247 x 704, scroll height 1217: root frame `scrollDirection` `VERTICAL`, `frameMaskDisabled` false, 3 fixed children plus a sticky sub-heading; paste + copy-back kept the scroll direction, the three `FIXED_WHEN_CHILD_OF_SCROLLING_FRAME` children and `STICKY_SCROLLS`, positions exactly as sent; Layers panel shows FIXED / SCROLLS sections; Present scrolls the content while sidebar, top bar and floating button stay fixed; live `github.com/aindragt/CodeToFrame`: 1234 layers, root frame 1249 x 805 scroll `VERTICAL`, sticky box preserved in copy-back; horizontal / both-axis scrolling covered by converter tests and payload assertions only; see [Viewport frame, scrolling, fixed and sticky](#viewport-frame-scrolling-fixed-and-sticky-v060)) |
| Extension popup UI and capture toast (redesigned in v0.7.0): idle, capturing, copied, truncated and error states, light and dark, 360 px | fixed in v0.3.3, copy updated in v0.4.0, redesigned and translated to English in v0.7.0; driven in Chrome 159 with the unpacked extension (`tools/popup-screenshots.mjs`: real fixture captures `7 elements / 4 text layers / 2 boxes`; a page with 2150 extra tiles shows `2001 / 2 / 1998` plus the amber `Capture truncated. The page exceeds 2000 elements or 48 levels deep, so some content was left out.` block; the popup's own tab triggers `This page can't be captured`; every visible text node measured >= 4.5 : 1 in both themes, min 5.26 : 1 light / 6.95 : 1 dark; real action popup opened with `chrome.action.openPopup()` is 360 px wide (the old `100vw` media query shrank it to 246 px and the masthead title overlapped the version pill) and every state fits the 600 px height cap (422-575 px); Shadow DOM toast read through `codetoframe-toast` -> `shadowRoot`; `npm run test:e2e` passes through the real popup button and waits on `#status[data-state]`). See [Popup UI](#popup-ui) |
| Popup capture without page focus (v0.7.1): the clipboard write moved from the content script to an extension offscreen document (`extension/offscreen.html`, `offscreen` permission, `document.execCommand("copy")`) | fixed in v0.7.1; reproduced in Chrome 159 with the real action popup (`chrome.action.openPopup()`: popup `hasFocus: true`, page `hasFocus: false`) where the content script's `navigator.clipboard.write` rejected with `NotAllowedError` and the popup showed `Capture failed` / `Clipboard was blocked: click the page once, then run the capture again` while the clipboard stayed empty; probes: service-worker `navigator.clipboard.write` rejects `text/html` (`Type text/html not supported on write`), offscreen `navigator.clipboard.write` rejects (`Document is not focused`), offscreen `execCommand("copy")` with a `copy` event handler succeeds on a fresh offscreen document and on an already-open one; `npm run test:e2e` opens the real action popup for Test 2 and requires the success panel (`ok`, `Ctrl+V`, no `.bad`) with the page unfocused, and the Windows clipboard CF_HTML decodes to the full fixture payload (64,426 chars, 50 `nodeChanges`); see [Popup capture without page focus](#popup-capture-without-page-focus-v071) |
| Kerning from `GPOS` (`kern` feature: PairPos formats 1 and 2, extension lookups) and the legacy `kern` table (format 0) | proven in Figma, measured (bundled Inter pairs match Chrome/HarfBuzz exactly; `AVATAR To` glyph x 0/49.727/99.453/147.852/192.695/247.891/321.875/367.266; Figma ink width 510 vs Chrome 511 px, unkerned 549; see `STATUS-PASTE.md`) |
| Bundled Inter weights: Regular, Medium, SemiBold, Bold | proven |
| Labels inside styled spans/buttons (badges, pills) | proven |
| Font collections (`.ttc`, first face) and non-Inter TrueType fonts passed as base64 `font` in the scene JSON | proven in Figma, measured (Cambria from `cambria.ttc` and Microsoft YaHei from `msyh.ttc`: glyph x and layout size identical in copy-back; Figma ink widths 572/612 px vs Chrome 572/613, MAD 7.02/8.86 of 255; see `STATUS-PASTE.md`) |
| CFF/OTF fonts (`CFF ` table: Type 2 charstrings, local/global subroutines, plain and CID-keyed `FDArray`/`FDSelect`; cubics converted to quadratic segments) passed as base64 `font` in the scene JSON | proven in Figma, measured (Source Sans 3 Regular and Noto Sans JP Regular CID: glyph x, advances and layout size identical in copy-back; Figma ink widths 536/595 px vs Chrome 537/596, MAD 6.71/10.30 of 255, every ink run within 1 px; see `STATUS-PASTE.md`) |
| WOFF 1/WOFF 2 web fonts and variable TrueType fonts (`wght` axis: outlines, advances, GPOS kerning deltas) | proven in Figma via page fonts, measured (Source Sans 3 variable at 400/700 vs Google's static weight files: 0 structure mismatches, worst outline/advance difference 0.000 units, 0/104,976 kerning pairs differ; variable Bold and Italic rows render in Figma within 1 px of Chrome; see `STATUS-PASTE.md`) |
| Page `font-family` matching: `@font-face` faces from same-origin and CORS cross-origin stylesheets (including `@import` and nested `@media`/`@supports`), variable weight ranges, declared italics, `unicode-range`, fallback to bundled Inter | proven in Figma, measured (Source Sans 3 400/700/italic and Playfair Display 400/700 at 44 px from Google Fonts: copy-back glyph x, advances, layout size and family/style/weight labels identical to the payload; Figma ink widths within 1 px of Chrome, MAD 5.56-8.07 of 255, every ink run within 1 px; see `STATUS-PASTE.md`) |
| Multi-line wrapping (from browser line breaks, width + line-height) | proven |
| Left/center/right text alignment | proven in Figma, measured (centered lines' ink centers 349.5/349.0 vs the 512 px box center 350 at 1.25x; right-aligned lines share the right edge 667; clipboard copy-back offsets equal the payload; see `STATUS-PASTE.md`) |
| Baseline placement from measured browser font ascent | proven in Figma (ink within ~0.2-0.4 px on title/body; page-font rows within 1 px) |
| Borders: solid, dashed, dotted (`border: 2px dashed ...`), per-side widths (`border-left-width`, `border-bottom: 0`) | proven in Figma, measured (`dashPattern`, round caps on dotted, independent side weights; see `STATUS-PASTE.md`) |
| Fill alpha, CSS opacity | proven in Figma (alpha/opacity fills match browser RGB) |
| Inline words (`<b>`, `<a>`) kept inside paragraph text | proven in Figma (single text block, no duplicate words) |
| CSS `linear-gradient(...)` (angles, `to <side>`, `to <corner>`, 2+ stops, stop alpha) | proven in Figma, measured (interior samples within 6/255 of Chrome; see `STATUS-PASTE.md`) |
| Drop shadows, multiple shadows, inset shadows (`box-shadow`) | proven in Figma, measured (rounded-rect drop shadows within 6/255; inset interior matches; see known limits for `FRAME` spread) |
| Composite glyph `i` (signed `i8` byte args in TrueType composite glyphs) | fixed; dot sits over the stem in Figma (x 569..572 for both) |
| Images (`<img>`, CSS `background-image: url(...)`): PNG/JPEG/WebP/GIF, `data:` URLs, SVG rasterised, `object-fit` / `background-size` (stretch/fit/cover/tile) | proven in Figma, measured (quadrant colours exact, `contain` letterbox bars `#eef0f4` exact, inline `data:` and SVG circle rendered; see `STATUS-PASTE.md`) |
| Multi-layer `background-image` (linear gradient over image over solid fill, CSS layer order) | proven in Figma, measured (translucent white gradient over bitmap within 1.5/255; see `STATUS-PASTE.md`) |
| CSS `radial-gradient(...)` (circle/ellipse, explicit lengths or %, closest/farthest side/corner, `at <position>`) | proven in Figma, measured (centre, 50% ring, edge and clamp samples within tolerance at 100% zoom; stored transform identical to the computed one; see `STATUS-PASTE.md`) |
| CSS `conic-gradient(...)` (`from <angle>`, `at <position>`, quadrant/sector stops) | proven in Figma, measured (all four quadrants at `from 0deg` and `from 45deg at 30% 70%` match CSS orientation; stored `GRADIENT_ANGULAR` transform identical; see `STATUS-PASTE.md`) |
| Repeating gradients (`repeating-linear/radial/conic-gradient`) | proven in Figma, measured (linear stripes, radial rings incl. corners past the ending shape, 12 conic sectors; see `STATUS-PASTE.md`) |
| Colour hints inside gradients (`red, 25%, blue`, multiple hints, hints outside 0..100%) | proven in Figma, measured (linear/radial/conic: 58/58 samples within 3/255 of the CSS model; stored stops identical; see `STATUS-PASTE.md`) |
| `in <colour-space>` gradient interpolation (16 spaces: `srgb`, `srgb-linear`, `display-p3`, `a98-rgb`, `prophoto-rgb`, `rec2020`, `lab`, `lch`, `oklab`, `oklch`, `xyz`/`xyz-d65`, `xyz-d50`, `hsl`, `hwb`; hue methods `shorter`/`longer`/`increasing`/`decreasing`; with alpha and hints) | proven in Figma, measured (8 probes: 172/174 samples within 8/255, worst 7.2/255 on the steepest OKLCH sweep; stored stop lists identical to the scene JSON; see `STATUS-PASTE.md`) |
| Live-site fidelity fixes (v0.7.0): background sprites and single-axis repeat strips as cropped child rects, `<input type="image">` bitmap, text-input value / placeholder, password masking, CSS `letter-spacing` and underline / line-through on `TEXT` nodes | proven in Chrome 159, measured (unit fixtures `#sprite`, `#strip`, `#searchinp`, `#pwinp`, `#goimg`, `#lsdeco` in `tools/dom-convert-test.mjs`, including pixel samples of the cropped PNGs; wasm test `json_text_letter_spacing_and_decoration_reach_the_node`; live `https://www.indofood.com/` captured in the real extension and pasted into `figma.com` as a 1524 x 756 `body` frame — icons, logo, search placeholder + button, single nav strip, slider dots and division strip match the live page; see [Live capture on indofood.com](#live-capture-on-indofoodcom-v070)) |

## Figma in the browser (figma.com)

Spot check on 2026-12-30 with the unpacked extension (v0.3.1, same engine as
v0.3.0) in a separate Chrome 159 profile: the local fixture page was captured
with `Ctrl+Shift+E`, a new Drafts design file was created on `figma.com`, and
the payload was pasted with `Ctrl+V` in the canvas. The full matrix above was
measured in Figma Desktop; this check covers one fixture with a page frame, a
card frame (gradient, drop shadow, 16 px radius), a row with a button and a
rounded rectangle, and six text blocks.

- **Payload:** fig-kiwi v110, 14 `nodeChanges` - `DOCUMENT` 1, `CANVAS` 1,
  `FRAME` 5, `TEXT` 6, `ROUNDED_RECTANGLE` 1.
- **Copy-back:** after `Ctrl+A` + `Ctrl+C` Figma returned 15 `nodeChanges` - the
  same 13 scene layers (plus `DOCUMENT` and Figma's `Internal Only Canvas`) with
  the same names, types, sizes, fills, shadow, corner radii, text strings, fonts
  (`Inter` Regular/SemiBold/Bold at 14/16/22/34 px), line heights, letter
  spacing and alignment (`Capture page` stays centred). Figma omits
  default-valued fields (`textAutoResize: NONE`, left alignment) when it writes
  its own copy, so the comparison normalises absent enum fields to defaults.
- **UI:** the layers appear in the Layers panel under `body` → `main`
  (`WebPaste Fixture`, `div.row`, `div.card`, the two paragraphs); selecting a
  text layer shows Inter typography, and selecting `div.card` shows the linear
  gradient fill, drop shadow and 16 px radius. Screenshots:
  [`figma-web-paste.png`](assets/figma-web-paste.png) (text layer selected) and
  [`figma-web-paste-card.png`](assets/figma-web-paste-card.png) (card frame
  selected).
- **Observed edge (engine, not paste):** the fixture button uses the system
  font `Segoe UI` (no `@font-face`), so the engine falls back to bundled Inter
  SemiBold; the wider fallback wraps `Capture page` onto two lines inside the
  121×34 button, which clips the second line — the wrapping limit described
  under *Wrapping* below. The paragraph's inline `<b>`/`<i>`/`<a>` words stay in
  one text block with the paragraph's single style, as documented under *Text*.

## Real site (github.com/aindragt/CodeToFrame)

Proof on a live, script-heavy page, on 2026-12-30: the unpacked extension in a
separate Chrome profile captured `https://github.com/aindragt/CodeToFrame`
(dark theme, 1371 x 7221 px) and the payload was pasted into a **new** Figma
Desktop file (`Untitled`). The team file `PBL` was not touched.

- **First paste, pre-fix converter (v0.3.1 code):** fig-kiwi v110, 230
  `nodeChanges` - 228 layers (`FRAME` 145, `TEXT` 76, `ROUNDED_RECTANGLE` 7).
  The copy-back returned the same 228 layers in the same order with identical
  sizes, fills and fonts. But 12 of the 76 text layers (53,441 of 54,379
  characters) were words the page never paints: JSON `<script
  type="application/json">` payloads (`codeViewRepoRoute`, `docsUrl`, ...),
  `display:none` session flash text (`You signed in with another tab or
  window...`), hidden "You must be signed in..." / "You can't perform that
  action..." messages, and 1 x 1 clipped `sr-only` labels (`Skip to content`,
  `Navigation Menu`, `Appearance settings`, `Repository navigation`,
  `Folders and files`, `Footer navigation`). See
  `spikes/clipboard-dump/STATUS-PASTE.md`.
- **Fix (v0.3.2, `extension/dom-to-scene.js`):** `isRendered()` (display,
  visibility, opacity, content-visibility), `isSrOnly()` (a box of at most
  2 x 2 px with overflow hidden/clip, any `clip: rect(...)` or `clip-path`),
  `isVisible()` now rejects both, `isInlineTextLike()` folds non-rendered
  elements with no text, and `collectText()` skips `SKIP_TAGS`, non-rendered and
  sr-only children. Unit cases in `tools/dom-convert-test.mjs`
  (`#hiddenwrap`, `#hiddenblock`, `#partial`, `#srwrap`).
- **Re-capture with the fix (same live page):** 166 converted elements, 202
  `nodeChanges` - `DOCUMENT` 1, `CANVAS` 1, `FRAME` 136, `TEXT` 56,
  `ROUNDED_RECTANGLE` 8 - 809 characters of text, 0 hits for every leak marker,
  visible sample text correct (`Products`, `Pricing`, `Sign in`, `aindragt`,
  `CodeToFrame`, `Issues`, `About`, `Readme`, `MIT license`, ...).
- **Re-paste and copy-back:** Figma returned 203 `nodeChanges` - the same 200
  layers under `body.logged-out` plus `DOCUMENT`, the page `CANVAS` and Figma's
  empty `Internal Only Canvas`. Per node type, size, fill paints (including
  alpha), corner radius and transform are identical; all 56 text strings are
  identical; fonts are `Inter` Regular 28 / Medium 3 / SemiBold 25 at 14 / 16 /
  12 / 11 px, the same multiset as the payload. `{"props"`, `codeViewRepoRoute`,
  `You signed in`, `Skip to content`, `Folders and files`, `Navigation Menu`,
  `Appearance settings` occur 0 times in the copy-back.
- **Screenshot:** [`github-vs-figma.png`](assets/github-vs-figma.png) - the live
  page (1280 x 900), the Figma Desktop paste (frame `body.logged-out` selected:
  1371.2 x 7221.19, fill `#0D1117`), and the copy-back rendered as layers.
  (v0.3.2 proof; the v0.4.0 screenshot below replaces it.)
- **Limits seen on this page (not regressions):** all 56 text layers fell back
  to bundled Inter (the page's own `Mona Sans VF` files are not fetched by the
  capture); the file list and README body sit beyond the 24-level depth cap and
  are not captured; the captured viewport had 0 `IMAGE` paints. All captured
  text uses 11 / 12 / 14 / 16 px (Regular, Medium, SemiBold); larger page
  headings were not among the captured nodes. The header's
  "Sign up" pill is a 75 x 32 white frame (radius 6) with a black `Sign up`
  text layer inside it, matching the page.

### v0.4.0 re-capture: capture completeness

Same live URL, captured by the unpacked extension with the v0.4.0 converter
(engine and scene JSON unchanged). Two runs are recorded here: the first on
2026-12-30 14:10 local time (the run the release notes quote), and a second one
three hours later at 17:02 after the v0.4.0 commit landed on `main` and the page
had grown (the release itself, new commit rows, 37 commits). The first run is
the before/after baseline; the second is the one whose screenshot and copy-back
are in the README.

| | v0.3.3 converter | v0.4.0 (first run, 14:10) | v0.4.0 (re-run, 17:02) |
|---|---|---|---|
| Visible elements / inline `<svg>` / pseudo-elements / `<img>` | - | 1038 / 67 / 12 / 12 | 1097 / 67 / 12 / 12 |
| `nodeChanges` in the payload | 202 | 1015 | 1112 |
| Layers | 200 | 1013 | 1110 |
| `FRAME` / `TEXT` / `ROUNDED_RECTANGLE` | 136 / 56 / 8 | 620 / 316 / 77 | 667 / 364 / 79 |
| Image fills | 0 | 63 (53 inline-SVG icons + 10 `<img>`) | 63 (53 + 10) |
| Stroke nodes | 10 | 88 (64 independent side widths, 24 uniform) | 88 (64 / 24) |
| Effect nodes | 4 | 13 | 13 |
| Characters of text | 754 | 11,679 | 14,053 |
| Visible DOM text tokens in the scene | 72 / 576 (12.5 %) | 563 / 576 (97.7 %) | 623 / 636 (98.0 %) |
| Clipboard HTML | 112,607 chars | 1,534,853 chars | 1,627,153 chars |
| Frame `body.logged-out` | cut at depth 24 | 1264.8 x 7799.15 | 1264.8 x 8406.35 |
| Deepest converted node | cut at depth 24 | depth 33 (cap 48) | depth 33 (cap 48) |

The re-run has 97 more layers than the first run only because the page changed:
the v0.4.0 commit itself, the README section that describes v0.4.0, the new
file rows (`.github/workflows`, `crates`, `docs`, ...), the `7 Tags` row and
the `37 Commits` counter are new text. Both runs have the same 63 image fills
and the same 42 unique PNG hashes.

- **What the old capture lost.** The v0.3.3 scene had no README (the
  `div.Box_1__CzsAnb` README area was cut at the 24-level cap and came out as a
  single `ROUNDED_RECTANGLE`), no icons or logos, no table borders, no
  pseudo-element bars or badges and no code-block line breaks. The DOM probe
  showed why: all 67 icons are inline `<svg>` (not `<img>`), the README table
  uses `border-collapse: collapse` with `td` borders and a second table uses
  `separate` with cell backgrounds, and GitHub's underline and breadcrumb marks
  are `::after` boxes with `content: ""`.
- **In-page `captureScene()` run (re-run, 17:02).** 819 converted elements
  (364 text, 79 rects, 11 skipped, 60 images, 5 images skipped, 0 fonts, not
  truncated), 67 inline SVGs collected and rasterised to 47 unique PNGs
  (698,996 bytes), 19 image URLs (14 loaded; GitHub avatars refuse CORS and are
  skipped), scene JSON 1,065,573 chars with 899,548 chars of base64 images.
  Timings in the tab: collect 93 ms, images + fonts 3449 ms, inline SVGs 215 ms,
  convert 1311 ms, total 5067 ms (the first run: 2342 / 449 / 3347 ms, total
  6230 ms; network-dependent). The full extension capture including clipboard
  polling took 8.5 s.
- **Text coverage.** In the re-run 623 of 636 DOM text tokens appear in the
  scene. The 13 missing are words the page never paints - `sr-only` headings
  (`Navigation Menu`, `Latest commit`, `History`, `Folders and files`,
  `Topics`, `Watchers`, `Footer`, ...) - or tokenizer joins (`Fork` + `0` is
  `Fork0` in `innerText` but two layers `Fork` and `0` in the scene; same for
  `Star0`). Visible text that was missing before is present now: the sidebar
  Languages list (`HTML 51.2 %`, `JavaScript 24.4 %`, `Rust 20.8 %`,
  `PowerShell 3.6 %` with their colour dots), the `Fork 0` / `Star 0` counters,
  README headings, code blocks (`npm run build`, `npm test`, ...) and table
  cells.
- **Paste and copy-back (re-run).** The payload was pasted with `Ctrl+V` into a
  new scratch Figma Desktop file (`Untitled`; the team file `PBL` was not
  touched): frame `body.logged-out`, 1264.8 x 8406.35 px, fill `#0D1117`, with
  the header, Octicons, README logo, README screenshots, file table, sidebar
  cards and the footer visible. After `Ctrl+A` + `Ctrl+C` Figma returned 1113
  `nodeChanges`: the same 1110 layers (`FRAME` 667, `ROUNDED_RECTANGLE` 79,
  `TEXT` 364) plus `DOCUMENT`, the page `CANVAS` and `Internal Only Canvas`.
  Compared by `(type, name)`: 0 missing, 0 extra, 0 size differences, 0 text
  differences (14,053 characters), fills SOLID 561 and IMAGE 63 in both, the
  same 42 unique image hashes, 88 stroke nodes, 13 effect nodes and the same
  font multiset (`Inter` Regular 293, SemiBold 57, Medium 13, Bold 1). The
  first run's copy-back was identical the same way (1013 / 1013 layers, 11,679
  characters, SOLID 471, Regular 246 / SemiBold 56 / Medium 13 / Bold 1).
- **Screenshot:** [`github-vs-figma.png`](assets/github-vs-figma.png) - top
  left the live page (Chrome, dark, 1280 x 900), top right the same capture's
  Figma copy-back rendered as layers (fills with alpha, the 42 PNGs, strokes and
  text; first 900 px), bottom the maximized Figma Desktop window after `Ctrl+V`
  with `body.logged-out` selected (1264.8 x 8406.35, fill `#0D1117`).
- **Limits seen on this page.** All text is still `Inter`: the page declares 0
  usable `@font-face` rules (only "Noto Sans Backtick Fix" with `local()`
  sources; all 24 stylesheets readable), and its computed `Mona Sans VF` is a
  locally installed font a content script cannot read. 5 of 19 image URLs did
  not load: 3 `avatars.githubusercontent.com` avatar sizes and 2
  `camo.githubusercontent.com` README images refuse CORS, so they are skipped
  and counted in `stats.imagesSkipped`. Icons are PNG image fills at 4x, not
  vector nodes (the v0.4.0 converter; v0.5.0 turns simple inline SVGs into
  `VECTOR` nodes - see [Vector nodes](#vector-nodes-v050)). In the README
  render of the copy-back some file-table commit
  messages run into the date column: the text layer is 474 px wide (the
  browser's own width for a 14 px Inter line with -1.8 px tracking), while the
  desktop renderer here used wider system Segoe UI glyphs; Figma's own canvas
  is what the bottom panel shows.
- **Payload check without a browser (pure Rust, 2026-12-30).** The Figma Web
  re-check could not be done in an isolated profile: a copy of the signed-in
  profile's storage landed on `figma.com/login` (the copied cookie store did
  not carry the Figma session), and no credentials were entered. What was
  checked instead is the payload itself with the real Rust code, no browser
  and no Figma:
  `cargo run -p codeframe-core --example roundtrip -- <clipboard.html>` (source
  in `crates/core/examples/roundtrip.rs`). On the re-run payload (the clipboard
  dump `gh-final.clip.html`, 1,627,153 chars; payload 1,145,479 bytes, fig-kiwi
  v110): the message decodes to 5,363,328 bytes, re-encodes **byte-identical**
  and decodes to an equal `Message`; 1112 `nodeChanges` (`FRAME` 667,
  `TEXT` 364, `ROUNDED_RECTANGLE` 79, `DOCUMENT`, `CANVAS`), fill paints SOLID
  649 and IMAGE 63 (561 SOLID fill paints + 88 SOLID stroke paints), 88
  stroke nodes, 13 effect nodes, 14,053 characters of
  text, fonts `Inter` Regular 293 / SemiBold 57 / Medium 13 / Bold 1, 42
  unique image names and all 63 image fills whose blob hashes (SHA-1) to the
  paint's name. On the first-run payload (`gh-after4.clip.html`): 1015
  `nodeChanges`, SOLID 559 (471 + 88) + IMAGE 63, 88 strokes, 13 effects,
  11,679 characters, Regular 246 / SemiBold 56 / Medium 13 / Bold 1, 42
  names, 63/63 blob hashes - the same totals as the Figma Desktop copy-back
  of that run (1013 layers, 11,679 characters, fill paints SOLID 471 / IMAGE
  63, 88 stroke nodes, 13 effects, the same fonts and image hashes).
  This proves the payload Figma receives is well-formed and lossless through
  the encoder; it does not replace a real paste in Figma Web.

## Vector nodes (v0.5.0)

On 2026-12-30 the v0.5.0 converter was pasted into a **new** scratch Figma
Desktop file (`Untitled`, Drafts/Free; the team files `PBL` and
`UAS - Indra Pramudya` were not touched) and copied back. The fixture is a
384 x 72 `div#vecfig` with a title and a row of 11 inline `<svg>`: nine simple
ones (`icon1` filled path, `sh-curve` cubic stroke with a round cap, `sh-rect`,
`sh-circle`, `sh-line`, `sh-poly` polygon, `sh-open` open polyline,
`sh-hole` even-odd donut, `sh-group` translated `<g>` with two rects) and two
fallback ones (`fb-opacity` opacity 0.5, `fb-rotate` rotated rect). It was
captured by the real `dom-to-scene.js` (`captureScene`) and built into the
clipboard payload by the wasm engine.

- **Payload:** 27 `nodeChanges` = 25 layers: `FRAME` 12, `TEXT` 1, `VECTOR`
  10, `ROUNDED_RECTANGLE` 2; 33 blobs. `stats`: 14 elements, 10 vectors, 2
  images (the two fallback SVGs stay 4x PNG image fills).
- **Paste and copy-back:** `Ctrl+V`, then `Ctrl+A` + `Ctrl+C` returned 28
  `nodeChanges` = the same 25 layers plus `DOCUMENT`, the page `CANVAS` and
  `Internal Only Canvas`. Compared node by node: 0 differences in type, name,
  depth, size, fill paints, stroke paints and `strokeWeight`; all 10 `VECTOR`
  blobs came back **byte-identical** (216 B `icon1`/`sh-rect`/`sh-circle`/
  `sh-group` x2, 68 B `sh-curve`/`sh-line`, 172 B `sh-poly`, 108 B `sh-open`,
  408 B `sh-hole`). Figma does not re-fit size or transform and keeps
  `normalizedSize {0,0}`.
- **What the blobs encode:** the filled shapes carry one region with word 1
  (non-zero) and a loop of segment indices (`[0,1,2,3]`; triangle
  `[0,1,2]`); `sh-curve` (2 vertices, 1 cubic segment, `strokeCap` ROUND,
  weight 2), `sh-line` (weight 1.5) and `sh-open` (3 vertices, 2 segments) are
  stroke-only networks with 0 regions; `sh-hole` has 10 vertices, 8 segments
  and one region with word 0 (even-odd) and two loops of segment indices,
  `[0,1,2,3]` and `[4,5,6,7]`.
- **Screenshot:** [`assets/vector-nodes-figma.png`](assets/vector-nodes-figma.png)
  - the scratch file with `div#vecfig` (384 x 72) selected: title, blue square,
  round-capped black arc, green rect, blue circle, magenta line, orange
  triangle, blue chevron, black donut, two red squares, grey 50 % square and
  black rotated octagon (the two raster fallbacks).
- **Crash found and fixed on the way.** The first full payload crashed Figma
  Desktop on paste ("Something went wrong", Error ID
  `1ef9380127c6486497d3dec2071f2d5e`). Bisecting: a single filled square
  pasted and came back as a `VECTOR` node; curve + rect + circle pasted; the
  even-odd donut alone crashed (`c44111175e4f477a99e944dd3c5178bb`). Pasting
  the donut as plain SVG text into Figma and copying it back showed the region
  loops list **segment indices** (not vertex indices) and the region word's
  low bit is `1` for non-zero, `0` for even-odd (the inverse of the kiwi
  `WindingRule` enum). `opsToNetwork` now emits segment-index loops, the
  encoder packs the bit correctly, and `VectorNetwork::validate` rejects
  out-of-range indices and loops that are not closed chains of segments
  before a blob is emitted. After the fix the donut alone pasted and copied
  back byte-identical, then the full payload did. Details and the wire format:
  [VECTOR-NODES.md](VECTOR-NODES.md).
- **Not proven:** editing a vector network interactively in the Figma UI;
  Figma in the browser with a VECTOR payload. The live GitHub re-capture with
  this converter is covered in the next section.

## Vector nodes on the live GitHub page (v0.5.1)

2026-12-30/31, `https://github.com/aindragt/CodeToFrame` captured by the
unpacked extension (Chrome 159, 1280 x 900, real `Ctrl+Shift+E`), pasted into
a new scratch Figma Desktop file (`Untitled`, Drafts/Free; the team files
`PBL` and `UAS - Indra Pramudya` were not touched) and copied back.

- **The v0.5.0 converter failed on this page.** The live capture with v0.5.0
  failed with `vector network loop is not a closed chain of segments` and
  nothing was pasted: the engine's
  `VectorNetwork::validate` rejected a loop. Injecting `dom-to-scene.js` into
  the live page showed 67 inline `<svg>` -> 48 valid vector, 16 invalid
  (`octicon-link` x14, `octicon-book` x2), 3 raster. Both paths return to
  their start within 1e-6 but the last vertex rounds differently from the
  first across a 0.005 boundary: `octicon-link` starts at `7.775, 3.275` and
  ended at `[7.78, 3.27]` vs start `[7.78, 3.28]`; `octicon-book` ended at
  `[8.75, 4.75]` vs start `[8.76, 4.75]`. `opsToNetwork` closed the loop from
  the last vertex to the first segment's start vertex, two vertices whose
  rounded coordinates differ. Fix (v0.5.1): `finishRun` snaps the last vertex
  onto the first vertex when the run is closed at its start, and
  `vectorLayerValid` mirrors `validate()` in JS so any remaining bad network
  returns `null` and falls back to the raster icon instead of failing the
  page. Unit fixtures: the real `octicon-link` and `octicon-book` paths in
  `#svgshapes` (`tools/dom-convert-test.mjs`).
- **DOM (v0.5.1 capture):** 1132 visible elements, 67 inline `<svg>`, 12
  pseudo-elements, 2 tables (23 rows, 75 cells), 13 `<img>`, page height 9389
  px.
- **SVG classification after the fix:** 64 of 67 SVGs vector-eligible (0
  invalid networks), 3 raster fallbacks (`octicon-mark-github` 32 px and
  24 px, `octicon-release` 16 px). 14 `octicon-link` icons live in `a.anchor`
  elements with `opacity: 0` (hover-only permalinks) and are skipped by the
  scene walker (same as in v0.4.0); the 50 visible vector SVGs produce 53
  `VECTOR` layers (3 icons have two shapes: `octicon-issue-opened` once and
  `octicon-copy` twice).
- **Payload:** 1259 `nodeChanges` = 1257 layers: `FRAME` 768,
  `ROUNDED_RECTANGLE` 41, `VECTOR` 53, `TEXT` 395; fill paints SOLID 680 /
  IMAGE 14 (11 `<img>` + 3 raster SVG fallbacks; 14 unique hashes), 95 stroke
  nodes, 14 effect nodes, 16,050 characters of text, fonts `Inter` Regular
  322 / Medium 13 / SemiBold 59 / Bold 1, 13,930 blobs. All 53 vector networks
  valid: 60,448 bytes of blobs (216-3,944 B per blob), 35 regions with more
  than one loop.
- **Paste and copy-back:** `Ctrl+V` into the fresh scratch file, then `Ctrl+A`
  + `Ctrl+C` returned 1260 `nodeChanges` = the same 1257 layers plus
  `DOCUMENT`, the page `CANVAS` and `Internal Only Canvas`. Compared node by
  node: 0 differences in type, name, depth, size, transform, fill paints,
  stroke paints, `strokeWeight`, radius, text, font, fontSize, lineHeight,
  effects and `normalizedSize`; all 53 `VECTOR` blobs came back
  **byte-identical** (SHA-1 of every network blob equal to the payload).
- **Screenshot:** [`assets/github-vector-figma.png`](assets/github-vector-figma.png)
  - the scratch file zoomed to the repository file list with the `<>` tab
  octicon selected: Layers shows `svg.octicon` -> `svg.octicon`, Properties
  shows the editable **Vector path** (16 x 16, fill `#9198A1`).
- **Re-run after the version bump:** 1224 `nodeChanges`, the same 53 `VECTOR`
  and 14 image fills; the 35-node difference is GitHub's asynchronously
  rendered "latest commit" detail box, which had not appeared in that run
  (same DOM probe: 1132 elements, 67 SVGs, 9389 px).
- **Compared with v0.4.0 on the same page:** the v0.4.0 capture had 63 image
  fills (53 inline-SVG icons + 10 `<img>`) and 0 `VECTOR` nodes; v0.5.1 has
  14 image fills (3 SVG fallbacks + 11 `<img>`) and 53 `VECTOR` nodes. The
  page itself also changed between the two captures (README text, file list,
  commit counter), so layer totals differ for that reason too.
- **Not proven:** editing a vector network interactively in the Figma UI;
  Figma in the browser with a `VECTOR` payload.

## Viewport frame, scrolling, fixed and sticky (v0.6.0)

2026-12-31, Figma Desktop scratch `Untitled` file (Drafts/Free; the team files
`PBL` and `UAS - Indra Pramudya` were not touched). A whole-page capture is
now framed at the browser viewport; overflow below or beside the fold is left
as children of that frame and the frame carries Figma's prototype scroll
settings.

- **Dashboard fixture payload.** A synthetic page (fixed sidebar 240 px, fixed
  top bar at x 240, fixed 56 px floating button bottom-right, sticky
  sub-heading inside the main column, 14 rows and a closing card) captured in
  headless Chrome at 1247 x 704 CSS px, scroll height 1217: 104 elements, 70
  text nodes, 172 `nodeChanges` (`DOCUMENT` 1, `CANVAS` 1, `FRAME` 100,
  `TEXT` 70), 1482 blobs. Root frame `body` 1247 x 704, fill `#f3f5f8`,
  `scrollDirection: VERTICAL`, `frameMaskDisabled: false`; children `div.main`
  (240,0 1007 x 1216.63; holds `div#subhead` at 0,56 flagged sticky and
  `div.content`), then `div#sidebar` (0,0 240 x 704), `div#topbar` (240,0
  1007 x 56) and `div#fab` (1159,616 56 x 56) as the last three children.
- **First paste, all sibling positions `"!"` (before the order fix).** Figma
  re-indexed the duplicates and moved the first child (`div.main`) to the top:
  copy-back positions were ` ~` (`div#sidebar`), ` ~O` (`div#topbar`),
  ` ~f` (`div#fab`), `!` (`div.main`), and all three fixed children came back
  `scrollBehavior: SCROLLS` while the frame kept `scrollDirection: VERTICAL`
  and the sticky sub-heading kept `STICKY_SCROLLS`. Toggling "Fix position when
  scrolling" on `div#topbar` by hand in Figma moved it to position `"` and wrote
  `FIXED_WHEN_CHILD_OF_SCROLLING_FRAME`; no node carried
  `fixedChildrenDivider`. Fix: `position_key` gives every sibling a distinct
  ascending key over `!`..`~` (base 94, fixed width per parent).
- **Paste + copy-back with the order fix.** 173 `nodeChanges` (`FRAME` 100,
  `TEXT` 70). The root frame kept `scrollDirection: VERTICAL` and
  `frameMaskDisabled: false`; `div#sidebar`, `div#topbar` and `div#fab` came
  back `FIXED_WHEN_CHILD_OF_SCROLLING_FRAME`; `div#subhead` came back
  `STICKY_SCROLLS`; positions came back exactly as sent (`!!"`, `!!#`, `!!$`,
  `!!%` for the root's four children, `!!"` / `!!#` for `div.main`'s two); no
  `fixedChildrenDivider` on any node.
- **UI:** the Layers panel shows `body` with a **FIXED** section (`div#fab`,
  `div#topbar`, `div#sidebar`) and a **SCROLLS** section (`div.main`); the
  Design panel shows W 1247, H 704, **Clip content** checked, fill `F3F5F8`;
  the Prototype tab shows **Scroll overflow: Vertical**. Screenshot:
  [`assets/dashboard-viewport-figma.png`](assets/dashboard-viewport-figma.png).
- **Present:** after 12 mouse-wheel ticks the list showed items 7-14 and the
  closing card while the sidebar, the top bar ("Buat Pengajuan Proposal",
  "Indra - Admin") and the floating "+" button stayed in place. Screenshot:
  [`assets/dashboard-viewport-proto.png`](assets/dashboard-viewport-proto.png).
  The sticky `div#subhead` was not visible below the fixed top bar after
  scrolling: Figma sticks a sticky child to the top of the scrolling frame and
  has no CSS `top` offset, so it is treated as a flag only.
- **Live GitHub re-capture** (`github.com/aindragt/CodeToFrame`, Chrome 159,
  window 1280 x 900 at scale 1, viewport 1249 x 805, scroll height 10014,
  real `Ctrl+Shift+E`): 1236 `nodeChanges` = 1234 layers - `FRAME` 755,
  `ROUNDED_RECTANGLE` 31, `VECTOR` 54, `TEXT` 394; fill paints SOLID 674 /
  IMAGE 15 (15 unique hashes), 90 stroke nodes, 12 effects, 16,195 characters
  of text, fonts `Inter` Regular 324 / Medium 12 / SemiBold 57 / Bold 1,
  14,063 blobs; 54/54 vector networks valid (61,120 blob bytes, 36 regions
  with more than one loop). Root frame `body.logged-out` 1249 x 805,
  `scrollDirection: VERTICAL`, `frameMaskDisabled: false`, one child
  `div.logged-out`; the latest-commit box `div.Box_3__Na7qEQ` is
  `STICKY_SCROLLS`; the repo page has no viewport-fixed element, so no fixed
  child. Paste into the fresh scratch `Untitled` file + copy-back: 1237
  `nodeChanges` with the same layer counts, `scrollDirection: VERTICAL` and
  the sticky flag intact. Screenshot:
  [`assets/github-viewport-figma.png`](assets/github-viewport-figma.png)
  (`body.logged-out` selected: W 1249, H 805, Clip content checked, fill
  `0D1117`). Layer counts differ slightly from v0.5.1 (1257 layers at
  1265 x 900) because the viewport height and the asynchronous page content
  differed between the two captures.
- **Tests:** `tools/dom-convert-test.mjs` frames the `PAGE` fixture (with a
  fixed bar and a sticky heading) at the headless viewport, asserting the root
  frame equals the client size, `scroll: vertical`, `clip: true`, the fixed bar
  hoisted last with `scrollBehavior: "fixed"` at x/y 0 and viewport width, the
  sticky heading flagged, and only those nodes carrying a scroll behaviour;
  `viewport: false` restores the old tall frame (height equals the body box);
  a short page gets a plain viewport frame with no scroll/clip; `srcdoc`
  iframes at 300 x 150 cover `horizontal` and `both`. Rust:
  `json_scroll_frame_sets_scroll_direction_clip_and_scroll_behavior`,
  `json_scroll_values_horizontal_both_and_text_sticky` and
  `json_sibling_positions_are_distinct_and_ascending` (96 siblings: two-digit
  keys, distinct and ascending). `npm run test:e2e` measured viewport
  1021 x 703, `scrollDirection: VERTICAL`, Clip content on, card bottom
  1285 > 703, 50 `nodeChanges`; `npm test` and `npm run test:e2e` pass.
- **Not proven:** horizontal and both-axis scrolling in a Figma Present
  session; `position: fixed` inside a transformed / filtered / contained /
  `will-change` ancestor (not hoisted, stays a scroll child); Figma in the
  browser with a scrolling payload; a sticky offset (`top`) in Figma.

## Popup UI

In v0.7.0 `extension/popup.html`, `extension/popup.css` and `extension/popup.js`
were redesigned and translated to English, the capture toast in
`extension/content.js` became a Shadow DOM card, and the background/content
error strings are English too (`no active tab`, `this page can't be accessed by
the extension (chrome:// or the Web Store)`, `Clipboard was blocked: click the
page once, then run the capture again`). In v0.7.1 the clipboard write moved to
an offscreen document, so the last string is only the content script's
last-resort fallback when the background path fails and the page is focused.
All of it was driven in Chrome 159
(Windows) with the unpacked extension loaded from `extension/` by
`tools/popup-screenshots.mjs` (`npm run screenshots:popup`): the popup page is
opened as a tab, the fixture capture runs through the real `Ctrl+Shift+E`
shortcut (the same path as `tools/extension-manifest-e2e.mjs`) and then through
the popup button. Screenshots, all 2x: `docs/assets/popup.png` (light, copied
state), `docs/assets/popup-dark.png` (dark, copied state),
`docs/assets/popup-states.png` (idle / capturing / copied / truncated / error
in light and dark, 360 px wide) and `docs/assets/toast.png` /
`docs/assets/toast-dark.png` (the in-page toast over the fixture page, light
and dark card).

- **Design.** Paper (`#f2eee3`) or pine ink (`#0b120f`) ground under a deep
  ink masthead with the app icon, name, tagline and the version read from
  `manifest.json`; a brand-green capture button dressed as a selection frame
  (four corner brackets that step in on hover/focus, an amber pixel pip and a
  scan bar while capturing); panels for the five states; "How it works" with
  three numbered steps and `<kbd>` keycaps; footer with "Works in Figma Desktop
  and figma.com", the "Made by Indra Pramudya" credit linking to
  `https://github.com/aindragt` and a GitHub link. Tokens and every measured
  pair are in `docs/brand/README.md` (UI tokens).
- **States, from real captures.** A local fixture page captured through the
  shortcut and the popup button returned `7 elements / 4 text layers / 2 boxes`
  and rendered the green success panel with the three-column count strip and
  `Open Figma and press Ctrl+V.`; a page with 2150 extra tiles hit the cap
  (`2001 elements / 2 text layers / 1998 boxes`) and added the amber
  `Capture truncated. The page exceeds 2000 elements or 48 levels deep, so some
  content was left out.` block. Clicking the button while the popup's own tab
  was active produced the error panel `This page can't be captured` (`#status`
  carries `.bad`, `data-state="error"`; body explains `chrome://` and the Web
  Store). The capturing state was held open with a pending
  `chrome.runtime.sendMessage`: button disabled, label `Capturing…`, four
  blinking pixels and the title `Capturing page…`. `#status` also carries
  `data-state="busy" | "ok" | "error"`, which is what the e2e test waits on.
- **Toast.** The success toast read through the host's open shadow root:
  `Page copied to clipboard` · `CodeToFrame` · `7 elements · 1 page font` ·
  `Press Ctrl+V in Figma` (the check tile, keycaps and the draining progress
  bar are rendered; see `docs/assets/toast.png` and `toast-dark.png`).
  The truncated toast reads `Page copied — capture truncated` ·
  `2001 elements · the page exceeds 2000 elements or 48 levels`. The e2e test
  sees the same card on its own fixture: `Page copied to clipboard` ·
  `CodeToFrame` · `38 elements · 1 page font` · `Press Ctrl+V in Figma`.
  Toast text pairs: light title 16.99 : 1, detail/label 5.83 : 1; dark title
  15.66 : 1, detail/label 7.50 : 1; tiles 6.10-12.11 : 1.
- **Contrast.** Every visible text node in every popup state (24-35 nodes per
  screenshot, 12 state/theme/width combinations) was compared with its nearest
  opaque background: 0 nodes below 4.5 : 1. Lowest in light: 5.26 : 1 (the
  `GitHub` link, `#1e6f50` on `#f2eee3`); lowest in dark: 6.95 : 1 (`+`
  between keycaps, `#9aada0` on the success panel `#0e231a`). Token pairs are
  in `docs/brand/README.md` (UI tokens).
- **Widths.** The body is a fixed 360 px wide, like every action popup; a tab
  narrower than that scrolls sideways instead of reflowing. A viewport-relative
  width must not be used here: the earlier
  `@media (max-width: 359px) { body { width: 100vw } }` made Chrome size the
  real action popup to its content (246 px), and at that width the masthead
  title `CodeToFrame` overlapped the version pill. The rule was removed; the
  real popup opened through `chrome.action.openPopup()` now measures 360 x 422
  (idle), `scrollWidth` 360, with a 121 px gap between the title and the pill.
  Every state also stays under the 600 px action-popup height cap (idle 422,
  capturing 444, error 462, copied 496, truncated 575), so the real popup never
  scrolls; `tools/popup-screenshots.mjs` asserts the 360 px real-popup width,
  the masthead gap and the 600 px height on every run.
- **Motion.** The toast rises in over 0.24 s and leaves with a 0.16 s fade; the
  button scan bar, pip blink and panel pixels stop, and transitions are removed,
  under `prefers-reduced-motion: reduce`.
- **E2E contract.** `#capture` with the label `Capture this page` and the
  `capture-request` message are unchanged. The idle message is a separate
  `#idle` panel, so `#status` stays empty until a click; `tools/extension-manifest-e2e.mjs`
  now waits on `#status[data-state]` (not `"busy"`), requires the success text
  to contain `Ctrl+V` without `.bad`, and reads the page toast via
  `codetoframe-toast` -> `shadowRoot.querySelector(".card").textContent`
  (`Page copied to clipboard`, an element count, `page font`, `Ctrl+V`).
  `npm run test:e2e` passes on the fixture (viewport 1021 x 703,
  `scrollDirection: VERTICAL`, 50 `nodeChanges`, popup state `ok`). Since
  v0.7.1 Test 2 opens the real action popup with `chrome.action.openPopup()`
  and asserts the popup holds focus while the page does not, so the offscreen
  clipboard write is exercised on every run; see
  [Popup capture without page focus](#popup-capture-without-page-focus-v071).

## Popup capture without page focus (v0.7.1)

Capturing from the action popup used to fail with `Capture failed` /
`Clipboard was blocked: click the page once, then run the capture again` unless
the user clicked the page right after pressing the button. The popup window
takes focus away from the page, and `navigator.clipboard.write` in the content
script requires the calling document to be focused.

- **Reproduced (Chrome 159.0.8154.113, real action popup).** With the fixture
  tab open and focused, `chrome.action.openPopup()` from the service worker
  opened the real action popup; while it was open the page reported
  `{ hasFocus: false, visibilityState: "visible" }` and the popup
  `{ hasFocus: true }`. Clicking `#capture` then returned the error panel
  `Clipboard was blocked: click the page once, then run the capture again` and
  the Windows clipboard stayed empty. The old e2e test never caught it because
  it opened `popup.html` as a background tab while the page tab kept focus.
- **Extension-context probes.** In the same Chrome: service-worker
  `navigator.clipboard.write([ClipboardItem text/html])` rejects with
  `NotAllowedError: Type text/html not supported on write` (even though
  `navigator.clipboard` and `ClipboardItem` exist there);
  `navigator.clipboard.write` inside an offscreen document rejects with
  `NotAllowedError: ... Document is not focused`; `document.execCommand("copy")`
  in an offscreen document with a `copy` listener calling
  `event.clipboardData.setData("text/html" | "text/plain", ...)` returns `true`
  and writes the CF_HTML payload with the page unfocused.
- **Fix.** `extension/content.js` `copyHtml()` sends `{ type: "copy-html", html,
  plainText }` to `extension/background.js`, which creates the offscreen
  document (`extension/offscreen.html`, `reasons: ["CLIPBOARD"]`, new
  `offscreen` permission; one document per extension, creation guarded by a
  shared promise and the single-document rejection swallowed) and forwards the
  payload; `extension/offscreen.js` writes it in the copy event. The content
  script's local `navigator.clipboard.write` remains as a fallback when the
  background path fails and the page is focused. The e2e reads the manifest as
  `permissions: ["clipboardWrite","activeTab","scripting","contextMenus",
  "offscreen"]` with no `host_permissions`, no `content_scripts` and no `tabs`.
- **Payload shape.** `tools/extension-manifest-e2e.mjs` decodes the clipboard
  after both the shortcut and the popup capture and checks the full fixture
  feature set (viewport frame, web font glyphs, strokes, alpha, gradients,
  shadows, images; 50 `nodeChanges`). The CF_HTML written by the popup run is
  64,426 chars: `Version:0.9`, `StartHTML:0000000105`, `EndHTML:0000644426`,
  `StartFragment:0000000141`, `EndFragment:0000644390`, UTF-8 BOM,
  `<html><body><!--StartFragment--><meta charset="utf-8"><span
  data-metadata="<!--(figmeta)...` — the raw-marker shape Figma itself writes
  to the Windows clipboard (`spikes/clipboard-dump/out/*/HTML_Format.txt`) and
  the one `tools/verify-cf-html.mjs` checks. The previous
  `navigator.clipboard.write` path let Chrome re-serialise the fragment with
  `&lt;!--(figma)` escapes, which Figma also accepts; the Rust decoder
  (`crates/core` `extract_from_cf_html` / `unescape_html`) and the e2e
  `decodePayload` read both.
- **E2E.** `npm run test:e2e` passes: `popup focus : {"popup":{"hasFocus":true,
  "vis":"visible"},"page":{"hasFocus":false,"vis":"visible"}}`, popup status
  `Page copied to clipboard` · `38` elements · `5` text layers · `25` boxes ·
  `Open Figma and press Ctrl+V.` (`data-state="ok"`, no `.bad`), clipboard
  verified; the page was still unfocused after the capture returned. The probe
  also clicked `#capture` twice in a row (fresh offscreen document, then the
  already-open one) and ran the shortcut again afterwards — all three wrote the
  payload.
- **Not proven:** a fresh paste of the raw-marker CF_HTML into Figma was not
  repeated in this release (the same byte shape is what Figma's own copy writes
  and what the historical dumps decode); Chrome older than 109 has no
  `chrome.offscreen` and falls back to the content-script write, which still
  needs the page focused.

## Live capture on indofood.com (v0.7.0)

The converter fixes in v0.7.0 came out of a live capture of
`https://www.indofood.com/`: without them the language icons, the navigation
strip and the search field did not match the live page (the whole icon sheet
was stretched into each icon box, the nav strip repeated, the search
placeholder and search button were missing) and plain text inherited the
template's `-1.8` tracking.

- **Real Chrome, figma.com.** Captured on 2027-01-01 in Chrome 159 with the
  unpacked extension loaded from `extension/`: window 1936 x 1048 physical at
  DPR 1.25, CSS viewport 1524 x 756. The page was clicked once and
  `Ctrl+Shift+E` pressed; the toast read `Page copied to clipboard` ·
  `252 elements · 4 page fonts`. The clipboard payload was pasted with `Ctrl+V`
  into a design file on `figma.com` (the user's own signed-in Starter account,
  authorized for this check) as frame `body`, W 1524 H 756, at x -593 y -315;
  the Layers panel shows `body` with `div#vecfig` inside. Checked against the
  live page: the home / ENG / IND language icons, the Indofood logo, the search
  box placeholder (`SEARCH THIS SITE`) and its blue search button, the menu
  row, a single blue nav strip under it, the slider photo with 5 dots and the
  division strip at the bottom of the viewport.
- **Headless harness at the same viewport** (`live-capture.mjs`, 1524 x 756,
  after the fixes): scene root `body` 1524 x 756, clip on, scroll vertical;
  344 layers (212 `FRAME` including the root, 51 `RECTANGLE`, 81 `TEXT`),
  47 images, 4 fonts. Local preview crops (`preview.mjs`) of the slider dots
  and the division strip are byte-identical (SHA-256) to Chrome's screenshot
  at the same viewport; the header crop hashes differ.
- **Unit fixtures** (`tools/dom-convert-test.mjs`): `#sprite` (20 x 10 red|blue
  sheet, 10 x 10 box at `-10px 0`) becomes a 10 x 10 child rect with a new
  cropped hash, mode `FILL`, sampled pixel blue; `#strip` (1 x 4 strip,
  `repeat-x`, `50% 100%` in a 60 x 20 box) becomes a 60 x 4 rect at y 16,
  mode `TILE`; `#goimg` (`<input type="image" src="/sprite.png">`) carries the
  20 x 10 sheet as `STRETCH`; `#searchinp` paints `Search this site` at
  12, 10 in 10 px type; `#pwinp` paints seven bullets and the plain value is
  absent from the scene; `#lsdeco` forwards `letterSpacing: 1.5` and
  `underline: true`. Image stats: 10 images, 1 skipped, 4 hashes in the bank
  (pixel, sprite, strip, sprite crop).
- **Engine** (`crates/core/src/wasm.rs` test
  `json_text_letter_spacing_and_decoration_reach_the_node`): a plain text node
  gets `letterSpacing.value` 0 (not the template's -1.8) and no
  `textDecoration`; a node with `letterSpacing: 2` and `underline: true` gets
  `letterSpacing.value` 2.0, `textDecoration` 1, and its second glyph moves
  2 px right.
- **Not proven:** below-the-fold content of the live page (Press Releases,
  main content, footer) was not compared against Chrome; the paste into
  `figma.com` was checked visually, not by clipboard copy-back; `<select>`,
  `<textarea>` and `checkbox` / `radio` / `range` / `color` / `file` /
  `button` inputs were not part of the live page check.

## Measured, not guessed

Two rules that came out of getting the measurement wrong first:

- **Never trust `Ctrl+C` immediately after `Ctrl+V`.** If Figma selects nothing,
  `Ctrl+C` hands back our own clipboard and the test passes while nothing landed.
  The harness clears the clipboard, then `Ctrl+A` + `Ctrl+C`, and compares node
  counts.
- **A trap in wasm is not a logic error.** `panic = "abort"` hides the message, so
  the wasm build carries a panic hook that writes into a readable memory slot.

## Detailed limits and measured edges

- **Fonts.** Text uses the first matching page `@font-face` face, otherwise the
  bundled Inter faces (`font-weight` mapped to the nearest 400, 500, 600, 700
  face). Page face matching follows the computed `font-family` stack order,
  declared weight range, exact style (`italic`/`oblique` only match a non-normal
  declared face; synthesized italics fall back to Inter) and `unicode-range`.
  `src` prefers WOFF2, then WOFF, then SFNT, and skips `local()`, EOT and SVG.
  Limits: at most 2 faces per family and 4 candidates per text node, 40 font
  files, 2.5 MB per file and 8 MB in total; fonts are fetched with
  `credentials: "omit"`, so files behind cookies or without CORS are skipped.
  One font is chosen per text node: a line that needs several slices or faces
  from different files (mixed scripts) is not split per character; the first
  candidate covering every non-whitespace character wins, else Inter if it
  covers everything, else the best-covering candidate. Characters missing from
  the chosen font are dropped with a warning rather than rendered as tofu.
- **Font formats.** TrueType `glyf` outlines (static, WOFF 1, WOFF 2), CFF 1
  outlines plain or CID-keyed (cubics converted to quadratic segments; the
  deprecated `seac` accent form in `endchar` is not composed), `.ttc`
  collections (first face only), and variable TrueType fonts with a `wght`
  axis (outlines, advances and GPOS `kern` variation deltas at the requested
  weight). CFF2/`OTTO` variable fonts are rejected. The engine also accepts
  fonts the page did not declare: a scene JSON text node can name a base64
  `font` or reference the top-level `fonts` bank through `fontRefs` — proven in
  Figma with Cambria, Microsoft YaHei, Source Sans 3 (CFF), Noto Sans JP (CFF
  CID), WOFF/WOFF2 and variable Source Sans 3.
- **Wrapping.** Text wraps when the browser wrapped it into more than one line:
  the converter sends content width, line-height multiple and alignment, and the
  engine breaks lines with the matched page font's advances and kerning (or
  Inter's when falling back). A line can still break one word earlier or later
  when the fallback font differs in width from the browser's font (for example
  Arial on the page vs Inter in Figma). Single-line text is shipped unwrapped;
  `white-space: pre` and `nowrap` never send a width and are never re-centered
  as a snug pill.
- **Line breaks and white space.** A `<br>` becomes a real `\n` in normal,
  `nowrap` and `pre-line` text (runs of `<br>` are capped at two, so one blank
  line at most). `white-space: pre`, `pre-wrap` and `break-spaces` keep source
  spaces (indentation, aligned columns) and newlines; trailing spaces before a
  newline are trimmed. Text origins are measured from the folded text nodes
  only, so visually hidden or inline-block sibling boxes cannot pull a text
  layer sideways.
- **Positioning.** Text layers are anchored at the line's content-area top with
  an explicit baseline distance from the browser's `fontBoundingBoxAscent` (no
  extra half-leading or `+1` nudge). With a matched page font, glyph ink lines
  up with Chrome within 1 px; a fallback font can be wider and start a pixel or
  two off horizontally (side bearings). Single-line labels in snug boxes with
  equal side padding (badges, pills) are centered inside the content box so a
  fallback font still sits centered.
- **Boxes and borders.** Boxes carry a solid fill, corner radius and a CSS border
  when every visible side shares one colour and one style from `solid`,
  `dashed`, `dotted` (proven on `RECTANGLE` nodes pasted in Figma; the same code
  path serves frames). Fill alpha (`rgba(..., 0.5)`) becomes paint opacity.
  Widths may differ per side: they become Figma's independent border weights
  (`borderStrokeWeightsIndependent`) with zero-width sides hidden; Figma's
  single `strokeWeight` is the widest side and the dash pattern is scaled by
  that width, so a dashed/dotted border with unequal sides keeps one pattern
  for all sides. `dashed` becomes `dashPattern [3w, 2w]` with a butt cap;
  `dotted` becomes `[0.01, 2w]` with a round cap, because Figma Desktop draws
  a zero-length dash `[0, 2w]` as a rounded dash `3w` long with period `4w`
  (measured at 200%: `[0, 4.8]` gave 7.2px dashes with 2.4px gaps, while
  `[0.01, 4.8]` gave dots of ~3.4 x 2.4px with period 4.83px and 1.4px gaps —
  slightly oval and tighter than Chrome's round 2.4px dots with 2.4px gaps).
  Borders with `double`, `groove`, `ridge`, `inset`, `outset`, or mixed
  colours/styles across sides cannot be one Figma stroke paint (one colour and
  one dash pattern per node), so since v0.4.0 they are drawn as **bar rect
  children** of the element's frame: top/bottom bars span the full width,
  left/right bars fill the space between them (CSS corners). `double` is two
  bars of `w / 3` with a `w / 3` gap; `groove`/`ridge`/`inset`/`outset` and the
  dashed/dotted sides of a mixed border become solid bars; bars are square (no
  border radius). CSS `outline` (`solid`, `dashed`, `dotted`) becomes four bars
  around the border box using `outline-offset` and `outline-width`;
  `outline-style: auto` is skipped. Bars are synthetic children and do not
  count in `stats.elements`. Unit assertions in `tools/dom-convert-test.mjs`
  (`#doubleborder` = 8 bars, `#mixedstyle` = 4, `#mixedcolors` = 3 bars with
  exact geometry, `#outlinebox` = 4 bars at `-5, -5`). Chrome snaps border widths to device pixels on scaled displays (a CSS 2px
  border is reported and drawn as 1.6px at DPR 1.25), and the converter uses
  the snapped computed values. A rectangle with no CSS border no longer
  inherits the template rectangle's grey border and drop shadow, and a box
  without a background now gets an empty `fillPaints` (transparent) instead of
  a white fill. Paint alpha is stored in `paint.opacity` and `authoredColor.c3`
  with `color.a = 1`, matching Figma's own paint encoding (setting both
  multiplied alpha twice).
- **Background layers.** `background-image` is emitted as a stack of paints over
  the solid background (if any), in CSS layer order (the first CSS layer ends up
  on top). Supported layers: `linear-gradient(...)` (directions
  `to right/bottom/...`, corner directions, `<angle>deg`), `radial-gradient(...)`
  (circle/ellipse, explicit `<length>`/`%` sizes, `closest|farthest-side|corner`,
  `at <position>`), `conic-gradient(...)` (`from <angle>`, `at <position>`), the
  three `repeating-*` forms, and `url(...)` bitmaps. Any number of stops,
  per-stop alpha; `px`, `%` and angle units (`deg`/`grad`/`rad`/`turn`) are
  converted to fractions. Radial layers become `GRADIENT_RADIAL` paints whose
  `transform` maps the CSS ending ellipse (radii resolved against the box) onto
  Figma's unit circle around (0.5, 0.5); conic layers become `GRADIENT_ANGULAR`
  paints rotated so the CSS `from` ray (0 = up, clockwise) lands on gradient
  angle 0. Measured in Figma Desktop at 100% zoom: 60/60 samples within tolerance
  of the CSS colours (radial 50%/75%/edge/clamp points, farthest-corner through
  the corner, conic quadrant colours and `at 30% 70%` centre). Repeating
  gradients are expanded in the converter into flat stops over 0..1
  (`authoredStops` included); for `repeating-radial-gradient` the tiling
  continues to the farthest box corner and the radii are scaled by the same
  factor, because CSS keeps repeating past the ending shape while Figma clips
  beyond the last stop. Colour hints (`red, 25%, blue`) are expanded in the
  converter into ordinary stops, so Figma receives the same 9-stop approximation
  Chrome's Blink renderer uses (weights `P^(ln 0.5 / ln H)` between the
  neighbouring colour stops); hints at or outside the segment collapse to a hard
  switch, stops outside 0..1 are cropped with a boundary stop interpolated at 0
  or 1, and a hint on the first/last stop or a colourless part with more than one
  token skips the layer. Measured in Figma Desktop: 58/58 samples on linear
  (H=0.25, H=0.75), multi-hint, radial, conic and out-of-range probes within
  3/255 of the model, and all stored stop lists match the scene JSON exactly. A
  repeating-gradient probe that also carries a hint stores all 73 stops
  correctly, but Figma's own painting of that pattern glitches around x=50%
  (25/29 samples within tolerance; see `STATUS-PASTE.md`).
  Colour interpolation methods (`in oklab`, `in oklch longer hue`, `in hsl
  increasing hue`, ...) are resampled in the converter into plain sRGB stops
  using the CSS Color 4 matrices/transfer functions, premultiplied-alpha
  interpolation (hue angles are not premultiplied), the four hue methods for
  polar spaces, and per-channel clipping into sRGB (what Chrome's gradient
  painting does for out-of-gamut colours). Sampling is adaptive (recursive
  bisection until linear sRGB between neighbouring stops stays within 1/255).
  A hint inside a non-sRGB gradient uses the same Blink 9-stop expansion with
  colours mixed in that space. Measured against Chrome pixels: 29 compared
  gradients x 49 samples worst 3/255, and radial/conic/repeating 2D renders worst
  2/255 except steep OKLCH hue sweeps at 7-18/255 (stops are 8-bit hex).
  Measured in Figma Desktop (8 probes: OKLab linear, OKLCH longer, HSL longer,
  Lab, Display-P3, OKLab radial, OKLab hint, OKLab alpha over the black canvas):
  172/174 samples within 8/255, worst 7.2/255 on the OKLCH longer sweep, and
  all stored stop lists match the scene JSON exactly. Limits: gradient stop
  colours in the page must be `rgb()/rgba()/hex` — computed style keeps
  literal `oklch(...)`, `color(...)`, `lab(...)` tokens and such layers are
  skipped; grey-to-colour gradients in `oklch`/`lch` are skipped because
  Chrome's float-noise hue for exact greys is not reproducible (greys in
  `hsl`/`hwb` work via hue carry); a hint combined with a non-default hue
  method is skipped because Chrome re-applies the hue method to the generated
  stops and paints rainbow artefacts. Other layer types (`image-set()`,
  `element()`) are skipped rather than approximated.
- **Background sprites and repeat strips (v0.7.0).** `background-position`,
  `background-size` and `background-repeat` are resolved per `url()` layer.
  Layers Figma can express as an element fill stay fills (`cover` / `contain`
  without repeat → `FILL` / `FIT`, natural-size tiling from the origin →
  `TILE`, a full-box stretch → `STRETCH`). A positioned sprite or a tile
  larger than the box becomes a child rect cut from the source bitmap at the
  CSS offset; a `repeat-x` / `repeat-y` layer whose tile is not the natural
  image size becomes a child rect along the repeated axis painted as `TILE`
  (the phase of the first tile when the tile is larger than the box). Crops
  are cut on a canvas once per unique (url, crop), hashed and added to the
  scene `images` bank. Limits: crop coordinates are rounded to whole source
  pixels; repeating layers with a non-natural tile size always use plain
  `TILE` (no phase); 4-value `background-position` edge offsets
  (`right 10px bottom 20px`) fall back to the 0 % position; a crop that was
  not prepared (direct `sceneFromElement` call) falls back to the box-filling
  approximation. Unit fixtures `#sprite` and `#strip`.
- **Form controls (v0.7.0).** `<input type="image">` paints its `src` bitmap
  like an `<img>`. `text`, `search`, `email`, `url`, `tel`, `password` and
  `number` inputs paint their value, or the placeholder when empty, as a
  single-line `TEXT` child at the padding box, vertically centred in the
  content box, in the computed font and colour (`::placeholder` colour and
  opacity when available). `password` values are painted as one U+2022 bullet
  per character and never enter the payload. `INPUT`, `TEXTAREA` and `SELECT`
  are treated as replaced boxes (not folded into parent text). Not painted:
  `<select>`, `<textarea>` values, and `checkbox` / `radio` / `range` /
  `color` / `file` / `button` appearances; the input text is a single-line
  approximation (no caret, selection or `text-overflow: ellipsis`). Unit
  fixtures `#searchinp`, `#pwinp`, `#goimg`.
- **Text tracking and decoration (v0.7.0).** Non-zero CSS `letter-spacing` is
  added to every glyph advance in `layout()` (so widths and wrapping include
  it) and written as Figma `letterSpacing` in pixels on every text node (0 for
  plain text — the template's -1.8 no longer leaks through).
  `text-decoration-line` `underline` / `line-through` become `textDecoration`
  1 / 2; both on one node falls back to underline, and decoration colour,
  style and thickness are not carried. `word-spacing` is not forwarded.
- **Kerning.** Reads the `GPOS` `kern` feature's pair positioning (lookup type 2,
  formats 1 and 2, directly or through type 9 extension lookups): within a
  lookup the first matching subtable wins, separate lookups add up, and only
  the XAdvance field is read. A font without a `GPOS` `kern` feature falls back
  to the legacy `kern` table. Limits: contextual/class-substitution kerning
  that depends on `GSUB` or mark attachment is not applied, and adjacent
  glyphs of different scripts (e.g. Latin `A` + Greek `τ`) are kerned if the
  font has the pair while Chrome splits them into separate script runs and
  does not kern across (1 of 30 measured pairs).
- **Shadows.** `box-shadow` is emitted as Figma `DROP_SHADOW` / `INNER_SHADOW`
  effects: CSS `blur` maps to Figma `radius`, CSS `spread` to Figma `spread`,
  colour alpha to the effect colour. `border-radius` shadows use the node
  radius. Measured in Figma Desktop against Chrome (same fixture, pixel samples):
  gradients within 6/255, rounded-rect drop shadows within 6/255, multi-layer
  shadows within 11/255 below the box (16/255 in a 1-2px band at the right
  edge); the inset interior matches within 5/255. Three rough edges: a negative
  `spread` on a `FRAME` renders as if spread were `0` in Figma Desktop (shadow
  edge sits ~4-5px lower than Chrome; up to ~19/255 darker just below the
  frame), and the falloff of an `INNER_SHADOW` is slightly tighter in Figma at
  the left/right edges (up to ~24/255, ~2px band). Element edges themselves
  differ by sub-pixel anti-aliasing because the Figma screenshot was captured at
  71.6% canvas zoom.
- **Images.** Embedded in the clipboard payload, not linked: the converter
  fetches the bytes of every visible `<img>` (`currentSrc`) and every CSS
  `background-image: url(...)` layer, hashes them with SHA-1 and puts the base64
  bytes in the scene's top-level `images` map. The engine appends each used image
  once to `Message.blobs` and emits a Figma `IMAGE` paint whose `image.hash` is
  that SHA-1, `image.name` the hex digest and `image.dataBlob` the blob index;
  Figma Desktop ingests the blob on paste (after Ctrl+A+C the node keeps the
  hash/name, drops `dataBlob`, and renders the bitmap). `object-fit` /
  `background-size` map to STRETCH (`fill`, `100% 100%`), FIT (`contain`), FILL
  (`cover`) and TILE (`repeat`); other explicit sizes fall back to FILL. Limits:
  same-origin, `data:` and CORS-enabled URLs only - a cross-origin image that
  refuses CORS is skipped and counted in `stats.imagesSkipped` (reported in the
  toast); external SVG is rasterised to PNG and small SVG images are upscaled
  by `min(4, max(1, 128 / longestSide))` (a 16 px icon becomes 64 px); at most
  120 images, 4 MB per image and 16 MB total. CSS filters, `mask-image`,
  `border-image` and `image-set()` are not applied.
- **Inline SVG.** Every visible outermost inline `<svg>` (not a `.svg` file,
  the DOM elements GitHub uses for Octicons, logos and badges) is cloned,
  painted with its computed presentation properties as attributes (fill and
  fill-opacity/rule, stroke and stroke-opacity/width/linecap/linejoin/
  dasharray/dashoffset/miterlimit, opacity, visibility, clip-rule, stop-color,
  stop-opacity, color, paint-order, vector-effect, shape-rendering, text-anchor,
  dominant-baseline, font properties, letter-spacing), and drawn to a canvas
  through a blob URL at 4x its CSS box (longest side capped at 1024 px). This
  raster path is the fallback since v0.5.0: the converter first tries the
  vector path described under *Vector nodes* below. Fill,
  stroke, opacity, stop and vector-effect are baked on `<defs>`/`<symbol>`
  contents and copied `<use>` targets; inherited paint is left to flow from the
  `<use>` that instantiates them. `<use href="#id">` / `xlink:href` targets are
  copied into a generated `<defs>` (with their ancestors' defs) when they are
  not inside the svg, and `url(#id)` references in attributes or CSS are
  resolved the same way for gradients, clip paths, masks, patterns, markers and
  filters. The PNG is hashed with SHA-1 into the image bank; identical markup
  at the same CSS size is rasterised once and only used hashes are shipped.
  Limits: 150 inline SVGs per page, 4 MB per raster, 16 MB total; external
  sprite URLs and `image-set()` are not fetched. The DOM children of `<svg>`
  are never walked as boxes. Unit pixels in `tools/dom-convert-test.mjs`:
  `currentColor` fill `51,102,153,255`, a `<use>` symbol from a hidden sprite
  `204,0,0,255`, and an internal `url(#g1)` linear gradient at 96x96 / 64x64.
- **Vector nodes.** Since v0.5.0 a simple inline `<svg>` does not go to the
  canvas: `svgVectorLayers()` turns its painted shapes into `vector` children
  of the `<svg>` box's `FRAME` (`VECTOR` nodes with a `vectorNetworkBlob`).
  Shapes: `path` (`M L H V C S Q T A Z`, absolute/relative, arcs → cubics),
  `rect` (rounded corners via the kappa constant), `circle`, `ellipse`,
  `line`, `polygon`, `polyline`, nested `<g>` with translate/scale only.
  Coordinates are CSS px inside the icon box. Each closed subpath becomes a
  loop of **segment indices**; all loops of a shape form one region
  (`fill-rule="evenodd"` → region word 0, otherwise word 1 = non-zero); open
  subpaths keep segments only (stroke). The wire format (region word
  `styleID << 1 | windingBit`, loops = segment indices, trailing zero word)
  was confirmed against a Figma Desktop SVG-text paste and a full paste +
  copy-back (see [Vector nodes](#vector-nodes-v050) and
  [VECTOR-NODES.md](VECTOR-NODES.md)). The encoder validates every network
  before emitting it: segment vertices in range, loop indices in range, and
  each loop a closed chain of segments (joints compared by vertex position, so
  a duplicated closing vertex is accepted). Fallback to the 4x raster (returns
  `null`): `url(` paints (gradients/patterns), `<use>`, `<text>`, `<image>`,
  opacity < 1 on the root/group/shape, rotate/skew or non-uniform transforms,
  non-`<g>` containers, `clip-path`, `mask`, `filter`, more than 24 shapes, a
  filled open subpath (SVG fills it closed but strokes it open), unparseable
  path data. Unit cases in `tools/dom-convert-test.mjs`: `#svgwrap` (one
  vector + two raster icons), `#svgshapes` (9 vectors), `#svgfallback`
  (5 raster cases). Measured in Figma Desktop: fixture payload 25 layers
  (12 `FRAME`, 1 `TEXT`, 10 `VECTOR`, 2 `ROUNDED_RECTANGLE`), copy-back 25/25
  identical, 10/10 blobs byte-identical.
- **Pseudo-elements.** `::before` and `::after` are read from
  `getComputedStyle(el, pseudo)`. Inline-display pseudos whose `content` yields
  text are folded into the host's text run in reading order (`>> Hello`,
  including inside folded inline children); positioned/block pseudos become
  child nodes of the host with background, radius, border (stroke or bars),
  shadow, opacity, text and `content: url(...)` image layers.
  `absolute`/`fixed` pseudos are placed against the padding box of the nearest
  positioned ancestor including the host itself, `static`/`relative`/`sticky`
  at the host's content box with the pseudo's offsets/margins; auto-sized
  generated boxes are measured on a canvas with the pseudo's font, and the
  frame size adds padding/border when box-sizing is content-box (Chrome
  resolves an absolute pseudo's computed width/height as the used content-box
  size). `content` strings are decoded with CSS escapes (`\A` -> newline);
  `attr(name)` is substituted from the host attribute; a single `url(...)`
  becomes an image layer. Pseudos with `content: none/normal`, `display:
  none`, hidden visibility, `content-visibility: hidden` or zero opacity paint
  nothing and are skipped; `content: counter(...)` is not evaluated.
- **Clipboard HTML.** Since v0.7.1 the payload is written from an offscreen
  document with `document.execCommand("copy")`, so Chrome wraps the fragment in
  its CF_HTML header verbatim: the `<!--(figma)` markers arrive raw, the same
  shape Figma's own copy writes. The earlier `navigator.clipboard.write` path
  let Chrome re-serialise the fragment, so markers arrived HTML-escaped
  (`&lt;!--(figma)`). Figma and the Rust decoder read both; anything reading the
  clipboard as a raw string must accept both forms. Chrome before 109 has no
  `chrome.offscreen`, so the content script falls back to
  `navigator.clipboard.write`, which needs the page focused (capture from the
  popup then asks to click the page once).
- **Rendered DOM only.** The extension runs its DOM conversion in the page, so it
  can only capture what the page actually renders. Virtualized lists capture only
  what is on screen. Hidden subtrees (`display:none`, `visibility:hidden`,
  `opacity:0`, `content-visibility:hidden`) and visually hidden `sr-only`
  labels (a 1-2 px box with overflow hidden/clip, `clip: rect(...)` or a
  `clip-path`) contribute no layers and no text; a 2 x 2 px or smaller box that
  is not clipped is still captured (elements are capped at 2000 per scene).
- **Scene caps.** Scenes are capped at 2000 elements and 48 levels deep, so a
  huge page is truncated rather than dropped; the 2000th element sets
  `stats.truncated` and the popup shows the amber `Capture truncated.` warning.
  The live GitHub capture sits at 767 converted elements and depth 35, under
  both caps. Unit cases: 2150 tiles truncate at exactly 2000 elements, a
  40-level deep box converts without truncation.
- **System fonts.** An extension content script cannot read a font installed
  on the visitor's machine; only fonts the page itself declares with
  `@font-face` can be sent. When a page's computed family resolves to a local
  system font (for example the live GitHub page's `Mona Sans VF`, with 0
  usable `@font-face` rules on the page), every text node falls back to bundled
  Inter, so the layers are Inter and widths can differ from the browser.
- **Figma schema.** The engine targets Figma's schema v110. If Figma changes it,
  the payload needs re-deriving from a fresh capture; `cargo test` will not catch
  that on its own.
