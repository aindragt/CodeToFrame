// Bikin dua varian untuk membuktikan apakah struktur zstd frame yang menentukan:
//
//   A) payload asli utuh, hanya chunk schema diganti hasil Rust
//      -> pesan tetap byte-identik dengan Figma (zstd frame Figma)
//   B) payload asli utuh, hanya chunk pesan ZSTD-nya di-decode lalu di-encode
//      ulang oleh Node (zlib.zstdCompressSync bila tersedia, kalau tidak dilewati)
//
// Pakai: node tools/prove-zstd.mjs <orig.html> <ours.html> <outDir>

import fs from "node:fs";
import zlib from "node:zlib";

const [origFile, oursFile, outDir] = process.argv.slice(2);

function parse(p) {
  const html = fs.readFileSync(p, "utf8");
  const raw = Buffer.from(/<!--\(figma\)([\s\S]*?)\(\/figma\)-->/.exec(html)[1].trim(), "base64");
  const l0 = raw.readUInt32LE(12);
  return {
    version: raw.readUInt32LE(8),
    schemaChunk: raw.subarray(16, 16 + l0),
    msgChunk: raw.subarray(20 + l0, 20 + l0 + raw.readUInt32LE(16 + l0)),
  };
}

function splice(version, schemaChunk, msgChunk) {
  const head = Buffer.alloc(16);
  Buffer.from("fig-kiwi").copy(head, 0);
  head.writeUInt32LE(version, 8);
  head.writeUInt32LE(schemaChunk.length, 12);
  const len = Buffer.alloc(4);
  len.writeUInt32LE(msgChunk.length, 0);
  return Buffer.concat([head, schemaChunk, len, msgChunk]);
}

const orig = parse(origFile);
const ours = parse(oursFile);

// A) schema Rust + pesan asli (zstd frame Figma)
const a = splice(orig.version, ours.schemaChunk, orig.msgChunk);
fs.writeFileSync(`${outDir}/proveA-ourscheam-origmsg.bin`, a);
console.log("A) schema=ours, msg=orig ->", a.length, "bytes");

// B) schema asli + pesan asli di-encode ulang Node (kalau zstdCompressSync ada)
const inflated = zlib.zstdDecompressSync(orig.msgChunk);
if (typeof zlib.zstdCompressSync === "function") {
  const recompressed = zlib.zstdCompressSync(inflated);
  fs.writeFileSync(`${outDir}/proveB-nodezstd.bin`, splice(orig.version, orig.schemaChunk, recompressed));
  console.log("B) node zstd recompress      ->", recompressed.length, "bytes (orig", orig.msgChunk.length, ")");
  console.log("   fhd byte node:", "0x" + recompressed[4].toString(16));
} else {
  console.log("B) zlib.zstdCompressSync tidak tersedia di Node ini, dilewati");
}

console.log("orig msg fhd byte:", "0x" + orig.msgChunk[4].toString(16));
console.log("ours msg fhd byte:", "0x" + ours.msgChunk[4].toString(16));
