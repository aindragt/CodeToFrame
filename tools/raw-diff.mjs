// Bandingkan payload mentah (setelah decode base64) byte per byte, termasuk
// chunk yang dikompresi. Dipakai untuk menemukan beda yang tidak terlihat di
// level pesan hasil decode.
//
// Pakai: node tools/raw-diff.mjs <a.html> <b.html>

import fs from "node:fs";

function raw(p) {
  const html = fs.readFileSync(p, "utf8");
  const m = /<!--\(figma\)([\s\S]*?)\(\/figma\)-->/.exec(html);
  return Buffer.from(m[1].trim(), "base64");
}

const [aFile, bFile] = process.argv.slice(2);
const a = raw(aFile);
const b = raw(bFile);

console.log("A:", aFile, "payload bytes:", a.length);
console.log("B:", bFile, "payload bytes:", b.length);
console.log();

const vA = a.readUInt32LE(8);
const vB = b.readUInt32LE(8);
const l0A = a.readUInt32LE(12);
const l0B = b.readUInt32LE(12);
const l1A = a.readUInt32LE(16 + l0A);
const l1B = b.readUInt32LE(16 + l0B);

console.log("version      A:", vA, " B:", vB, vA === vB ? "" : "  <-- DIFFERS");
console.log("schema len   A:", l0A, " B:", l0B, l0A === l0B ? "" : "  <-- DIFFERS");
console.log("msg len      A:", l1A, " B:", l1B, l1A === l1B ? "" : "  <-- DIFFERS");
console.log("total calc   A:", 16 + l0A + 4 + l1A, " B:", 16 + l0B + 4 + l1B);
console.log("actual       A:", a.length, " B:", b.length);
console.log();

const schemaA = a.subarray(16, 16 + l0A);
const schemaB = b.subarray(16, 16 + l0B);
console.log("schema chunk identical:", Buffer.compare(schemaA, schemaB) === 0);
if (Buffer.compare(schemaA, schemaB) !== 0) {
  console.log("  first 24 bytes A:", schemaA.subarray(0, 24).toString("hex"));
  console.log("  first 24 bytes B:", schemaB.subarray(0, 24).toString("hex"));
  console.log("  last  12 bytes A:", schemaA.subarray(-12).toString("hex"));
  console.log("  last  12 bytes B:", schemaB.subarray(-12).toString("hex"));
}

const msgA = a.subarray(20 + l0A, 20 + l0A + l1A);
const msgB = b.subarray(20 + l0B, 20 + l0B + l1B);
console.log();
console.log("msg chunk identical:", Buffer.compare(msgA, msgB) === 0);
console.log("  first 16 A:", msgA.subarray(0, 16).toString("hex"));
console.log("  first 16 B:", msgB.subarray(0, 16).toString("hex"));
console.log("  last  8 A:", msgA.subarray(-8).toString("hex"));
console.log("  last  8 B:", msgB.subarray(-8).toString("hex"));
