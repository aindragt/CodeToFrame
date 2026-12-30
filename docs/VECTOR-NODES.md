# Vector nodes for inline SVG icons

Status: shipped in v0.5.0 (2026-12-30) and **proven in Figma Desktop**. A simple
inline `<svg>` becomes editable `VECTOR` node(s) (a `vector` child of the
`<svg>` box's `FRAME`); the 4x PNG image fill remains the fallback for anything
the converter cannot represent exactly. Pasting the fixture payload into a new
scratch Figma Desktop file and copying it back returned all 10 `VECTOR` nodes
with byte-identical `vectorNetworkBlob`s — see [Proof](#proof-figma-desktop).

## Where the schema lives

`fixtures/template/schema.chunk` (680 definitions, raw-deflate, decoded by
`crates/core/src/kiwi/schema.rs` and by `kiwi-schema` in JS) defines the fields
we need. All values below are from that schema (v110).

| Concept | Kiwi name | Tag | Values / notes |
|---|---|---|---|
| Node type | `NodeChangeType` | — | `VECTOR=6`, `BOOLEAN_OPERATION=5`, `LINE=8`, `ELLIPSE=9`, `RECTANGLE=10`, `ROUNDED_RECTANGLE=12`, `TEXT=13` |
| Vector payload | `NodeChange.vectorData` | 48 | `VectorData { vectorNetworkBlob: uint, normalizedSize: Vector, styleOverrideTable: NodeChange[] }` |
| Network blob index | `vectorData.vectorNetworkBlob` | — | index into the message's `blobs` array (`Blob { bytes: Byte[] }`) |
| Normalized size | `vectorData.normalizedSize` | — | `Vector { x, y }`; `{0, 0}` in the sample below |
| Fill geometry | `NodeChange.fillGeometry` | 51 | `Path[]` = `{ windingRule: WindingRule, commandsBlob: uint, styleID: uint }` |
| Stroke geometry | `NodeChange.strokeGeometry` | 52 | `Path[]` |
| Winding | `WindingRule` | — | `NONZERO=0`, `ODD=1` |
| Stroke cap | `NodeChange.strokeCap` | 30 | `NONE=0`, `ROUND=1`, `SQUARE=2`, … |
| Stroke join | `NodeChange.strokeJoin` | 31 | `MITER=0`, `BEVEL=1`, `ROUND=2` |
| Miter limit | `NodeChange.miterLimit` | 25 | float |
| Dash pattern | `NodeChange.dashPattern` | 13 | `Float[]` |
| Mirroring | `NodeChange.handleMirroring` | 44 | `NONE=0`, `ANGLE=1`, `ANGLE_AND_LENGTH=2` |
| Paints | `NodeChange.fillPaints` / `strokePaints` | — | `PaintType`: `SOLID=0`, `GRADIENT_LINEAR=1`, `GRADIENT_RADIAL=2`, `GRADIENT_ANGULAR=3`, `IMAGE=5` |
| Other geometry | `geoBundleGeometry` (617), `strokeData` (571), `offsetFillMaskGeometry` (564) | — | not needed for a first pass |

## The sample VECTOR node in the fixture

`fixtures/template/figma-message.zst` contains exactly one `VECTOR` node
(index 44, name `"Vector"`), inside `FRAME "SVG"` 10×10 at (3,3), inside
`FRAME "logo icon"` 20×20 at (10,8) — the ChatGPT sidebar logo:

- `size` 6.7319 × 6.7319, `transform.m02/m12` = 1.634 (so it is centred in the 10×10 frame)
- `fillPaints`: one `SOLID` white paint; `strokeWeight` 0; `strokeAlign` CENTER; `strokeJoin` MITER
- `vectorData = { vectorNetworkBlob: 85, normalizedSize: { x: 0, y: 0 } }`
- no `fillGeometry`, no `strokeGeometry`, no `strokeCap`
- `msg.blobs[85]` is 744 bytes

The template also has a `VECTOR` entry in `template.msg`, so
`Templates::node("VECTOR")` works and clones a real field set (verified with a
scratch example: `type=Enum(6)`, `vectorData { vectorNetworkBlob, normalizedSize }`,
`fillPaints` with `authoredColor`, …). A clone still points at blob index 85;
the builder must replace that index with a freshly pushed blob.

## `vectorNetworkBlob` wire format (decoded and verified)

All integers and floats are little-endian; the blob is one flat byte stream.
Offsets below are from the start of the blob, with the sample's values in
parentheses. Decoding consumes 740 of 744 bytes; the last 4 bytes are a zero
trailing word.

```
u32 vertexCount  (17)
u32 segmentCount (16)
u32 regionCount  (1)

vertex[vertexCount]        12 bytes each, starting at 12:
    u32 styleID     (0 = no style override)
    f32 x           (0.101 .. 6.631 — node-local px, same units as `size`)
    f32 y           (0.101 .. 6.631)
  ends at 12 + 12*17 = 216

segment[segmentCount]      28 bytes each, starting at 216:
    u32 styleID     (0)
    u32 startVertex (0..15)
    f32 tStartX     (-0.148 .. 0.148)  tangent at the start vertex,
    f32 tStartY                        relative to that vertex, same px units
    u32 endVertex   (1..16)
    f32 tEndX       (-0.143 .. 0.143)  tangent at the end vertex, relative
    f32 tEndY                          to that vertex
  ends at 216 + 28*16 = 664

region[regionCount]        starting at 664:
    u32 (styleID << 1) | windingBit   (styleID 0; bit 1 = NONZERO, 0 = EVENODD)
    u32 loopCount   (1)
    loop[loopCount]:
        u32 segCount (16)
        u32 segIndex[segCount]  (0,1,2,…,15 — indices into the segment table,
                                 in traversal order)
  ends at 740

u32 0   (trailing word, 4 bytes)
```

Cubic control points are `p0 + (tStartX, tStartY)` and
`p1 + (tEndX, tEndY)` — the tangents are *not* normalised and must not be
multiplied by `size` (multiplying produced nonsense coordinates, see below).
A segment with both tangents zero is a straight line.

**Loops list segment indices, not vertex indices.** Each loop is a closed
chain of segments. In the fixture sample the 16 segments are
`v0→v1, v1→v2, …, v15→v16` where `v16 == v0` (the closing vertex is
duplicated, which is why `vertexCount` is 17, not 16), so segment `i` runs from
vertex `i` to vertex `i+1` and the loop's numbers `0..15` happen to equal the
vertex indices. That coincidence only holds for one loop of straight segments
starting at vertex 0. Figma's own SVG paste of a donut
(`M3 3h18v18H3z M8 8v8h8V8z`, `fill-rule="evenodd"`) comes back as 8 vertices,
8 segments and **one** region with word `0` (even-odd) and two loops,
`[[0,1,2,3],[4,5,6,7]]` — the outer and the inner loop's segment indices — and
no duplicated vertex (segment 3 is `3→0`). A second loop that lists vertex
indices (`[5,6,7,8]` when only segments 0..7 exist) is out of range and makes
Figma Desktop crash on paste.

The region word packs the style override id in the upper bits and the winding
in bit 0: **`1` = NONZERO, `0` = EVENODD** — the opposite of the kiwi
`WindingRule` enum (`NONZERO=0`, `ODD=1`), so the encoder flips it. A
single-loop shape fills the same under either rule, which is why the inverted
bit went unnoticed until the two-loop hole was tried. The layout was
cross-checked against independent public decoders (openfig-core, craft-libs,
open-pencil, kalka, grida) and confirmed by the Figma Desktop copy-back below.

Things that are easy to get wrong:

- The header is **three** words (12 bytes), not four. An earlier attempt with a
  4-word header shifted every vertex by 4 bytes and read `x = 0` for all of
  them (which looks like a thin vertical bar).
- The segment area starts at `12 + 12*vertexCount`. With the 3-word header,
  `(664 - 216) / 16 = 28` exactly; a 4-word header gives 27.75 and is wrong.
- A region loop lists **segment** indices; the fixture's `0..15` match the
  vertex indices only because segment `i` starts at vertex `i`. Loops of a
  multi-loop region after the first one (and any subpath that does not start
  at vertex 0) would be wrong if read as vertex indices.
- The winding bit in the region word is inverted relative to the kiwi
  `WindingRule` enum: bit 1 = non-zero, bit 0 = even-odd.
- The vertex and segment leading word is a styleID (0 = none); it is not a
  flag or padding.
- `normalizedSize` is `{0, 0}` on the fixture node and Figma keeps `{0, 0}`
  through paste and copy-back; Figma's own SVG paste carries `{18, 18}` (the
  node size). `{0, 0}` is accepted and needs no fix-up.

## Sanity check

Rendering the decoded path (fill `evenodd`, white on a dark square) gives a
rounded 6.73 px square with four inner notches — the ChatGPT mark. SVG output
of the decoder (from the scratch script `vnet-final.mjs`):

```
M0.631 0.101 C0.483 -0.037 0.253 -0.033 0.110 0.110 C-0.033 0.253 -0.037 0.483 0.101 0.631
L2.836 3.366 L0.101 6.101 C-0.037 6.248 -0.033 6.479 0.110 6.621 C0.253 6.764 0.483 6.768 0.631 6.631
L3.366 3.897 L6.101 6.631 C6.248 6.769 6.479 6.765 6.621 6.622 C6.764 6.479 6.768 6.249 6.631 6.101
L3.897 3.366 L6.631 0.631 C6.769 0.483 6.765 0.253 6.622 0.110 C6.479 -0.033 6.249 -0.037 6.101 0.101
L3.366 2.836 L0.631 0.101 Z
```

## What the extension produces today (v0.5.1)

- A payload decoded from the real converter output (`#svgwrap` in
  `tools/dom-convert-test.mjs`) contains one `VECTOR` node (`type=6`,
  `vectorData.vectorNetworkBlob` → a 216-byte blob with header `5, 4, 1`,
  trailing `0`) inside a `FRAME` named `svg#icon1`; icon2 (`<use>`) and icon3
  (gradient `url(#…)`) stay `ROUNDED_RECTANGLE` image fills.
- `extension/dom-to-scene.js`:
  - `svgVectorLayers(el, win, w, h)` (~2450) walks the inline `<svg>` in paint
    order and returns one `{ kind: "vector", fill, stroke?, strokeWidth, …,
    vertices, segments, regions }` per painted shape. Shapes: `path`
    (`M L H V C S Q T A Z`, absolute/relative, arcs → cubics), `rect`
    (rounded corners via the kappa constant), `circle`, `ellipse`, `line`,
    `polygon`, `polyline`, nested `<g>` (translate/scale only). Coordinates are
    CSS px inside the icon box.
  - `opsToNetwork` closes each subpath with a duplicate vertex only when the
    last point is not already the first; zero-length `L` and no-op `C` are
    skipped; each closed subpath's **segment indices** become one loop, all
    loops of the shape form one region, and `fill-rule="evenodd"` becomes
    `windingRule: 1` (encoded as region word 0). Open subpaths keep segments
    only (stroke); an open subpath with area in a filled shape increments
    `out.openRuns` and the caller falls back to the raster.
  - A subpath whose last point is within 1e-6 of the first is closed at its
    start: `finishRun` snaps the last vertex onto the first vertex's raw
    coordinates before `round2`, because two points <1e-6 apart can round
    differently on a 0.005 boundary (`octicon-link` 3.275 -> 3.27 vs 3.28,
    `octicon-book` 8.755 -> 8.75 vs 8.76) and the loop would not close on
    rounded coordinates (fixed in v0.5.1).
  - `vectorLayerValid(layer)` mirrors `VectorNetwork::validate` in JS (index
    ranges; every region loop a closed chain of segments, joints compared by
    rounded vertex position). `svgVectorLayers` returns `null` when it fails,
    so a shape that cannot be encoded safely keeps the 4x PNG raster fallback
    instead of failing the whole capture (v0.5.1).
  - The `sceneFromElement` svg branch (~3720) emits the `<svg>` box as a
    `FRAME` (fill/border/shadow of the element) whose `children` are the
    `vector` nodes; `stats.vectors` counts them.
  - Falls back to the 4x PNG path (returns `null`) for: `url(` paints
    (gradients/patterns), `<use>`, `<text>`, `<image>`, any skip-listed tag
    except `<defs>` (skipped silently), opacity < 1 on the root/group/shape,
    rotated/skewed/non-uniform transforms, non-`<g>` containers, clip-path,
    mask, filter, >24 shapes, a filled open subpath, unparseable path data.
- `crates/core/src/scene/vector.rs`: `VectorNetwork::encode` / `decode` /
  `validate`. `validate` rejects segments whose vertex is out of range, loops
  that list a segment index out of range, and loops that are not a closed
  chain of segments (joints are compared by vertex position so the closing
  duplicate is fine); `decode` validates too. `scene/mod.rs` `emit_vector`
  calls `validate()` before pushing the blob, so a bad network is an error
  instead of a payload that crashes Figma.
- `crates/core/src/scene/mod.rs`: `Element::Vector(VectorSpec)` +
  `emit_vector` (~972): clones `Templates::node("VECTOR")`, sets size,
  transform, name, `fillPaints`/`strokePaints` (SOLID with opacity),
  `strokeWeight`, `strokeCap` (30), `strokeJoin` (31), `miterLimit` (25),
  `dashPattern` (13), `vectorData: { vectorNetworkBlob: <new index>,
  normalizedSize: {0, 0} }`, `handleMirroring` (44) and appends the blob to
  `Builder.blobs`.
- `crates/core/src/wasm.rs`: `vector_from_json` (~416) +
  `Element::Vector` in `element_from_json`; scene JSON gained a `vector`
  element kind (documented at `build_from_json` ~212). Tests:
  `json_vector_element_becomes_a_vector_node_with_a_network_blob`,
  `json_vector_is_a_child_of_its_svg_frame`,
  `json_vector_element_without_vertices_is_an_error`,
  `json_vector_rejects_loops_that_are_not_closed_segment_chains`.
- Tests: `tools/dom-convert-test.mjs` asserts the `#svgwrap` icon1 vector
  (vertices `[[2,2],[22,2],[22,22],[2,22],[2,2]]`, segments `0→1 … 3→4`,
  loop `[[0,1,2,3]]`), icon2/icon3 raster fallbacks, `#svgshapes` (9 vectors:
  cubic stroke with round cap, rect, circle from 4 cubics, line, polygon,
  polyline, even-odd hole with loops `[[0,1,2,3],[4,5,6,7]]` over 10 vertices /
  8 segments, translated `<g>` with two rects, plus the real `octicon-link`
  and `octicon-book` paths from the live GitHub page whose closing vertex
  sits on a 0.005 rounding boundary: 11 vectors, every loop closed after
  rounding, the `octicon-link` closing vertex snapped to `[7.78, 3.28]`) and
  `#svgfallback` (opacity,
  rotated, `<text>`, clip-path, filled open subpath stay PNG: 0 vectors,
  5 images); `cargo test` (39 wasm-feature unit tests in `codeframe-core`,
  the rest of the workspace) and `npm run test:e2e` pass.

## Proof (Figma Desktop)

2026-12-30, Figma Desktop on Windows, a new scratch `Untitled` file
(Drafts/Free); the team files `PBL` and `UAS - Indra Pramudya` were not touched.

- **Fixture.** A 384×72 `div#vecfig` (360 px + 12 px padding) with a title and
  a row of 11 inline `<svg>`: nine simple ones — `icon1` (filled path),
  `sh-curve` (cubic stroke, round cap), `sh-rect`, `sh-circle`, `sh-line`,
  `sh-poly` (polygon), `sh-open` (open polyline stroke), `sh-hole` (even-odd
  donut), `sh-group` (translated `<g>` with two rects) — and two fallback ones
  (`fb-opacity`, `fb-rotate`). Captured by the real `dom-to-scene.js`
  (`captureScene`), scene JSON built into the clipboard payload by the wasm
  engine.
- **Payload.** 27 `nodeChanges` = 25 layers: `FRAME` 12, `TEXT` 1, `VECTOR`
  10, `ROUNDED_RECTANGLE` 2; 33 blobs. `stats`: 14 elements, 10 vectors, 2
  images.
- **Paste + copy-back.** `Ctrl+V` into the fresh file, then `Ctrl+A` +
  `Ctrl+C`: Figma returned 28 `nodeChanges` = the same 25 layers plus
  `DOCUMENT`, the page `CANVAS` and `Internal Only Canvas`. Compared node by
  node: 0 differences in type, name, depth, size, fill paints, stroke paints
  and `strokeWeight`; all 10 `VECTOR` blobs came back **byte-identical**
  (Figma does not re-fit size or transform, and keeps `normalizedSize {0,0}`).
- **Screenshot:** [`assets/vector-nodes-figma.png`](assets/vector-nodes-figma.png)
  — the scratch file with `div#vecfig` (384 × 72) selected: title, then the
  blue filled square, round-capped black arc, green rect, blue circle, magenta
  line, orange triangle, blue chevron, black donut, two red squares, and the
  two raster fallbacks (grey 50 % square, black rotated octagon).

| VECTOR | blob | vertices / segments / regions | region encoding |
|---|---|---|---|
| `svg#icon1` | 216 B | 5 / 4 / 1 | word 1 (non-zero), loop `[0,1,2,3]` |
| `svg#sh-curve` | 68 B | 2 / 1 / 0 | stroke only, weight 2, cap ROUND |
| `svg#sh-rect` | 216 B | 5 / 4 / 1 | word 1, loop `[0,1,2,3]` |
| `svg#sh-circle` | 216 B | 5 / 4 / 1 | word 1, loop `[0,1,2,3]`, 4 cubic segments |
| `svg#sh-line` | 68 B | 2 / 1 / 0 | stroke weight 1.5, cap NONE |
| `svg#sh-poly` | 172 B | 4 / 3 / 1 | word 1, loop `[0,1,2]` |
| `svg#sh-open` | 108 B | 3 / 2 / 0 | stroke only, weight 2 |
| `svg#sh-hole` | 408 B | 10 / 8 / 1 | word 0 (even-odd), loops `[0,1,2,3]`, `[4,5,6,7]` |
| `svg#sh-group` (×2) | 216 B | 5 / 4 / 1 | word 1, loop `[0,1,2,3]` |

**Bisect before the fix (why the first attempt crashed).** The first full
payload crashed Figma Desktop on paste ("Something went wrong", Error ID
`1ef9380127c6486497d3dec2071f2d5e`). Splitting it: a single filled square
pasted and came back as a `VECTOR` node; curve + rect + circle pasted; the
even-odd donut alone crashed (`c44111175e4f477a99e944dd3c5178bb`). Pasting the
donut as plain SVG text into Figma and copying it back showed the two loop
indices are segment indices and the region word bit is inverted relative to
the kiwi enum (see the wire format above). After the fix the donut alone
pasted (copy-back blob identical), then the full payload did. The single-loop
shapes had passed with the wrong winding bit only because one loop fills the
same under either rule; the fixed payload now sends word 1 (non-zero) and
still copies back byte-identical.

**Not proven.** Editing a vector network interactively in the Figma UI
(dragging vertices) was not exercised — proof is paste, render and copy-back.
Figma in the browser (`figma.com`) was not re-checked with a VECTOR payload.

## Proof (Figma Desktop, live GitHub page, v0.5.1)

2026-12-30/31, `https://github.com/aindragt/CodeToFrame` captured by the
unpacked extension (Chrome 159, 1280 x 900, real `Ctrl+Shift+E`), pasted into
a new scratch `Untitled` file (team files not touched) and copied back.

- **v0.5.0 failed here.** The engine's `VectorNetwork::validate` rejected a
  loop and the capture failed with `vector network loop is not a closed chain
  of segments`. Page diagnostics: 67 inline `<svg>`
  -> 48 valid vector, 16 invalid (14 `octicon-link`, 2 `octicon-book`), 3
  raster. Both Octicon paths close at their start within 1e-6 across a 0.005
  rounding boundary (`octicon-link` ends at `[7.78, 3.27]` vs start
  `[7.78, 3.28]`; `octicon-book` ends at `[8.75, 4.75]` vs start
  `[8.76, 4.75]`). The v0.5.1 snap + `vectorLayerValid` fallback fixed it:
  after the fix the same page shows 64 vector-eligible SVGs, 0 invalid, 3
  raster fallbacks.
- **What was captured (v0.5.1):** 1259 `nodeChanges` = 1257 layers: `FRAME`
  768, `ROUNDED_RECTANGLE` 41, `VECTOR` 53, `TEXT` 395; 14 `IMAGE` fills
  (11 `<img>` + 3 raster SVG fallbacks: `octicon-mark-github` 32 px and
  24 px, `octicon-release` 16 px), 680 solid fills, 95 stroke nodes, 14
  effects, 16,050 characters. The 53 `VECTOR` layers come from the 50 visible
  simple SVGs (3 icons have two shapes: `octicon-issue-opened` once and
  `octicon-copy` twice); the 14 `octicon-link` icons are hover-only
  (`a.anchor` has `opacity: 0`) and skipped like in v0.4.0. All 53 networks
  are valid: 60,448 bytes of blobs, 216-3,944 B each, 35 regions with more
  than one loop.
- **Paste + copy-back:** `Ctrl+V`, then `Ctrl+A` + `Ctrl+C` returned 1260
  `nodeChanges` = the same 1257 layers plus `DOCUMENT`, the page `CANVAS` and
  `Internal Only Canvas`. Compared node by node: 0 differences in type, name,
  depth, size, transform, fills, strokes, stroke weight, radius, text, font,
  effects and `normalizedSize`; all 53 `VECTOR` blobs **byte-identical**.
- **Screenshot:** [`assets/github-vector-figma.png`](assets/github-vector-figma.png)
  — the scratch file at the repository file list with the `<>` tab octicon
  selected: Layers `svg.octicon` -> `svg.octicon`, Properties **Vector path**
  (16 x 16, fill `#9198A1`).
- **Compared with v0.4.0:** 63 image fills and 0 `VECTOR` nodes then, 14
  image fills and 53 `VECTOR` nodes now (the page content also changed
  between the captures).

## Original v0.5.0 plan (implemented as above)

1. **Extension** (`extension/dom-to-scene.js`): for a simple inline `<svg>`
   whose shapes are `path`/`rect`/`circle`/`ellipse`/`line`/`polygon`/`polyline`
   with solid `fill`/`stroke`, emit a new `{ kind: "vector", size, vertices,
   segments, regions, windingRule, fill, stroke, strokeWidth, strokeCap,
   strokeJoin, miterLimit, dashPattern }` layer instead of an image. Convert
   SVG commands to a network: one vertex per on-curve point, tangents for
   `C`/`S`/`Q` (quadratic → cubic) as offsets from the vertex, regions from
   closed subpaths; open subpaths (strokes only) go in segments without a
   region. Coordinates in CSS px of the icon box (same units as `size`).
   Fall back to the existing PNG path for gradients, `<use>`, `<text>`,
   masks/clip paths, filters, `<image>` and anything unparsed.
2. **Core** (`crates/core/src/scene/mod.rs`, `wasm.rs`): a `VectorSpec`
   element that clones `Templates::node("VECTOR")`, sets `size`, `transform`,
   `name`, `fillPaints` / `strokePaints` (`SOLID` with `opacity`),
   `strokeWeight`, `strokeCap` (30), `strokeJoin` (31), `miterLimit` (25),
   `dashPattern` (13), `vectorData: { vectorNetworkBlob: <new index>,
   normalizedSize: {0,0} }`, and pushes the encoded network onto
   `Builder.blobs`. A small `encode_vector_network` (the inverse of the layout
   above) plus a `decode_vector_network` for tests.
3. **Tests**: unit tests in `tools/dom-convert-test.mjs` for the SVG→network
   conversion (line, cubic, closed region, open stroke, fallback cases), and a
   `cargo test` that encodes a known network, decodes it back, and checks a
   VECTOR node round-trips through `Codec::encode_by_name`/`decode_by_name`.
4. **Proof**: paste a small scene with a `VECTOR` icon in Figma Desktop and
   copy back (node count + screenshot) before calling it proven. Until then
   the notes above are schema/wire-format evidence only, not a Figma render.

## Risks / open questions

- Resolved by the paste: the vertex/segment leading word is styleID 0 and is
  accepted; `normalizedSize {0,0}` is accepted and kept; Figma does not
  normalise size, transform or the blob; stroke-only networks (no region), a
  cubic stroke with a round cap, an open polyline and an even-odd hole with
  two loops all paste and copy back byte-identical.
- `normalizedSize` on a scaled instance was not tested; we always send
  `{0,0}`.
- Vector editing in the Figma UI was not exercised.
- Anything the converter cannot represent exactly stays a 4x raster: `<use>`,
  gradients/patterns, masks/clip paths/filters, opacity < 1, rotation/skew or
  non-uniform transforms, non-`<g>` containers, more than 24 shapes, filled
  open subpaths.
