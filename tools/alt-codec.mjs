// Uji codec alternatif untuk message chunk, supaya build WASM tidak butuh C compiler.
//
// Dua kandidat:
//   raw      zstd frame single-segment dengan RAW block (tanpa kompresi, tapi
//            frame-nya bentuk yang sama dengan yang Figma tulis)
//   deflate  raw deflate (flate2 rust_backend jalan di wasm)
//
// Keduanya diuji dengan harness paste yang sama seperti zstd terbukti.
//
// Pakai: node tools/alt-codec.mjs <in.html> <out.html> raw|deflate

import fs from "node:fs";
import zlib from "node:zlib";

const [inFile, outFile, mode] = process.argv.slice(2);

function splitPayload(html) {
  const raw = Buffer.from(/<!--\(figma\)([\s\S]*?)\(\/figma\)-->/.exec(html)[1].trim(), "base64");
  const version = raw.readUInt32LE(8);
  const l0 = raw.readUInt32LE(12);
  const schemaChunk = raw.subarray(16, 16 + l0);
  const l1 = raw.readUInt32LE(16 + l0);
  const msgChunk = raw.subarray(20 + l0, 20 + l0 + l1);
  return { version, schemaChunk, msgChunk };
}

// --- zstd frame dengan raw block ---------------------------------------------

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const MAX_BLOCK = 128 * 1024; // Zstandard_Block_Maximum_Size

function zstdRawFrame(data) {
  const parts = [ZSTD_MAGIC];

  // Frame header: single-segment, no checksum, no dict id.
  // Frame_Content_Size_flag picks the width of the size field.
  let fcsFlag;
  let fcsBytes;
  if (data.length < 256) {
    fcsFlag = 0;
    fcsBytes = Buffer.alloc(1);
    fcsBytes.writeUInt8(data.length, 0);
  } else if (data.length < 65536 + 256) {
    fcsFlag = 1;
    fcsBytes = Buffer.alloc(2);
    fcsBytes.writeUInt16LE(data.length - 256, 0);
  } else {
    fcsFlag = 2;
    fcsBytes = Buffer.alloc(4);
    fcsBytes.writeUInt32LE(data.length, 0);
  }
  // single_segment = 1 (bit 5), fcs flag in bits 6-7
  parts.push(Buffer.from([(fcsFlag << 6) | 0b0010_0000]));
  parts.push(fcsBytes);

  // Blocks. Bit 0 of the 3-byte header = last block, bits 1-2 = type (0 = raw).
  let at = 0;
  do {
    const size = Math.min(MAX_BLOCK, data.length - at);
    const last = at + size >= data.length ? 1 : 0;
    const header = (last | (0 << 1) | (size << 3)) >>> 0;
    const h = Buffer.alloc(3);
    h.writeUIntLE(header, 0, 3);
    parts.push(h);
    parts.push(data.subarray(at, at + size));
    at += size;
  } while (at < data.length);

  return Buffer.concat(parts);
}

// --- rakit ulang --------------------------------------------------------------

function splice(version, schemaChunk, msgChunk) {
  const head = Buffer.alloc(16);
  Buffer.from("fig-kiwi").copy(head, 0);
  head.writeUInt32LE(version, 8);
  head.writeUInt32LE(schemaChunk.length, 12);
  const len = Buffer.alloc(4);
  len.writeUInt32LE(msgChunk.length, 0);
  return Buffer.concat([head, schemaChunk, len, msgChunk]);
}

const html = fs.readFileSync(inFile, "utf8");
const { version, schemaChunk, msgChunk } = splitPayload(html);
const inflated = zlib.zstdDecompressSync(msgChunk);

let newChunk;
if (mode === "raw") {
  newChunk = zstdRawFrame(inflated);
} else if (mode === "deflate") {
  newChunk = zlib.deflateRawSync(inflated);
} else {
  throw new Error("mode must be raw or deflate");
}

// Sanity: the alternative chunk has to inflate back to the same bytes.
const check =
  mode === "raw" ? zlib.zstdDecompressSync(newChunk) : zlib.inflateRawSync(newChunk);
if (Buffer.compare(check, inflated) !== 0) {
  throw new Error("codec round trip mismatch");
}

const payload = splice(version, schemaChunk, newChunk);
const b64 = payload.toString("base64");

const out = html.replace(
  /<!--\(figma\)[\s\S]*?\(\/figma\)-->/,
  `<!--(figma)${b64}(/figma)-->`
);

// The CF_HTML header offsets and fallback text must match the new length.
const bom = out.startsWith("\uFEFF") ? 3 : 0;
const bytes = Buffer.byteLength(out, "utf8");
const startFragment = Number(/StartFragment:(\d{10})/.exec(out)[1]);
const endFragment =
  startFragment + out.slice(startFragment + bom).indexOf("<!--EndFragment-->");

const fixed = out
  .replace(/EndHTML:\d{10}/, "EndHTML:" + String(bytes - bom).padStart(10, "0"))
  .replace(/EndFragment:\d{10}/, "EndFragment:" + String(endFragment).padStart(10, "0"));

fs.writeFileSync(outFile, fixed);

console.log("wrote", outFile);
console.log("  mode           :", mode);
console.log("  inflated msg   :", inflated.length, "bytes");
console.log("  msg chunk      :", newChunk.length, "bytes");
console.log("  frame fhd byte :", "0x" + newChunk[4].toString(16));
console.log("  round trip ok  : true");
