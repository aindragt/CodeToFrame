# Vector nodes for inline SVG icons — research notes

Status: research only (2026-12-30). Nothing in this note is shipped; the
extension still rasterises inline `<svg>` to a 4x PNG image fill. These notes
record what the fig-kiwi schema and a real Figma payload say a `VECTOR` node
needs, so implementation can start without re-deriving it.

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
    u32 flag        (0 for every vertex in the sample; not yet identified —
                     could be a vertex type or padding)
    f32 x           (0.101 .. 6.631 — node-local px, same units as `size`)
    f32 y           (0.101 .. 6.631)
  ends at 12 + 12*17 = 216

segment[segmentCount]      28 bytes each, starting at 216:
    u32 flag        (0 for every segment)
    u32 startVertex (0..15)
    f32 tStartX     (-0.148 .. 0.148)  tangent at the start vertex,
    f32 tStartY                        relative to that vertex, same px units
    u32 endVertex   (1..16)
    f32 tEndX       (-0.143 .. 0.143)  tangent at the end vertex, relative
    f32 tEndY                          to that vertex
  ends at 216 + 28*16 = 664

region[regionCount]        starting at 664:
    u32 windingRule (1 = ODD)
    u32 loopCount   (1)
    loop[loopCount]:
        u32 vertexCount (16)
        u32 vertexIndex[vertexCount]  (0,1,2,…,15 — the closing vertex 16 is
                                        the duplicate of vertex 0 and is not listed)
  ends at 740

u32 0   (trailing word, 4 bytes)
```

Cubic control points are `p0 + (tStartX, tStartY)` and
`p1 + (tEndX, tEndY)` — the tangents are *not* normalised and must not be
multiplied by `size` (multiplying produced nonsense coordinates, see below).
A segment with both tangents zero is a straight line.

Things that are easy to get wrong:

- The header is **three** words (12 bytes), not four. An earlier attempt with a
  4-word header shifted every vertex by 4 bytes and read `x = 0` for all of
  them (which looks like a thin vertical bar).
- The segment area starts at `12 + 12*vertexCount`. With the 3-word header,
  `(664 - 216) / 16 = 28` exactly; a 4-word header gives 27.75 and is wrong.
- The region loop lists vertices `0..15`; the 16 segments are
  `v0→v1, v1→v2, …, v15→v16` where `v16 == v0` (the closing vertex is
  duplicated, which is why `vertexCount` is 17, not 16). The loop's index
  order therefore is the region's traversal order.
- The segment direction in the blob matches the loop direction (`startVertex
  → endVertex`); segment `i` starts at `loop[i]` and ends at `loop[i+1]`.
  Sanity check: `seg 0 = {start: 0, end: 1}`, `seg 1 = {start: 1, end: 2}`,
  … `seg 15 = {start: 15, end: 16}`, and region loop = `0..15`.
- `normalizedSize` is `{0, 0}` on this node and was not needed to place the
  vertices; it is likely only meaningful for scaled instances. Leave it
  `{0, 0}` until a real case shows otherwise.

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

## What the extension produces today

- Real v0.4.0 payloads contain **zero** `vectorData` / `fillGeometry` nodes
  (only `DOCUMENT`, `CANVAS`, `FRAME`, `ROUNDED_RECTANGLE`, `TEXT`).
- `extension/dom-to-scene.js` rasterises inline `<svg>` to PNG at 4x:
  `rasterizeSvg` (~1551), `rasterizeSvgText` (~1892), called from
  `loadInlineSvgs` (~1928); the resulting image is attached as a
  `{ kind: "image", hash, width, height, mode: "FILL" }` layer (~3160–3173).
- `crates/core/src/scene/mod.rs` has no vector node builder. `VECTOR` only
  appears in a name list around line 726. Blobs are appended to
  `Builder.blobs` (`image_blob_index`, ~832); `paste::resolve` writes the
  `blobs` array (~28).
- Scene JSON is documented in `crates/core/src/wasm.rs` (`build_from_json`,
  ~213): elements are `frame`, `rect` or `text`.

## Proposed v0.5.0 plan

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

- Vertex `flag` and segment `flag` are 0 in the only sample; if Figma expects
  a specific value (e.g. handle mirroring), a real paste will show it.
- `normalizedSize` `{0,0}` may not be right for scaled vectors; test a scaled
  icon before relying on it.
- Figma may normalise a pasted vector (re-fit size/transform) — check the
  copy-back.
- Stroke-only paths with no region, and even-odd holes, need a paste test.
