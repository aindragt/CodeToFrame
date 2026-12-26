// Bandingkan dua chunk pesan fig-kiwi: hasil dekompresi dan struktur zstd-nya.
//
// Pakai: node tools/msg-diff.mjs <a.html> <b.html>

import fs from "node:fs";
import zlib from "node:zlib";
import kiwi from "kiwi-schema";

function load(p) {
  const html = fs.readFileSync(p, "utf8");
  const m = /<!--\(figma\)([\s\S]*?)\(\/figma\)-->/.exec(html);
  const raw = Buffer.from(m[1].trim(), "base64");
  const l0 = raw.readUInt32LE(12);
  const schemaChunk = raw.subarray(16, 16 + l0);
  const l1 = raw.readUInt32LE(16 + l0);
  const msgChunk = raw.subarray(20 + l0, 20 + l0 + l1);
  const inflated = zlib.zstdDecompressSync(msgChunk);
  return { raw, schemaChunk, msgChunk, inflated };
}

const [aFile, bFile] = process.argv.slice(2);
const A = load(aFile);
const B = load(bFile);

console.log("A:", aFile);
console.log("B:", bFile);
console.log();
console.log("msg chunk bytes  A:", A.msgChunk.length, " B:", B.msgChunk.length);
console.log("msg inflated     A:", A.inflated.length, " B:", B.inflated.length);
console.log("inflated identical:", Buffer.compare(A.inflated, B.inflated) === 0);
console.log();

// header zstd: magic 28 b5 2f fd, lalu frame header descriptor
function describe(buf, tag) {
  const magic = buf.readUInt32LE(0).toString(16);
  const fhd = buf[4];
  const fcsFlag = fhd >> 6;
  const singleSegment = (fhd >> 5) & 1;
  const checksum = (fhd >> 2) & 1;
  const dictIdFlag = fhd & 3;
  console.log(`${tag} zstd frame:`);
  console.log(`   magic        : ${magic}`);
  console.log(`   fhd byte     : 0x${fhd.toString(16)} (${fhd.toString(2).padStart(8, "0")})`);
  console.log(`   fcs flag     : ${fcsFlag}`);
  console.log(`   singleSegment: ${singleSegment}`);
  console.log(`   checksum     : ${checksum}`);
  console.log(`   dictID flag  : ${dictIdFlag}`);
  console.log(`   bytes[4..16] : ${buf.subarray(4, 16).toString("hex")}`);
}
describe(A.msgChunk, "A");
describe(B.msgChunk, "B");
console.log();

if (Buffer.compare(A.inflated, B.inflated) !== 0) {
  let i = 0;
  const n = Math.min(A.inflated.length, B.inflated.length);
  while (i < n && A.inflated[i] === B.inflated[i]) i++;
  console.log("first inflated diff at byte", i);
  console.log("  A:", A.inflated.subarray(Math.max(0, i - 16), i + 32).toString("hex"));
  console.log("  B:", B.inflated.subarray(Math.max(0, i - 16), i + 32).toString("hex"));
}
