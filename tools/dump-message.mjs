// Decode payload clipboard Figma dari dump dir ke JSON yang mudah dibaca.
// Pakai: node tools/dump-message.mjs <dumpDir> [outJson]

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import kiwi from "kiwi-schema";

const [dumpDir, outArg] = process.argv.slice(2);
if (!dumpDir) {
  console.error("usage: node tools/dump-message.mjs <dumpDir> [outJson]");
  process.exit(1);
}

const html = fs.readFileSync(path.join(dumpDir, "HTML_Format.txt"), "utf8");
const b64 = /<!--\(figma\)([\s\S]*?)\(\/figma\)-->/.exec(html)[1].trim();
const raw = Buffer.from(b64, "base64");
const chunk0Len = raw.readUInt32LE(12);
const chunk0 = raw.subarray(16, 16 + chunk0Len);
const chunk1Len = raw.readUInt32LE(16 + chunk0Len);
const chunk1 = raw.subarray(20 + chunk0Len, 20 + chunk0Len + chunk1Len);

const compiled = kiwi.compileSchema(kiwi.decodeBinarySchema(zlib.inflateRawSync(chunk0)));
const message = compiled.decodeMessage(zlib.zstdDecompressSync(chunk1));

const outPath = outArg || path.join(dumpDir, "message.json");
fs.writeFileSync(outPath, JSON.stringify(message, null, 2));
console.log(`ditulis ${outPath}`);

const counts = {};
for (const n of message.nodeChanges || []) counts[n.type] = (counts[n.type] || 0) + 1;
console.log("tipe node:", counts);

const keysOf = (type) => {
  const n = (message.nodeChanges || []).find((x) => x.type === type);
  return n ? Object.keys(n) : null;
};
for (const t of ["DOCUMENT", "CANVAS", "FRAME", "TEXT"]) {
  if (keysOf(t)) console.log(`${t} keys:`, keysOf(t).join(","));
}
