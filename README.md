# CodeToFrame

Capture a real webpage and paste it straight onto a Figma canvas — `Ctrl+C` in the browser,
`Ctrl+V` in Figma, no plugin and no account. Rewrite of the earlier TypeScript project
([CodeToFrame-ts](https://github.com/aindragt/CodeToFrame-ts)) as a Rust engine.

The hard part of this project is not the DOM-to-layout conversion. It is the destination format:
Figma accepts pasted content only as an undocumented `fig-kiwi` binary payload embedded in the
Windows `HTML Format` clipboard. This repository starts from proof that the format can be
produced from scratch.

## Proof of concept (done)

Everything below was verified against Figma Desktop (payload format version 110) by writing the
clipboard and pasting into a live file.

| Claim | Evidence |
|---|---|
| Figma clipboard payload can be decoded and re-encoded | copied frame renamed through a script, pasted back |
| A scene can be built from an empty message | frame + rectangle appeared, nothing copied |
| `pasteID` / `fileKey` act as a server-side cache key | a fresh id makes Figma render the payload instead of the cached scene |
| `DOCUMENT` / `CANVAS` require guids `0:0` / `0:1` | new session ids for both made the paste silently fail |
| Text requires precomputed `derivedTextData` + glyph outline blobs | text without them does not render |
| Glyph blobs are opcode + float32 streams, contours must be closed explicitly, outer winding clockwise | a fully hand-authored `HELLO` rendered correctly |

Details, format tables and tooling: [`spikes/clipboard-dump/FINDINGS.md`](spikes/clipboard-dump/FINDINGS.md).

## Architecture

```
Chrome extension (JS, platform requirement)
  └─ reads DOM + computed styles, writes text/html to the clipboard

codeframe-core (Rust → WASM, shared by the extension and the CLI)
  ├─ figkiwi   kiwi schema reader + message encoder
  ├─ glyph     font outlines → Figma glyph blobs
  ├─ scene     DOM model → node changes
  └─ clipboard CF_HTML assembly
```

No server, no upload, no Figma account.

## Status

- Format research and clipboard spike: **complete**
- Rust engine: **next**, see [`docs/ROADMAP.md`](docs/ROADMAP.md) for the ordered plan.

## Repository layout

```
docs/         roadmap and notes
fixtures/     captured schema + figmeta samples used by the encoder
spikes/       clipboard research, findings, tooling, captured payloads
tools/        Node helpers used for the spike (not part of the final product)
```
