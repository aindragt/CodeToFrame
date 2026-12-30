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
| Real site: live `github.com/aindragt/CodeToFrame` captured by the unpacked extension, pasted into a new Figma Desktop file | proven, measured (200 layers pasted, 200/200 identical in the clipboard copy-back: 136 `FRAME`, 56 `TEXT`, 8 `ROUNDED_RECTANGLE`; fills, fonts, text strings and sizes unchanged; see [Real site](#real-site-githubcomaindragtcodetoframe)) |
| Extension popup UI: idle, capturing, success, truncated and error states, light and dark, 360 px and 320 px | fixed in v0.3.3; driven in Chrome 159 with the unpacked extension (real fixture captures `19 elemen / 11 teks / 2 kotak`; a page with 470 extra tiles shows `402 / 4 / 395` plus the amber `Hasil terpotong.` block; the popup's own tab triggers the unsupported-page error; every visible text node measured >= 4.5 : 1 in both themes, min 5.10 : 1 light / 4.81 : 1 dark hover; no horizontal overflow at 320 px; `npm run test:e2e` still passes through the real popup button). See [Popup UI](#popup-ui) |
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
  page, the Figma Desktop paste (frame `body.logged-out` selected: 1371.2 x
  7221.19, fill `#0D1117`), and the copy-back rendered as layers.
- **Limits seen on this page (not regressions):** all 56 text layers fell back
  to bundled Inter (the page's own `Mona Sans VF` files are not fetched by the
  capture); the file list and README body sit beyond the 24-level depth cap and
  are not captured; the captured viewport had 0 `IMAGE` paints. All captured
  text uses 11 / 12 / 14 / 16 px (Regular, Medium, SemiBold); larger page
  headings were not among the captured nodes. The header's
  "Sign up" pill is a 75 x 32 white frame (radius 6) with a black `Sign up`
  text layer inside it, matching the page.

## Popup UI

`extension/popup.html`, `extension/popup.css` and `extension/popup.js` were
driven in Chrome 159 (Windows) with the unpacked extension loaded from
`extension/`, the popup page opened as a tab and the active-tab grant supplied
by the real `Ctrl+Shift+E` shortcut (the same path as
`tools/extension-manifest-e2e.mjs`). Screenshots are `docs/assets/popup.png`
(light success), `docs/assets/popup-dark.png` (dark success) and
`docs/assets/popup-states.png` (idle / success / error in both themes), all
360 px wide at 2x.

- **States, from real captures.** A local fixture page captured through the
  popup button returned `19 elemen / 11 teks / 2 kotak` and rendered the green
  success panel with the three-column count strip and "Sekarang buka Figma dan
  tekan Ctrl+V."; a page with 470 extra tiles hit the cap (`402 elemen / 4 teks /
  395 kotak`) and added the amber `Hasil terpotong.` block. Clicking the button
  while the popup's own tab was active produced the unsupported-page error
  (`Halaman ini tidak didukung`, `#status` carries `.bad`, body explains
  `chrome://` and Web Store). The capturing state was held open with a pending
  `chrome.runtime.sendMessage`: button disabled, label `Mengambil halaman…`,
  spinner and `Sedang mengambil halaman…`.
- **Contrast.** Every visible text node in every state (23-34 nodes per
  screenshot, 16 state/theme/width combinations) was compared with its nearest
  opaque background: 0 nodes below 4.5 : 1. Lowest in light: 5.10 : 1 (step
  number `#5b6577` on `#eceff3`); lowest in dark: 4.81 : 1 (hovered primary
  button, `#ffffff` on `#23815d`). Token pairs are in `docs/brand/README.md`
  (Popup UI tokens).
- **Widths.** 360 px is the fixed popup width; below that the body switches to
  `width: 100vw`. At 320 px one step line wraps, and `scrollWidth` equals
  `innerWidth` in every state and theme.
- **E2E contract.** `#capture` with the label `Capture this page` and the
  `capture-request` message are unchanged. The idle message is a separate
  `#idle` panel, so `#status` stays empty until a click; the busy text contains
  `mengambil` and the success text contains `Ctrl+V` without `.bad`, which is
  what `tools/extension-manifest-e2e.mjs` waits for.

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
  Arial on the page vs Inter in Figma). Single-line text is shipped unwrapped.
  Explicit `<br>` line breaks are flattened to spaces.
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
  colours/styles across sides are skipped entirely rather than approximated.
  Chrome snaps border widths to device pixels on scaled displays (a CSS 2px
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
  same-origin, `data:` and CORS-enabled URLs only — a cross-origin image that
  refuses CORS is skipped and counted in `stats.imagesSkipped` (reported in the
  toast); SVG is rasterised to PNG at its intrinsic size; at most 60 images,
  2.5 MB per image and 8 MB total. CSS filters, `mask-image`, `border-image` and
  `image-set()` are not applied.
- **Clipboard HTML.** Chrome rewrites the clipboard HTML it is given, so the
  payload always arrives with escaped markers. Figma handles it; anything reading
  the clipboard as a raw string would not.
- **Rendered DOM only.** The extension runs its DOM conversion in the page, so it
  can only capture what the page actually renders. Virtualized lists capture only
  what is on screen. Hidden subtrees (`display:none`, `visibility:hidden`,
  `opacity:0`, `content-visibility:hidden`) and visually hidden `sr-only`
  labels (a 1-2 px box with overflow hidden/clip, `clip: rect(...)` or a
  `clip-path`) contribute no layers and no text; a 2 x 2 px or smaller box that
  is not clipped is still captured (elements are capped at 400 per scene).
- **Scene caps.** Scenes are capped at 400 elements and 24 levels deep, so a huge
  page is truncated rather than dropped.
- **Figma schema.** The engine targets Figma's schema v110. If Figma changes it,
  the payload needs re-deriving from a fresh capture; `cargo test` will not catch
  that on its own.
