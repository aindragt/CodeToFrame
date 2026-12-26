// Cek bahwa teks panjang tetap aman di build wasm standar.
//
// Ini menjaga kebutuhan stack: kalau suatu hari layout butuh stack lebih dalam,
// batasnya akan muncul di sini sebelum pengguna menemukannya.
//
// Pakai: node tools/stress-text.mjs [wasmPath]

import fs from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";

const WASM = process.argv[2] ?? "extension/codeframe_core.wasm";
const dir = "spikes/clipboard-dump/rust/stress";
fs.mkdirSync(dir, { recursive: true });

function scene(characters, size) {
  return {
    name: "S",
    elements: [
      {
        frame: {
          name: "S",
          width: 2000,
          height: 400,
          x: 0,
          y: 0,
          fill: "#ffffff",
          children: [{ text: { characters, x: 0, y: 0, size, fill: "#000000" } }],
        },
      },
    ],
  };
}

function run(label, characters, size) {
  const file = path.join(dir, "s.json");
  fs.writeFileSync(file, JSON.stringify(scene(characters, size)));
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
  const length = /length: (\d+)/.exec(out)?.[1] ?? "-";
  console.log(`${ok ? "ok  " : "FAIL"} ${label.padEnd(28)} bytes=${length}`);
  return ok;
}

const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz .,-0123456789";

let allOk = true;
allOk &= run("1 word", "Hello", 16);
allOk &= run("1 sentence", "The quick brown fox jumps over the lazy dog.", 16);
allOk &= run("200 chars", alphabet.repeat(4).slice(0, 200), 16);
allOk &= run("1000 chars", alphabet.repeat(20).slice(0, 1000), 16);
allOk &= run("1000 chars @ 64px", alphabet.repeat(20).slice(0, 1000), 64);
allOk &= run("all glyphs once", alphabet, 16);
allOk &= run("same glyph 500x", "W".repeat(500), 16);

process.exit(allOk ? 0 : 1);
