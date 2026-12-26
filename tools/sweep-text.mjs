// Uji banyak variasi teks untuk menemukan pemicu panic: panjang, glyph, ukuran.
//
// Pakai: node tools/sweep-text.mjs [wasmPath]

import fs from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";

const WASM = process.argv[2] ?? "extension/codeframe_core.wasm";
const dir = "spikes/clipboard-dump/rust/sweep";
fs.mkdirSync(dir, { recursive: true });

const frameWith = (characters, size = 16) => ({
  name: "A",
  elements: [
    {
      frame: {
        name: "A",
        width: 400,
        height: 200,
        x: 0,
        y: 0,
        fill: "#ffffff",
        children: [
          { text: { characters, x: 0, y: 0, size, fill: "#000000" } },
        ],
      },
    },
  ],
});

function test(label, scene) {
  const file = path.join(dir, "s.json");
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
  const ok = /status: 0/.test(out);
  const error = /error : (.*)/.exec(out)?.[1];
  return { ok, detail: error ?? (ok ? "" : "trap") };
}

console.log("== single characters ==");
let fails = [];
for (const ch of "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghij0123456789") {
  const r = test(ch, frameWith(ch));
  if (!r.ok) fails.push(ch);
}
console.log("failing single chars:", fails.length ? fails.join("") : "(none)");

console.log();
console.log("== repeated same char, length 1..12 ==");
for (let n = 1; n <= 12; n++) {
  const s = "A".repeat(n);
  const r = test(s, frameWith(s));
  console.log(`  "${s}" -> ${r.ok ? "ok" : "TRAP"} ${r.detail}`);
}

console.log();
console.log("== varying size, single A ==");
for (const size of [8, 12, 14, 16, 18, 20, 24, 32, 40, 64]) {
  const r = test(`A@${size}`, frameWith("A", size));
  console.log(`  size ${String(size).padStart(2)} -> ${r.ok ? "ok" : "TRAP"} ${r.detail}`);
}
