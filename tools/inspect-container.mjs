// Bandingkan struktur container fig-kiwi: header, chunk schema, chunk message.
//
// Pakai: node tools/inspect-container.mjs <a.html> [b.html ...]

import fs from "node:fs";
import zlib from "node:zlib";

const files = process.argv.slice(2);
for (const f of files) {
  const html = fs.readFileSync(f, "utf8");
  const m = /<!--\(figma\)([\s\S]*?)\(\/figma\)-->/.exec(html);
  if (!m) {
    console.log(f, "-> no (figma) marker");
    continue;
  }
  const b = Buffer.from(m[1].trim(), "base64");
  const magic = b.subarray(0, 8).toString("hex");
  const ver = b.readUInt32LE(8);
  const l0 = b.readUInt32LE(12);
  const schemaChunk = b.subarray(16, 16 + l0);
  const l1 = b.readUInt32LE(16 + l0);
  const msgChunk = b.subarray(20 + l0, 20 + l0 + l1);

  let schemaInflated = -1;
  let msgInflated = -1;
  let msgMethod = "?";
  try {
    schemaInflated = zlib.inflateRawSync(schemaChunk).length;
  } catch {}

  try {
    msgInflated = zlib.zstdDecompressSync(msgChunk).length;
    msgMethod = "zstd";
  } catch {
    try {
      msgInflated = zlib.inflateRawSync(msgChunk).length;
      msgMethod = "deflate";
    } catch {
      msgMethod = "unknown";
    }
  }

  console.log("==== " + f);
  console.log("  html len       :", html.length);
  console.log("  payload bytes  :", b.length, " (16 + l0 + 4 + l1 =", 16 + l0 + 4 + l1, ")");
  console.log("  magic          :", magic, magic === "6669672d6b697769" ? "(fig-kiwi)" : "(NOT fig-kiwi)");
  console.log("  version        :", ver);
  console.log("  schema chunk   :", l0, "->", schemaInflated, "inflated");
  console.log("  message chunk  :", l1, "->", msgInflated, "inflated via", msgMethod);
  console.log("  message first4 :", msgChunk.subarray(0, 4).toString("hex"));
  console.log();
}
