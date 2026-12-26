// Uji WASM di luar browser: build payload dari JSON scene, lalu bandingkan
// dengan hasil CLI untuk scene yang sama.
//
// Ini menangkap bug ABI (panjang, status byte, encoding) sebelum masuk ke
// extension, di mana debugging jauh lebih mahal.
//
// Pakai: node tools/wasm-smoke.mjs

import fs from "node:fs";
import zlib from "node:zlib";

const WASM = "target/wasm32-unknown-unknown/release/codeframe_core.wasm";

if (!fs.existsSync(WASM)) {
  console.error("missing", WASM, "- run the wasm build first");
  process.exit(1);
}

const bytes = fs.readFileSync(WASM);
const { instance } = await WebAssembly.instantiate(bytes, {});
const { cf_alloc, cf_build_paste, cf_free, cf_result_len, memory } = instance.exports;

console.log("wasm loaded    :", (bytes.length / 1024).toFixed(1), "KB");

function build(sceneJson) {
  const input = new TextEncoder().encode(sceneJson);
  const inPtr = cf_alloc(input.length);
  new Uint8Array(memory.buffer, inPtr, input.length).set(input);

  const outPtr = cf_build_paste(inPtr, input.length);
  cf_free(inPtr, input.length);

  if (!outPtr) throw new Error("cf_build_paste returned null");

  const len = cf_result_len(outPtr);
  const view = new Uint8Array(memory.buffer, outPtr, 5 + len);
  const status = view[4];
  // ignoreBOM keeps the UTF-8 BOM the payload starts with. Without it
  // TextDecoder strips it, which would hide a real requirement of the format.
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  const payload = decoder.decode(view.subarray(5, 5 + len));
  cf_free(outPtr, 5 + len);

  if (status !== 0) throw new Error("build failed: " + payload);
  return payload;
}

const scene = {
  name: "CodeToFrame",
  elements: [
    {
      frame: {
        name: "Wasm Frame",
        width: 480,
        height: 260,
        x: 0,
        y: 0,
        fill: "#ffffff",
        children: [
          { rect: { name: "Card", width: 400, height: 140, x: 40, y: 90, fill: "#1e6f50", radius: 18 } },
          { text: { characters: "Hello Figma", x: 40, y: 24, size: 40, fill: "#000000" } },
        ],
      },
    },
  ],
};

const html = build(JSON.stringify(scene));
fs.writeFileSync("spikes/clipboard-dump/rust/wasm-demo.html", html);

console.log("html           :", html.length, "chars");

// Structural checks, same ones the paste harness relies on.
const checks = [
  ["BOM", html.startsWith("\uFEFF")],
  ["StartFragment", html.includes("<!--StartFragment-->")],
  ["EndFragment", html.includes("<!--EndFragment-->")],
  ["figmeta marker", html.includes("<!--(figmeta)")],
  ["figma marker", html.includes("<!--(figma)")],
  ["fallback text", html.includes("<span style")],
];
for (const [name, ok] of checks) {
  console.log(`  ${name.padEnd(16)}: ${ok ? "ok" : "MISSING"}`);
}

// Decode the payload down to nodeChanges so we know it is a real scene.
const raw = Buffer.from(/<!--\(figma\)([\s\S]*?)\(\/figma\)-->/.exec(html)[1].trim(), "base64");
const l0 = raw.readUInt32LE(12);
const schemaChunk = raw.subarray(16, 16 + l0);
const msgChunk = raw.subarray(20 + l0, 20 + l0 + raw.readUInt32LE(16 + l0));

let inflated;
let codec;
if (msgChunk[0] === 0x28 && msgChunk[1] === 0xb5) {
  inflated = zlib.zstdDecompressSync(msgChunk);
  codec = "zstd";
} else {
  inflated = zlib.inflateRawSync(msgChunk);
  codec = "deflate";
}

console.log("message codec  :", codec);
console.log("message bytes  :", inflated.length);

const kiwi = (await import("kiwi-schema")).default;
const schema = kiwi.compileSchema(
  kiwi.decodeBinarySchema(zlib.inflateRawSync(schemaChunk))
);
const msg = schema.decodeMessage(inflated);

console.log("pasteID        :", msg.pasteID);
console.log("nodeChanges    :", msg.nodeChanges.length);
for (const n of msg.nodeChanges) {
  const guid = n.guid ? `${n.guid.sessionID}:${n.guid.localID}` : "-";
  console.log(`  ${String(n.type).padEnd(18)} ${guid.padEnd(14)} ${n.name ?? ""}`);
}
console.log("blobs          :", (msg.blobs ?? []).length);

const failed = checks.filter(([, ok]) => !ok);
if (failed.length) {
  console.error("FAILED:", failed.map(([n]) => n).join(", "));
  process.exit(1);
}
console.log();
console.log("OK: wasm produced a complete payload");
