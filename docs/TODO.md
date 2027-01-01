# TODO - CodeToFrame

Open follow-ups that are not release blockers. Tick an item off (and say in
which release) when it ships.

## Done

- **Popup capture without page focus - shipped in v0.7.1.** Capturing from
  the action popup failed with `Capture failed` / `Clipboard was blocked: click
  the page once, then run the capture again` unless the user quickly clicked the
  page after pressing the button: the popup window takes focus away from the
  page, and `navigator.clipboard.write` in the content script needs the calling
  document to be focused. Reproduced in Chrome 159 with the real action popup
  (`chrome.action.openPopup()`: popup `hasFocus: true`, page `hasFocus: false`,
  clipboard empty). Probes in the same Chrome: service-worker
  `navigator.clipboard.write` rejects `text/html` (`Type text/html not
  supported on write`); offscreen `navigator.clipboard.write` rejects (`Document
  is not focused`); offscreen `document.execCommand("copy")` with a `copy`
  event handler writing `clipboardData.setData("text/html" | "text/plain", ...)`
  works with no focus or gesture. Fix: `extension/content.js` `copyHtml()`
  sends `{ type: "copy-html", html, plainText }` to `extension/background.js`,
  which creates/uses one offscreen document (`extension/offscreen.html` +
  `extension/offscreen.js`, `reasons: ["CLIPBOARD"]`, new `offscreen`
  permission, creation guarded by a shared promise) and forwards the payload;
  the content script's local `navigator.clipboard.write` stays as a fallback
  when the background path fails and the page is focused. The clipboard CF_HTML
  (64,426 chars on the e2e fixture) has Figma's own raw-marker shape
  (`StartHTML` 105, `StartFragment` 141, UTF-8 BOM) instead of the escaped one
  Chrome produced through `navigator.clipboard.write`.
  `tools/extension-manifest-e2e.mjs` Test 2 now opens the real action popup and
  asserts the popup holds focus while the page does not; `npm run test:e2e`
  passes (popup status `ok`, `Ctrl+V`, no `.bad`, 50 `nodeChanges`, clipboard
  decoded). Version bumped to 0.7.1 in `extension/manifest.json`,
  `extension/popup.html`, `package.json` / `package-lock.json`, `Cargo.toml` /
  `Cargo.lock`; released as v0.7.1. Details in
  [VERIFICATION.md](VERIFICATION.md#popup-capture-without-page-focus-v071).
- **Live-site fidelity fixes - shipped in v0.7.0.** Found on a live capture of
  `https://www.indofood.com/` (Chrome 159, viewport 1524 x 756, pasted into
  `figma.com` as a 1524 x 756 `body` frame; details in
  [VERIFICATION.md](VERIFICATION.md#live-capture-on-indofoodcom-v070)).
  `extension/dom-to-scene.js` now parses `background-position` /
  `background-size` / `background-repeat` per `url()` layer (`parsePositionAxis`,
  `parsePositionLayer`, `parseRepeatAxes`, `resolveTileSize`) and `planUrlLayer`
  turns positioned sprites and single-axis repeat strips (icon sheets, nav
  strips, slider dots, division bands) into child rects cut from the source
  bitmap (`prepareBackgroundCrops` cuts once per unique crop on a canvas, hashes
  the PNG into the image bank; `resolveBackground` / `backgroundChildren` place
  it); box-filling layers stay the element's own image fill. Form controls:
  `<input type="image">` paints its `src` bitmap, text-like inputs paint their
  value or placeholder as a child `TEXT` node (`inputTextNode`, `::placeholder`
  colour/opacity), passwords paint one U+2022 bullet per character and never
  ship the value, and `isInlineTextLike` returns false for `INPUT` /
  `TEXTAREA` / `SELECT`. Text: `textExtraFields` forwards `letter-spacing`
  and `text-decoration-line` underline / line-through;
  `crates/core/src/scene/text.rs` adds `TextSpec.letter_spacing` to every glyph
  advance and `emit_text` always writes `letterSpacing` (the template's -1.8 no
  longer leaks into plain text) plus `textDecoration` 1 / 2 when set;
  `crates/core/src/wasm.rs` parses `letterSpacing`, `underline`, `strike`
  (test `json_text_letter_spacing_and_decoration_reach_the_node`; 43
  wasm-feature tests pass). `tools/dom-convert-test.mjs` adds a PNG encoder and
  fixtures `#sprite`, `#strip`, `#searchinp`, `#pwinp`, `#goimg`, `#lsdeco`
  (10 images, 1 skipped, 4 hashes in the bank). Verified live: correct
  home/ENG/IND icons, logo, search placeholder + button, single blue nav strip,
  slider photo + 5 dots, division strip; headless preview crops of the dots and
  division strip byte-identical to Chrome's screenshot.
- **English popup and toast redesign - shipped in v0.7.0.**
  `extension/popup.html`, `extension/popup.css` and `extension/popup.js` were
  redesigned and translated to English: paper / pine-ink ground under a deep
  ink masthead (app icon, name, tagline, manifest version), a brand-green
  capture button framed by four selection-corner brackets with an amber pixel
  pip and a scan bar while capturing, idle / capturing / copied / truncated /
  error panels with a three-column count strip, three numbered steps with
  `<kbd>` keycaps, and a footer with "Works in Figma Desktop and figma.com",
  the "Made by Indra Pramudya" credit (`https://github.com/aindrag`) and a
  GitHub link. The capture toast in `extension/content.js` became a Shadow DOM
  card (`codetoframe-toast`, `z-index` 2147483647, theme-aware, check / `!`
  tile, `CodeToFrame` mono label, counts, `Ctrl` `+` `V` keycaps, draining
  progress bar, 0.24 s rise-in, 2.6 s / 3.6 s / 4.6 s auto-dismiss,
  `prefers-reduced-motion`); `extension/background.js` error strings are
  English. Every text node measures >= 4.5 : 1 in both themes (lowest 5.26 : 1
  light / 6.95 : 1 dark). The `@media (max-width: 359px) { body { width: 100vw } }`
  rule was removed: it made Chrome size the real action popup to its content
  (246 px), where the masthead title overlapped the version pill. The body is a
  fixed 360 px; the real popup opened with `chrome.action.openPopup()` measures
  360 px wide with a 121 px gap between title and pill, and every state fits
  the 600 px action-popup height cap (422-575 px). `#capture` with
  `Capture this page` and the `capture-request` message are unchanged; the e2e
  test now waits on `#status[data-state]` and reads the toast through its
  shadow root. `tools/popup-screenshots.mjs` (`npm run screenshots:popup`)
  rebuilds `docs/assets/popup.png`, `popup-dark.png`, `popup-states.png`,
  `toast.png` and `toast-dark.png`. Tokens in `docs/brand/README.md` (UI
  tokens), measurements in
  [VERIFICATION.md](VERIFICATION.md#popup-ui). Version bumped to 0.7.0 in
  `extension/manifest.json`, `package.json` / `package-lock.json`, `Cargo.toml`
  / `Cargo.lock`; released as v0.7.0.
- **Viewport frame with prototype scrolling, fixed children and sticky -
  shipped in v0.6.0, proven in Figma Desktop.** A whole-page capture is now
  framed at the browser viewport (`documentElement.clientWidth x clientHeight`)
  instead of the full page height. `extension/dom-to-scene.js` (`viewportMode`,
  `translateTree`, `setScrollBehavior`, `isViewportFixed`,
  `stickyRelativeToPage`) keeps children in page coordinates with origin 0,0,
  marks the root `clip: true` + `scroll: vertical | horizontal | both` when the
  page overflows, hoists viewport-fixed elements to the last root children
  translated by `-scrollX / -scrollY` with `scrollBehavior: "fixed"`, and flags
  page-sticky elements `"sticky"`; `viewport: false` opts out.
  `crates/core/src/scene/mod.rs` adds `ScrollDirection` / `ScrollBehavior`,
  `Frame { scroll, clip, scroll_behavior }`, `scroll_behavior` on `Rect` /
  `VectorSpec` / `TextSpec`, and `position_key(index, count)` so every sibling
  gets its own base-94 `parentIndex.position` (with all siblings on `"!"`
  Figma re-indexed them and moved the first child to the top, which reverted
  fixed children to `SCROLLS`). Dashboard fixture 1247 x 704 (scroll height
  1217): 104 elements, 70 text nodes, 172 `nodeChanges`; paste + copy-back 173
  `nodeChanges` with root `scrollDirection: VERTICAL`,
  `frameMaskDisabled: false`, sidebar / topbar / fab
  `FIXED_WHEN_CHILD_OF_SCROLLING_FRAME`, subhead `STICKY_SCROLLS`, no
  `fixedChildrenDivider`; Present scrolled to items 7-14 and the closing card
  while the fixed layers stayed. Live GitHub: 1236 `nodeChanges` = 1234 layers
  (FRAME 755, ROUNDED_RECTANGLE 31, VECTOR 54, TEXT 394), 15 image fills,
  root frame 1249 x 805 `scrollDirection: VERTICAL`, sticky box preserved in
  copy-back. Tests: 42 wasm-feature unit tests (incl.
  `json_scroll_frame_sets_scroll_direction_clip_and_scroll_behavior`,
  `json_scroll_values_horizontal_both_and_text_sticky`,
  `json_sibling_positions_are_distinct_and_ascending`), the workspace tests,
  `tools/dom-convert-test.mjs` (viewport / opt-out / short / wide / both
  fixtures), e2e. Screenshots `docs/assets/dashboard-viewport-figma.png`,
  `docs/assets/dashboard-viewport-proto.png`,
  `docs/assets/github-viewport-figma.png`. Details in
  [VERIFICATION.md](VERIFICATION.md#viewport-frame-scrolling-fixed-and-sticky-v060).
- **Live GitHub capture with vector nodes - shipped in v0.5.1, proven in
  Figma Desktop.** Re-capturing `github.com/aindragt/CodeToFrame` with the
  v0.5.0 converter failed: `VectorNetwork::validate` rejected `octicon-link`
  and `octicon-book` loops whose last vertex rounds differently from the
  first across a 0.005 boundary (`3.275` -> `3.27` vs `3.28`, `8.755` -> `8.75`
  vs `8.76`). v0.5.1 snaps the closing vertex onto the subpath start in
  `finishRun` and mirrors `validate()` in JS (`vectorLayerValid`, fallback to
  raster). Live re-capture: 1259 `nodeChanges` = 1257 layers (768 `FRAME`,
  395 `TEXT`, 41 `ROUNDED_RECTANGLE`, 53 `VECTOR`), 14 image fills (11
  `<img>` + 3 raster SVG fallbacks) - 1257/1257 identical in the clipboard
  copy-back, all 53 `VECTOR` blobs byte-identical; screenshot
  `docs/assets/github-vector-figma.png`. Details in
  [VERIFICATION.md](VERIFICATION.md#vector-nodes-on-the-live-github-page-v051).
- **True vector nodes for inline SVG icons - shipped in v0.5.0, proven in
  Figma Desktop.** A simple inline `<svg>` becomes editable `VECTOR` nodes:
  `extension/dom-to-scene.js` converts `path`/`rect`/`circle`/`ellipse`/
  `line`/`polygon`/`polyline`/translated-or-scaled `<g>` shapes with solid
  fill/stroke to a `vectorNetworkBlob` (`svgVectorLayers`, `opsToNetwork`),
  emitted as `vector` children of the `<svg>` box's `FRAME`; gradients,
  `<use>`, `<text>`, `<image>`, opacity, rotation/skew, clip-path/mask/filter,
  filled open subpaths and other complex SVGs keep the 4x PNG fill.
  `crates/core/src/scene/vector.rs` encodes/decodes the blob and validates
  every network before it is emitted, `scene/mod.rs` `emit_vector` clones
  `Templates::node("VECTOR")`, and `wasm.rs` accepts a `vector` scene element.
  The wire format was corrected against a Figma Desktop SVG-text paste: region
  loops list **segment indices** (not vertex indices) and the region word is
  `styleID << 1 | windingBit` with `1` = non-zero, `0` = even-odd. Proof
  (2026-12-30, new scratch `Untitled` file): fixture with 11 inline SVGs ->
  25 layers (12 `FRAME`, 1 `TEXT`, 10 `VECTOR`, 2 `ROUNDED_RECTANGLE`
  fallbacks), paste + copy-back 25/25 identical, all 10 network blobs
  byte-identical (incl. the two-loop even-odd hole). Tests: 39 wasm-feature
  unit tests, the workspace tests, `tools/dom-convert-test.mjs`, e2e. Details
  in [VECTOR-NODES.md](VECTOR-NODES.md).
- **Capture completeness - shipped in v0.4.0.** On the live GitHub page the
  capture went from 202 to 1015 `nodeChanges` (1013 layers: 620 `FRAME`,
  316 `TEXT`, 77 `ROUNDED_RECTANGLE`, 63 image fills, 11,679 text characters;
  paste + copy-back 1013/1013 identical). `extension/dom-to-scene.js` now
  rasterises inline `<svg>` icons at 4x (computed styles, `currentColor`,
  `<use>` symbols, `url(#id)` gradients), upscales small external SVG images,
  draws mixed-colour / `double` / `groove`..`outset` borders and CSS `outline`
  as bar rect children, converts `::before`/`::after` pseudo-elements (inline
  text folded into the host run, positioned/block boxes as child nodes,
  `attr()`, `content: url()`), keeps `<br>` as a line break and `pre` /
  `pre-wrap` / `pre-line` white space, measures text origins from the folded
  text nodes, and raises the caps to 2000 elements / 48 levels and the image
  budget to 120 images / 4 MB each / 16 MB (150 inline SVGs). Unit cases in
  `tools/dom-convert-test.mjs`; popup copy updated to `2000 elemen atau 48
  level` and screenshots rebuilt.
- **Page fonts on GitHub - resolved in v0.4.0 (not a bug).** The live page
  declares 0 usable `@font-face` rules (only "Noto Sans Backtick Fix" with
  `local()` sources; all 24 stylesheets readable) and no font resource is
  loaded; its computed `Mona Sans VF` is a locally installed font. A content
  script cannot read system fonts, so the Inter fallback is expected and is
  documented as a known limitation.
- **Depth cap and file lists - resolved in v0.4.0.** `MAX_DEPTH` 24 -> 48 and
  `MAX_NODES` 400 -> 2000; the GitHub README, file list, sidebar cards and
  footer now fit (767 converted elements, depth 35, not truncated).

- **Extension popup UI redesign - shipped in v0.3.3.** `extension/popup.html`,
  the new `extension/popup.css` and `extension/popup.js` now have a header with
  the app icon, name and manifest version; explicit idle, capturing (disabled
  button + spinner), success (element / text / box counts, `terpotong` warning,
  next step) and error (unsupported page, no active tab, no reply, capture
  failed) states; three numbered steps with `<kbd>` keycaps; and a "Berfungsi
  di Figma Desktop dan figma.com" note with a GitHub link. Brand palette only,
  flat fills, 8 px radius, no gradients or emoji; every text node measures
  >= 4.5 : 1 in light and dark (lowest 5.10 : 1 / 4.81 : 1). `#capture` with
  the label `Capture this page` is unchanged, so the e2e test runs unedited.
  Screenshots at 360 px (and a 320 px overflow check): `docs/assets/popup.png`
  (light success), `docs/assets/popup-dark.png` (dark success) and
  `docs/assets/popup-states.png` (idle / success / error in both themes); the
  old `docs/assets/popup-before-0.3.2.png` was removed.
- **Icon reload note - v0.3.3.** README installation now says to press
  **Reload** on the CodeToFrame card in `chrome://extensions` after updating,
  because Chrome keeps the old toolbar icon and scripts until the extension is
  reloaded (or the browser is restarted).

## Open follow-ups

- **Form controls beyond text inputs (v0.7.0).** `<select>`, `<textarea>`
  values and `checkbox` / `radio` / `range` / `color` / `file` / `button`
  appearances are not painted (they stay plain boxes with their background and
  border). Input text is a single-line approximation: no caret, selection,
  `text-overflow: ellipsis` or placeholder `text-transform`.
- **Text decoration and spacing limits (v0.7.0).** `underline` and
  `line-through` on the same node falls back to underline only; decoration
  colour, style (wavy, double) and thickness are not carried; `word-spacing`
  is not forwarded.
- **Background sprite crop limits (v0.7.0).** Crop coordinates are rounded to
  whole source pixels; a repeating layer whose tile size differs from the
  natural image size still becomes a plain `TILE` fill without phase; a
  4-value `background-position` with edge offsets (`right 10px bottom 20px`) is
  not resolved; a crop that was not prepared (direct `sceneFromElement` call)
  falls back to the box-filling approximation.
- **Below-the-fold audit on indofood.com (v0.7.0).** The live check covered the
  1524 x 756 viewport (header, menu, nav strip, slider, division strip); Press
  Releases, the main content and the footer were not compared against Chrome.
- **Figma Web spot-check with a VECTOR payload.** The live GitHub vector
  capture was pasted and copied back in Figma Desktop only; the browser paste
  path was last spot-checked in v0.3.1 (without vector nodes). A check needs
  the manual sign-in described below.
- **Vector coverage beyond simple SVGs.** `<use>` symbols, gradient/pattern
  paints, rotate/skew or non-uniform transforms, opacity < 1, masks/clip
  paths/filters, filled open subpaths and more than 24 shapes per SVG still
  fall back to the 4x PNG fill.
- **Pseudo-element counters and `content: url()` SVG sprites.** `counter()` /
  `counters()` are not evaluated, and external `<use href="file.svg#id">`
  sprites are not fetched. `outline-style: auto` focus rings are skipped.
- **Border bar corner radius.** `double` / mixed-colour / outline bars are
  square; rounded corners on bar borders would need either an engine
  arc/border primitive or per-corner bars.
- **Figma Web re-check of the v0.4.0 payload (attempted 2026-12-30, still
  open).** The v0.4.0 live capture was pasted and copied back in Figma Desktop
  only; the browser paste path was last spot-checked in v0.3.1. A re-check in
  an isolated Chrome profile (a copy of the signed-in profile's storage, the
  real `www.figma.com/files/` page) landed on `figma.com/login`: the copied
  cookie store did not carry the Figma session. A real check needs a manual
  sign-in in that isolated window (or the user's own Chrome); no account
  credentials were entered. The payload itself still passes the pure-Rust
  check without a browser: `cargo run -p codeframe-core --example roundtrip --
  <clipboard.html>` decodes it with the real decoder, re-encodes it with the
  real encoder (byte-identical), and checks all 1110 layers, 63 image fills,
  88 strokes, 13 effects and 42 image SHA-1s (`docs/VERIFICATION.md`).
- **Sticky offset is not representable (found in v0.6.0).** Figma's sticky
  child sticks to the top of its scrolling frame and has no CSS `top` offset.
  In the v0.6.0 dashboard fixture the sticky sub-heading came back
  `STICKY_SCROLLS`, but after scrolling it was not visible below the fixed top
  bar. Treat sticky as a flag, not a pixel-exact offset.
- **Fixed inside a transformed / filtered / contained / `will-change`
  ancestor is not hoisted (v0.6.0).** CSS makes that ancestor the containing
  block, so the element stays a normal scroll child instead of joining the
  root frame's fixed children.
- **Horizontal and both-axis scrolling in Present (v0.6.0).** `scroll:
  "horizontal"` and `"both"` were checked only in the converter tests and
  payload assertions; no Figma Present session was run with them.
- **Figma in the browser with a scrolling payload (v0.6.0).** The viewport /
  scroll / fixed / sticky payloads were pasted and copied back in Figma
  Desktop only; `figma.com` was not re-checked with them (same manual
  sign-in limitation as the Figma Web re-check above).
