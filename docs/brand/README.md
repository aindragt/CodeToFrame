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
the **F** and the popup's truncation-warning accent. Keep amber to a small
share (roughly ≤ 10 %) and do not add other hues.

## Popup UI tokens

`extension/popup.css` uses the palette above plus neutral greys: flat fills,
8 px radius on the button, panels and pills (6 px on `<kbd>` keycaps, the
warning block and the inner stats card), no gradients, glows or emoji. The
header shows the app icon (`icon48.png` at 1x, `icon128.png` at 2x), the name
and the version read from `manifest.json`; the type is the `system-ui` stack.
Amber is only a graphic accent here - the `!` badge tile and the 3 px left bar
of the truncated notice - never text on a light background.

| Role | Light | Dark | Pair measured | Light | Dark |
| --- | --- | --- | --- | --- | --- |
| Body ink | `#16181d` | `#e6edf3` | on page background | 17.76 : 1 | 16.02 : 1 |
| Muted text | `#5b6577` | `#9aa8ba` | on page background | 5.88 : 1 | 7.83 : 1 |
| Muted on surface | `#5b6577` on `#f6f7f9` | `#9aa8ba` on `#151c25` | panels, version pill | 5.48 : 1 | 7.09 : 1 |
| Step numbers | `#5b6577` on `#eceff3` | `#9aa8ba` on `#1e2836` | number chip | 5.10 : 1 | 6.15 : 1 |
| Primary button | `#ffffff` on `#1e6f50` | same | button (hover `#17573f` / `#23815d`) | 6.10 : 1 (8.50) | 6.10 : 1 (4.81) |
| Link | `#1e6f50` | `#5fc79a` | on page background | 6.10 : 1 | 9.12 : 1 |
| Success title | `#17573f` on `#edf6f1` | `#74d6a9` on `#10231b` | success panel | 7.71 : 1 | 9.34 : 1 |
| Success ink / muted | `#16181d` / `#5b6577` on `#edf6f1` | `#e6edf3` / `#9aa8ba` on `#10231b` | stats card, next step | 16.11 / 5.33 : 1 | 13.90 / 6.79 : 1 |
| Warning text | `#16181d` on `#fdf3e2` | `#e6edf3` on `#2a1f0f` | truncated block | 16.15 : 1 | 13.66 : 1 |
| Warning badge | `#16181d` on `#f0a63a` | same | `!` icon tile | 8.64 : 1 | 8.64 : 1 |
| Error title / body | `#8f1d16` / `#b3261e` on `#fdf1ef` | `#ffb4ab` / `#ff9c91` on `#2a1514` | error panel | 8.07 / 5.92 : 1 | 10.17 / 8.57 : 1 |
| Keycaps | `#16181d` on `#ffffff` | `#e6edf3` on `#101720` | `<kbd>` | 17.76 : 1 | 15.25 : 1 |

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
- **Text outside the logo**: keep the product's existing `system-ui` stack in
  the extension popup and docs.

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
  success, truncated, error) was measured in Chrome 159 at 360 px and 320 px in
  both themes: 0 nodes below 4.5 : 1, lowest 5.10 : 1 (light) and 4.81 : 1
  (dark, hovered primary button). See the Popup UI tokens table and
  `docs/VERIFICATION.md`.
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
