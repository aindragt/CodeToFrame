// Persempit penyebab panic pada scene rect.
//
// Pola awal: frame dengan SATU anak rect panic, frame dengan text+rect berhasil.
// Skrip ini menguji kombinasi jumlah dan jenis anak untuk menemukan pemicunya.
//
// Pakai: node tools/bisect-rect.mjs [wasmPath]

import fs from "node:fs";

const WASM = process.argv[2] ?? "extension/codeframe_core.wasm";
const bytes = fs.readFileSync(WASM);
const { instance } = await WebAssembly.instantiate(bytes, {});
const { memory, cf_alloc, cf_build_paste, cf_free, cf_result_len } = instance.exports;

function build(scene) {
  const input = new TextEncoder().encode(JSON.stringify(scene));
  const inPtr = cf_alloc(input.length);
  new Uint8Array(memory.buffer, inPtr, input.length).set(input);
  let outPtr;
  try {
    outPtr = cf_build_paste(inPtr, input.length);
  } finally {
    cf_free(inPtr, input.length);
  }
  if (!outPtr) throw new Error("null result");
  const len = cf_result_len(outPtr);
  const view = new Uint8Array(memory.buffer, outPtr, 5 + len);
  const status = view[4];
  const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(
    view.subarray(5, 5 + len)
  );
  cf_free(outPtr, 5 + len);
  if (status !== 0) throw new Error(text);
  return text;
}

function frame(children, size = [50, 50]) {
  return {
    name: "A",
    elements: [
      {
        frame: {
          name: "A",
          width: size[0],
          height: size[1],
          x: 0,
          y: 0,
          fill: "#ffffff",
          children,
        },
      },
    ],
  };
}

const text = (n) => ({ text: { characters: n, x: 0, y: 0, size: 16, fill: "#000000" } });
const rect = (name) => ({ rect: { name, width: 10, height: 10, x: 0, y: 0 } });

const cases = [
  ["frame no children", frame([])],
  ["frame 1 rect", frame([rect("R1")])],
  ["frame 2 rects", frame([rect("R1"), rect("R2")])],
  ["frame 1 text", frame([text("T1")])],
  ["frame 1 text + 1 rect", frame([text("T1"), rect("R1")])],
  ["frame 1 rect + 1 text", frame([rect("R1"), text("T1")])],
  ["frame 3 rects", frame([rect("R1"), rect("R2"), rect("R3")])],
  ["frame 1 rect (big frame)", frame([rect("R1")], [480, 260])],
];

for (const [label, scene] of cases) {
  try {
    const html = build(scene);
    console.log(`ok     ${label}  (${html.length} chars)`);
  } catch (e) {
    console.log(`PANIC  ${label}  (${e.message.slice(0, 50)})`);
  }
}
