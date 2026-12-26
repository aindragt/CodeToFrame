// Uji setiap case di PROSES BARU.
//
// Instance wasm yang sudah kena trap tidak bisa dipercaya lagi: alokatornya
// mungkin tertinggal di tengah operasi, jadi hasil pemanggilan berikutnya di
// instance yang sama tidak mencerminkan apa pun. Skrip ini memisahkan tiap case
// supaya sinyalnya bersih.
//
// Pakai: node tools/bisect-fresh.mjs [wasmPath]

import fs from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";

const WASM = process.argv[2] ?? "extension/codeframe_core.wasm";
const dir = "spikes/clipboard-dump/rust/bisect";
fs.mkdirSync(dir, { recursive: true });

const frame = (children, w = 50, h = 50) => ({
  name: "A",
  elements: [
    {
      frame: { name: "A", width: w, height: h, x: 0, y: 0, fill: "#ffffff", children },
    },
  ],
});

const text = (s) => ({ text: { characters: s, x: 0, y: 0, size: 16, fill: "#000000" } });
const rect = (n) => ({ rect: { name: n, width: 10, height: 10, x: 0, y: 0 } });

const cases = [
  ["no children", frame([])],
  ["1 rect", frame([rect("R1")])],
  ["2 rects", frame([rect("R1"), rect("R2")])],
  ["1 text", frame([text("T1")])],
  ["text+rect", frame([text("T1"), rect("R1")])],
  ["empty text", frame([text("")])],
];

for (const [label, scene] of cases) {
  const file = path.join(dir, label.replace(/\W+/g, "-") + ".json");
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
  const trap = /TRAP: (.*)/.exec(out)?.[1];
  const error = /error : (.*)/.exec(out)?.[1];

  if (trap) {
    console.log(`TRAP   ${label.padEnd(12)} ${trap.slice(0, 70)}`);
  } else if (status === "0") {
    console.log(`ok     ${label.padEnd(12)} marker=${marker}`);
  } else {
    console.log(`ERR    ${label.padEnd(12)} ${(error ?? "").slice(0, 70)}`);
  }
}
