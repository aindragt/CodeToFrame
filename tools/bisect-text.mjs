// Uji apakah panic wasm berasal dari jalur teks (layout glyph) atau dari
// struktur scene.
//
// Ide: bandingkan scene tanpa teks sama sekali, dengan teks 1 karakter, dan
// dengan teks beberapa karakter. Kalau yang gagal hanya yang punya teks, bug-nya
// di text::layout / font, bukan di scene builder.
//
// Pakai: node tools/bisect-text.mjs [wasmPath]

import fs from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";

const WASM = process.argv[2] ?? "extension/codeframe_core.wasm";
const dir = "spikes/clipboard-dump/rust/bisect";
fs.mkdirSync(dir, { recursive: true });

const white = "#ffffff";
const black = "#000000";

const frameWith = (children) => ({
  name: "A",
  elements: [
    {
      frame: {
        name: "A",
        width: 300,
        height: 200,
        x: 0,
        y: 0,
        fill: white,
        children,
      },
    },
  ],
});

const text = (s, size = 16) => ({
  text: { characters: s, x: 0, y: 0, size, fill: black },
});

const cases = [
  ["frame only", frameWith([])],
  ["text empty", frameWith([text("")])],
  ["text 1 char", frameWith([text("A")])],
  ["text 2 chars", frameWith([text("AB")])],
  ["text 10 chars", frameWith([text("ABCDEFGHIJ")])],
  ["text long", frameWith([text("The quick brown fox jumps over the lazy dog")])],
  ["text space", frameWith([text(" ")])],
];

for (const [label, scene] of cases) {
  const file = path.join(dir, "t-" + label.replace(/\W+/g, "-") + ".json");
  fs.writeFileSync(file, JSON.stringify(scene));

  let out;
  try {
    out = execFileSync(process.execPath, ["tools/wasm-one.mjs", file, WASM], {
      encoding: "utf8",
      stdio: "pipe",
    });
  } catch (e) {
    out = (e.stdout ?? "") + (e.stderr ?? "");
  }

  const status = /status: (\d+)/.exec(out)?.[1];
  const marker = /marker: (\w+)/.exec(out)?.[1];
  const error = /error : (.*)/.exec(out)?.[1];

  if (status === "0") console.log(`ok     ${label.padEnd(14)} marker=${marker}`);
  else console.log(`ERR    ${label.padEnd(14)} ${(error ?? "trap").slice(0, 60)}`);
}
