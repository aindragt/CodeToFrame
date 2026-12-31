<p align="center">
  <img src="codetoframe-logo-horizontal.svg" alt="CodeToFrame — the page, as a frame" width="700">
</p>

# CodeToFrame brand assets

The logo is **Cursor Frame** + the **CodeToFrame** pixel wordmark + the tagline
*the page, as a frame*.

- **Symbol — Cursor Frame.** Four selection-frame brackets holding a pixel
  cursor: pick an element on the page, and it becomes a frame. Drawn on a
  16 × 16 pixel grid, in brand green with an amber cursor.
- **Wordmark.** Custom pixel letterforms on a 5 × 7 grid (not a typeface),
  mixed case `CodeToFrame`. Every pixel is a rounded mosaic tile. The **F** of
  *Frame* is deep amber — the moment code turns into a frame. Everything else
  is brand green.
- **Tagline.** *the page, as a frame* — Georgia Italic, converted to outlines
  and centred under the wordmark.

All masters are flat vector: `<rect>` tiles plus one `<path>` for the tagline.
No live text, rasters, gradients, filters, masks or strokes.

## Files

| File | Use |
| --- | --- |
| `codetoframe-logo-horizontal.svg` / `.png` | **Primary lockup** for light backgrounds: symbol + wordmark + tagline. Vector master 1315 × 256; PNG is 2× transparent (2630 × 512). |
| `codetoframe-logo-horizontal-dark.svg` / `.png` | Reversed colour lockup for dark backgrounds: white letters, bright amber **F**, light grey tagline. |
| `codetoframe-logo-horizontal-notagline.svg` | Lockup without the tagline (headers, nav, small placements). 1315 × 163. |
| `codetoframe-logo-horizontal-black.svg`, `-white.svg`, `-mono.svg` | One-colour lockups (black, white, brand green) for stamps, engraving, single-colour print. |
| `codetoframe-logo-stacked.svg` / `.png`, `codetoframe-logo-stacked-dark.svg` | Stacked lockup for square-ish placements (social cards, avatars, slides). 960 × 488; PNG is 2× transparent (1920 × 976). |
| `codetoframe-wordmark.svg` | Wordmark only. 1055 × 143. |
| `codetoframe-symbol.svg` | Symbol master, 256 × 256, mosaic tiles (use at 64 px and up). |
| `codetoframe-symbol-small.svg` | Small-size cut: solid tiles, no gaps (use from 16 px to 48 px). |
| `codetoframe-symbol-{black,white,mono}.svg` | One-colour mosaic symbols. |
| `codetoframe-symbol-small-{black,white,mono}.svg` | One-colour small cuts. |
| `codetoframe-app-icon.svg` | App icon master, 256 × 256: white frame brackets + amber cursor on a brand-green rounded tile, flat vector, for 128 px and up. |
| `codetoframe-app-icon-small.svg` | App icon small cut, 16 × 16 viewBox: the same symbol on the same tile with true arcs, flat vector, used for 16 / 32 / 48 px. |
| `icons/icon{16,32,48,128,256,512}.png`, `icons/favicon.ico` | Transparent, anti-aliased raster app icons (alpha 0 outside the rounded tile, no white box). `icon16` / `icon32` / `icon48` / `icon128` are also the extension icons in `extension/icons/`. |

## Colour palette

| Role | Colour | HEX | RGB | CMYK* | Notes |
| --- | --- | --- | --- | --- | --- |
| Primary | Brand green | `#1e6f50` | 30, 111, 80 | 73, 0, 28, 56 | Wordmark, brackets, app-icon tile. 6.1 : 1 on white. |
| Accent | Bright amber | `#f0a63a` | 240, 166, 58 | 0, 31, 76, 6 | Cursor on the green tile (3.0 : 1) and dark backgrounds (9.2 : 1). Graphic accent only — 2.05 : 1 on white, never use it for text on light. |
| Accent | Deep amber | `#d9730d` | 217, 115, 13 | 0, 47, 94, 15 | The **F** of *Frame* and the cursor on light backgrounds. 3.3 : 1 on white. |
| Detail | Mid green | `#35996a` | 53, 153, 106 | 32, 0, 31, 40 | Reserved for icon detail, e.g. the middle layer of the alternate "Stacked Layers" concept. 3.6 : 1 on white. |
| Neutral | Tagline grey | `#667085` | 102, 112, 133 | 15, 7, 0, 48 | Tagline on light backgrounds. 5.0 : 1 on white. |
| Neutral | Tagline grey (dark) | `#cbd5e1` | 203, 213, 225 | 10, 5, 0, 12 | Tagline on dark backgrounds. 12.8 : 1 on `#0d1117`. |
| Neutral | White / black | `#ffffff` / `#000000` | — | — | Reversed and one-colour versions. |

\* CMYK values are a plain sRGB conversion for reference; for a print run let
the printer convert with their profile or match a spot colour (Pantone 3415 C
or 554 C are the nearest neighbours to the brand green — confirm on a proof).

Roles: green carries the name and the frame; amber is reserved for the cursor,
the **F** and the popup's truncation-warning accent (plus the pixel pip in the
capture button). Keep amber to a small share (roughly ≤ 10 %) and do not add
other hues to the logo. Neutral UI grounds (warm paper in light theme, pine ink
in dark theme) live in the UI tokens below.

## UI tokens - popup and capture toast

`extension/popup.css` and the Shadow DOM toast card in `extension/content.js`
use the template green and amber as signal colours on a paper / ink ground:

- **Light theme:** paper `#f2eee3`, card `#fbf8f1`, ink `#121812`, muted
  `#59645b`, hairline `#d8d1c0`, strong line `#b5ac96`. The masthead is a deep
  ink-green band (`#0f1611`, text `#f4f1e6` muted `#b3c0b5`) with the app icon,
  name, tagline and the version read from `manifest.json`.
- **Dark theme:** pine ink `#0b120f`, card `#101a15`, ink `#edf2ea`, muted
  `#9aada0`, hairline `#22342b`, strong line `#3a5144`, masthead `#060b08`.
- **Signal:** brand green `#1e6f50` (dark theme `#7fe3b8`) is the capture
  button, the success tile and the toast progress bar. Amber is graphic only:
  the 6 px pixel pip in the capture button, the selection-frame brackets in dark
  theme, the 2 px underline under the author credit, and the truncation tile,
  progress bar and left rule. Deep amber `#d9730d` draws the truncation bar and
  left rule in light theme.
- **Type:** `system-ui` for copy; a system mono stack (`ui-monospace`, Cascadia
  Mono, Consolas) for the version tag, stat numbers, step numbers, keycaps and
  the toast's `CodeToFrame` label.
- **Width.** The body is a fixed 360 px wide and carries no viewport-relative
  width: the toolbar action popup is sized from the content, and a
  `100vw` media query shrank it to 246 px, where the title collided with the
  version pill. All states stay under Chrome's 600 px popup height cap.
- **Shape:** 10-12 px radii on the button, panels, stats strip and toast, 1 px
  hairlines, a dashed 1 px border on the idle panel; flat fills, no gradients,
  glows or emoji. The capture button is framed by four corner brackets (the
  logo's Cursor Frame) that step in on hover / focus. While capturing, the pip
  blinks and a scan bar crosses the button, and four pixels blink in the status
  panel. All motion is off under `prefers-reduced-motion`.

The toast is a card (`codetoframe-toast` host, shadow root, `z-index`
2147483647) with a status tile (check / `!`), title, `CodeToFrame` mono label,
detail line, `Ctrl` `+` `V` keycap row, a draining progress bar and a 0.24 s
rise-in; it auto-dismisses (2.6 s success, 3.6 s truncated, 4.6 s error). It
follows `prefers-color-scheme` so the card matches Figma's theme.

| Role | Light | Dark | Pair measured | Light | Dark |
| --- | --- | --- | --- | --- | --- |
| Body ink | `#121812` | `#edf2ea` | on paper | 15.55 : 1 | 16.69 : 1 |
| Ink on card | `#121812` on `#fbf8f1` | `#edf2ea` on `#101a15` | panels, stats strip, stats numbers, keycaps, toast title | 16.99 : 1 | 15.66 : 1 |
| Muted text | `#59645b` | `#9aada0` | on paper (footer note) | 5.33 : 1 | 8.00 : 1 |
| Muted on card | `#59645b` on `#fbf8f1` | `#9aada0` on `#101a15` | idle copy, stat labels, toast detail and label | 5.83 : 1 | 7.50 : 1 |
| Masthead text | `#f4f1e6` / `#b3c0b5` on `#0f1611` | `#f4f1e6` / `#9aada0` on `#060b08` | name and version / tagline | 16.25 / 9.73 : 1 | 17.53 / 8.36 : 1 |
| Primary button | `#ffffff` on `#1e6f50` | `#06150f` on `#7fe3b8` | button (hover `#17593f` / `#9aedc9`) | 6.10 : 1 (8.28) | 12.11 : 1 (13.67) |
| Link | `#1e6f50` | `#7fe3b8` | GitHub link on paper | 5.26 : 1 | 12.26 : 1 |
| Success title | `#145038` on `#e6f0e8` | `#8ee7c0` on `#0e231a` | success panel | 8.05 : 1 | 11.26 : 1 |
| Success next step | `#121812` on `#e6f0e8` | `#edf2ea` on `#0e231a` | `Open Figma and press Ctrl+V.` | 15.44 : 1 | 14.51 : 1 |
| Success muted | `#59645b` on `#e6f0e8` / `#fbf8f1` | `#9aada0` on `#0e231a` / `#101a15` | `+` between keys / stat labels | 5.83 : 1 | 6.95 : 1 |
| Warning text | `#121812` on `#fbeed5` | `#edf2ea` on `#2a1e0d` | truncated block | 15.70 : 1 | 14.33 : 1 |
| Warning tile | `#1c1203` on `#f0a63a` | same | `!` tile (panel and toast) | 8.99 : 1 | 8.99 : 1 |
| Error title / body | `#861a12` / `#8d2b20` on `#f8e6e2` | `#ffb4ab` / `#ff9c91` on `#2a1412` | error panel | 8.02 / 6.97 : 1 | 10.25 / 8.63 : 1 |
| Error tile | `#ffffff` on `#b3261e` | `#2a0805` on `#ff9c91` | `!` tile (panel and toast) | 6.54 : 1 | 9.17 : 1 |
| OK tile | `#ffffff` on `#1e6f50` | `#06150f` on `#7fe3b8` | check tile (panel and toast) | 6.10 : 1 | 12.11 : 1 |
| Graphic pip | `#f0a63a` on `#1e6f50` | `#0c2a1d` on `#7fe3b8` | 6 px decorative pip, not text | 2.97 : 1 | 9.95 : 1 |
| Frame brackets | `#121812` on `#f2eee3` | `#f0a63a` on `#0b120f` | 2.5 px graphic corners, not text | 15.55 : 1 | 9.23 : 1 |

## Using the logo

- **Clear space.** One wordmark cell on every side — 16 units on the 256-unit
  master, i.e. 6.25 % of the lockup height. Nothing (text, badges, edges) goes
  inside it.
- **Minimum sizes.** Horizontal lockup with tagline: 520 px wide (≈ 101 px
  tall). Without tagline: 420 px wide. Stacked: 300 px wide. Mosaic symbol:
  64 px. Small-cut symbol: 16 px. App icon: 16 px. Below the lockup minimums,
  drop the tagline or switch to the stacked lockup; below 64 px, switch the
  symbol to `codetoframe-symbol-small.svg`.
- **Backgrounds.** Light variants on white and light greys; `-dark` variants on
  dark UI (white letters, bright amber **F**, light grey tagline). The plain
  colour logo on `#0d1117` is only 3.1 : 1 — use the `-dark` file there instead.
  On photos or busy backgrounds use the white one-colour version.
- **Do not**: recolour, rotate, skew, squash or outline the logo; add shadows,
  glows, gradients or textures; re-set the wordmark in a pixel font; swap or
  mirror the cursor; move the tagline off-centre under the wordmark; re-typeset
  the tagline in another face.

## Typefaces

- **Logo wordmark**: custom letterforms, built for this logo; no font is
  required to open the SVG files.
- **Tagline**: Georgia Italic (Microsoft core font), outlined with fontTools —
  the delivered SVGs contain paths only, not the font. If a fully open-licensed
  tagline is needed, it can be re-cut in an OFL serif italic.
- **Text outside the logo**: `system-ui` for the extension popup, the capture
  toast and docs, with a system mono stack for short readouts in the popup and
  toast (version tag, counts, step numbers, keycaps, the toast's
  `CodeToFrame` label).

## Checks behind these files

- `svg_audit.py` from the logo-design skill: 0 FAIL on every master — no live
  `<text>`, no raster, no gradient or filter; at most 4 flat colours. Mosaic
  files get the tool's "complex" advice (many anchors) because every pixel tile
  is its own rounded `<rect>`; that is the intended mosaic construction, and the
  small cut merges all tiles of one colour into a single `<path>` instead. The
  horizontal lockup and wordmark get the "extra-wide" note (hence the stacked
  lockup and standalone symbol), and the stacked file gets the "tiny-detail"
  note because a 7-row pixel wordmark is necessarily built from cells about
  1/35 of the lockup height.
- Contrast: every colour used for lettering is ≥ 3 : 1 on its intended
  background (see the table); the tagline is ≥ 4.9 : 1 on both light and dark.
  In the popup every visible text node in every state (idle, capturing,
  success, truncated, error) was measured in Chrome 159 at 360 px in both
  themes (v0.7.0 redesign): 0 nodes below 4.5 : 1, lowest 5.26 : 1 (light) and
  6.95 : 1 (dark). See the Popup UI tokens table and `docs/VERIFICATION.md`.
- Tested sizes: symbol at 16 / 32 / 48 / 64 px (small cut below 64 px, mosaic
  from 64 px up); app icons rendered at 16, 32, 48, 128, 256 and 512 px. The
  app icon is the same geometry at every size: the 16 unit cut
  (`codetoframe-app-icon-small.svg`, true arcs, fill only) is rasterised at 8×
  and downsampled with Lanczos for 16 / 32 / 48 px, the 256 unit master for
  128 px and up. Checked on the PNGs: RGBA, all four corners alpha 0, no white
  halo (the only near-white edge pixels are the bracket anti-aliasing on the
  green tile), and a headless-Chromium render of the SVG matches the 256 px PNG
  (mean absolute difference 0.42 / 255).
- `extension/icons/icon{16,32,48,128}.png` are byte copies of
  `icons/icon{16,32,48,128}.png`; `extension/manifest.json` keeps the
  `icons/icon16|32|48|128.png` paths.
- Not done: no trademark clearance search (do one before registering the mark);
  no print proof of the CMYK values.

## Alternate direction

An earlier concept, **Stacked Layers** (three offset pixel tiles — brand green,
mid green, amber — with the middle tile in `#35996a`), was not chosen. It is not
part of the kit; the colour role is listed above only so the palette stays
consistent if that idea is ever revisited.
