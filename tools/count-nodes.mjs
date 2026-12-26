// Hitung jumlah node dalam payload fig-kiwi pada dokumen clipboard.
//
// Pakai: node tools/count-nodes.mjs <file.html>

import fs from "node:fs";
import zlib from "node:zlib";
import kiwi from "kiwi-schema";

const file = process.argv[2];
try {
  const html = fs.readFileSync(file, "utf8");
  const m = /<!--\(figma\)([\s\S]*?)\(\/figma\)-->/.exec(html);
  if (!m) {
    console.log("NODES=-1");
    process.exit(0);
  }
  const raw = Buffer.from(m[1].trim(), "base64");
  const l0 = raw.readUInt32LE(12);
  const c = kiwi.compileSchema(
    kiwi.decodeBinarySchema(zlib.inflateRawSync(raw.subarray(16, 16 + l0))),
  );
  const l1 = raw.readUInt32LE(16 + l0);
  const msg = c.decodeMessage(
    zlib.zstdDecompressSync(raw.subarray(20 + l0, 20 + l0 + l1)),
  );
  console.log("NODES=" + (msg.nodeChanges?.length ?? 0));
} catch {
  console.log("NODES=-1");
}
