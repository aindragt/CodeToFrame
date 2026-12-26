// Jalankan satu scene lewat WASM, dan kalau trap, baca pesan panic dari slot
// memori yang diisi panic hook sebelum abort.
//
// Pakai: node tools/wasm-one.mjs <scene.json> [wasmPath]

import fs from "node:fs";

const [scenePath, wasmPath = "extension/codeframe_core.wasm"] = process.argv.slice(2);
if (!scenePath) {
  console.error("usage: node tools/wasm-one.mjs <scene.json> [wasmPath]");
  process.exit(1);
}

const bytes = fs.readFileSync(wasmPath);
const { instance } = await WebAssembly.instantiate(bytes, {});
const ex = instance.exports;
ex.cf_init?.();

// Remember where the panic slot lives BEFORE the call: after a trap the instance
// is unusable for calling, but reading linear memory still works.
const slotPtr = ex.cf_panic_slot?.() ?? 0;
const slotLenPtr = ex.cf_panic_slot_len?.() ?? 0;

const input = new TextEncoder().encode(fs.readFileSync(scenePath, "utf8"));
const inPtr = ex.cf_alloc(input.length);
new Uint8Array(ex.memory.buffer, inPtr, input.length).set(input);

let outPtr;
let trapped = null;
try {
  outPtr = ex.cf_build_paste(inPtr, input.length);
} catch (e) {
  trapped = e;
}

function readPanic() {
  if (!slotPtr || !slotLenPtr) return null;
  const view = new DataView(ex.memory.buffer);
  const len = view.getUint32(slotLenPtr, true);
  if (!len) return null;
  return new TextDecoder("utf-8").decode(
    new Uint8Array(ex.memory.buffer, slotPtr, len)
  );
}

if (trapped) {
  console.log("TRAP:", trapped.message);
  const message = readPanic();
  console.log("panic:", message ?? "(slot empty)");
  process.exit(2);
}

ex.cf_free(inPtr, input.length);
if (!outPtr) {
  console.log("null result");
  const message = readPanic();
  if (message) console.log("panic:", message);
  process.exit(2);
}

const len = ex.cf_result_len(outPtr);
const view = new Uint8Array(ex.memory.buffer, outPtr, 5 + len);
const status = view[4];
const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(
  view.subarray(5, 5 + len)
);
ex.cf_free(outPtr, 5 + len);

console.log("status:", status);
console.log("length:", len);
if (status === 0) {
  console.log("marker:", text.includes("<!--(figma)"));
} else {
  console.log("error :", text);
}
