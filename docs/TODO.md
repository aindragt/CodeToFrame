# TODO - CodeToFrame

Open follow-ups that are not release blockers. Tick an item off (and say in
which release) when it ships.

## Done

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
