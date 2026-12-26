// Jalankan scene JSON melalui WASM yang ada di folder extension.
//
// Dipakai untuk memisahkan "WASM-nya salah" dari "pemanggilnya (JS) salah":
// kalau skrip ini juga panic, bug-nya ada di Rust. Kalau tidak, bug-nya di ABI
// pemanggil.
//
// Pakai: node tools/wasm-build-scene.mjs <scene.json> [out.html]

import fs from "node:fs";

const WASM = "extension/codeframe_core.wasm";

const [, , scenePath, outPath] = process.argv;
if (!scenePath) {
  console.error("usage: node tools/wasm-build-scene.mjs <scene.json> [out.html]");
  process.exit(1);
}

const sceneText = fs.readFileSync(scenePath, "utf8");
const bytes = fs.readFileSync(WASM);
const { instance } = await WebAssembly.instantiate(bytes, {});
const { memory, cf_alloc, cf_build_paste, cf_free, cf_result_len } = instance.exports;

const input = new TextEncoder().encode(sceneText);
const inPtr = cf_alloc(input.length);
new Uint8Array(memory.buffer, inPtr, input.length).set(input);

const outPtr = cf_build_paste(inPtr, input.length);
cf_free(inPtr, input.length);
if (!outPtr) {
  console.error("cf_build_paste returned null");
  process.exit(1);
}

const len = cf_result_len(outPtr);
const view = new Uint8Array(memory.buffer, outPtr, 5 + len);
const status = view[4];
const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(
  view.subarray(5, 5 + len)
);
cf_free(outPtr, 5 + len);

if (status !== 0) {
  console.error("build failed:", text);
  process.exit(1);
}

console.log("html           :", text.length, "chars");
console.log("has marker     :", text.includes("<!--(figma)"));

if (outPath) {
  fs.writeFileSync(outPath, text);
  console.log("wrote          :", outPath);
}
