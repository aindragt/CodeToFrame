// Tampilkan field paste-related dari payload hasil copy Figma.
//
// Pakai: node tools/paste-fields.mjs <copy.html>

import fs from "node:fs";
import zlib from "node:zlib";
import kiwi from "kiwi-schema";

const file = process.argv[2];
const html = fs.readFileSync(file, "utf8");
const raw = Buffer.from(/<!--\(figma\)([\s\S]*?)\(\/figma\)-->/.exec(html)[1].trim(), "base64");
const l0 = raw.readUInt32LE(12);
const c = kiwi.compileSchema(kiwi.decodeBinarySchema(zlib.inflateRawSync(raw.subarray(16, 16 + l0))));
const l1 = raw.readUInt32LE(16 + l0);
const m = c.decodeMessage(zlib.zstdDecompressSync(raw.subarray(20 + l0, 20 + l0 + l1)));

console.log("top-level fields:", Object.keys(m).join(", "));
console.log("pasteOffset     :", JSON.stringify(m.pasteOffset));
console.log("pastePageId     :", JSON.stringify(m.pastePageId));
console.log("pasteIsPartiallyOutsideEnclosingFrame:", m.pasteIsPartiallyOutsideEnclosingFrame);
console.log("nodeChangeOrder :", JSON.stringify(m.nodeChangeOrder)?.slice(0, 200));
console.log();
for (const n of m.nodeChanges ?? []) {
  const t = n.transform;
  const pos = t ? `m02=${t.m02} m12=${t.m12}` : "(no transform)";
  console.log(" ", String(n.type).padEnd(18), JSON.stringify(n.name).padEnd(20), pos);
}
