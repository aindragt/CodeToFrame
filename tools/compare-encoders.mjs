// Bandingkan encoding Rust vs referensi Node pada data yang SAMA.
//
// Ambil capture asli, decode dengan kiwi-schema (Node), encode ulang dengan
// kiwi-schema, lalu bandingkan hasilnya dengan hasil encode Rust (r6a).
// Keduanya berasal dari message yang identik, jadi byte seharusnya sama.

import fs from "node:fs";
import zlib from "node:zlib";
import kiwi from "kiwi-schema";

function raw(p) {
  const html = fs.readFileSync(p, "utf8");
  return Buffer.from(/<!--\(figma\)([\s\S]*?)\(\/figma\)-->/.exec(html)[1].trim(), "base64");
}

function parts(b) {
  const l0 = b.readUInt32LE(12);
  const l1 = b.readUInt32LE(16 + l0);
  return {
    schemaChunk: b.subarray(16, 16 + l0),
    msgChunk: b.subarray(20 + l0, 20 + l0 + l1),
  };
}

const origRaw = raw("spikes/clipboard-dump/out/20261221-004941/HTML_Format.txt");
const rustRaw = raw("spikes/clipboard-dump/rust/r6a-noop.html");

const origParts = parts(origRaw);
const rustParts = parts(rustRaw);

const schema = kiwi.decodeBinarySchema(zlib.inflateRawSync(origParts.schemaChunk));
const compiled = kiwi.compileSchema(schema);

const origMsgBytes = zlib.zstdDecompressSync(origParts.msgChunk);
const rustMsgBytes = zlib.zstdDecompressSync(rustParts.msgChunk);

console.log("message inflated: orig=", origMsgBytes.length, " rust=", rustMsgBytes.length);

// Encode ulang dengan referensi Node, dari hasil decode capture asli.
const msg = compiled.decodeMessage(origMsgBytes);
msg.pasteID = 269453477; // sama dengan yang dipakai r6a
const nodeReencoded = compiled.encodeMessage(msg);
console.log("node re-encode  :", nodeReencoded.length);

function firstDiff(a, b) {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a[i] === b[i]) i++;
  return i;
}

const d1 = firstDiff(nodeReencoded, rustMsgBytes);
console.log();
console.log("=== Node re-encode  vs  Rust encode ===");
console.log("  equal:", Buffer.compare(nodeReencoded, rustMsgBytes) === 0);
if (Buffer.compare(nodeReencoded, rustMsgBytes) !== 0) {
  console.log("  first diff at", d1, "of", nodeReencoded.length, "/", rustMsgBytes.length);
  const from = Math.max(0, d1 - 32);
  console.log("  node:", nodeReencoded.subarray(from, d1 + 32).toString("hex"));
  console.log("  rust:", rustMsgBytes.subarray(from, d1 + 32).toString("hex"));
}

const d2 = firstDiff(origMsgBytes, nodeReencoded);
console.log();
console.log("=== capture asli  vs  Node re-encode (tanpa ganti pasteID) ===");
const msg2 = compiled.decodeMessage(origMsgBytes);
const nodeReencoded2 = compiled.encodeMessage(msg2);
console.log("  equal:", Buffer.compare(origMsgBytes, nodeReencoded2) === 0);
if (Buffer.compare(origMsgBytes, nodeReencoded2) !== 0) {
  const d = firstDiff(origMsgBytes, nodeReencoded2);
  console.log("  first diff at", d, "of", origMsgBytes.length, "/", nodeReencoded2.length);
  const from = Math.max(0, d - 24);
  console.log("  orig:", origMsgBytes.subarray(from, d + 24).toString("hex"));
  console.log("  node:", nodeReencoded2.subarray(from, d + 24).toString("hex"));
}
