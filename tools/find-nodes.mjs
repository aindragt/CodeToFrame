// Cari node tertentu di dalam payload fig-kiwi hasil Ctrl+C dari Figma.
//
// Pakai: node tools/find-nodes.mjs <clipboard.html> [substring-nama]

import fs from "node:fs";
import zlib from "node:zlib";
import kiwi from "kiwi-schema";

const [file, needle = ""] = process.argv.slice(2);
const html = fs.readFileSync(file, "utf8");
const raw = Buffer.from(/<!--\(figma\)([\s\S]*?)\(\/figma\)-->/.exec(html)[1].trim(), "base64");

const schemaLen = raw.readUInt32LE(12);
const schema = kiwi.decodeBinarySchema(zlib.inflateRawSync(raw.subarray(16, 16 + schemaLen)));
const compiled = kiwi.compileSchema(schema);
const msgLen = raw.readUInt32LE(16 + schemaLen);
const msg = compiled.decodeMessage(
  zlib.zstdDecompressSync(raw.subarray(20 + schemaLen, 20 + schemaLen + msgLen)),
);

const nodes = msg.nodeChanges || [];
console.log("total nodes:", nodes.length, " blobs:", (msg.blobs || []).length);
console.log("pasteID:", msg.pasteID, " fileKey:", JSON.stringify(msg.pasteFileKey));
console.log();

const roots = nodes.filter((n) => !n.parentIndex);
console.log("root nodes:", roots.length);

const hits = needle ? nodes.filter((n) => String(n.name || "").includes(needle)) : [];
if (needle) {
  console.log(`nodes whose name contains ${JSON.stringify(needle)}:`, hits.length);
  for (const n of hits) {
    console.log(
      "  ",
      String(n.type).padEnd(18),
      JSON.stringify(n.name),
      `${n.guid?.sessionID}:${n.guid?.localID}`,
      n.size ? `${n.size.x}x${n.size.y}` : "",
    );
  }
}

console.log();
console.log("names (first 60, with session):");
for (const n of nodes.slice(0, 60)) {
  const g = n.guid ? `${n.guid.sessionID}:${n.guid.localID}` : "-";
  console.log("  ", g.padEnd(14), String(n.type).padEnd(18), JSON.stringify(n.name));
}
