// Nilai hasil satu putaran uji paste: apakah marker ada di payload yang
// tersalin balik dari Figma?
//
// Pakai: node tools/round-verdict.mjs <copy.html> <marker>

import fs from "node:fs";
import zlib from "node:zlib";
import kiwi from "kiwi-schema";

const [file, marker] = process.argv.slice(2);
if (!file) {
  console.log("usage: node tools/round-verdict.mjs <copy.html> <marker>");
  process.exit(2);
}

function decode(p) {
  const html = fs.readFileSync(p, "utf8");
  const m = /<!--\(figma\)([\s\S]*?)\(\/figma\)-->/.exec(html);
  if (!m) return null;
  const raw = Buffer.from(m[1].trim(), "base64");
  const schemaLen = raw.readUInt32LE(12);
  const schema = kiwi.decodeBinarySchema(zlib.inflateRawSync(raw.subarray(16, 16 + schemaLen)));
  const c = kiwi.compileSchema(schema);
  const msgLen = raw.readUInt32LE(16 + schemaLen);
  const msg = c.decodeMessage(
    zlib.zstdDecompressSync(raw.subarray(20 + schemaLen, 20 + schemaLen + msgLen)),
  );
  return msg;
}

let msg;
try {
  msg = decode(file);
} catch (e) {
  console.log("RESULT=ERROR");
  console.log("DETAIL=" + String(e.message).slice(0, 200));
  process.exit(0);
}

if (!msg) {
  console.log("RESULT=NO_PAYLOAD");
  process.exit(0);
}

const nodes = msg.nodeChanges || [];
const names = nodes.map((n) => String(n.name ?? ""));
const found = marker ? names.some((n) => n.includes(marker)) : false;

console.log("RESULT=" + (found ? "PASS" : "FAIL"));
console.log("MARKER=" + (marker ?? ""));
console.log("NODES=" + nodes.length);
console.log("BLOBS=" + (msg.blobs || []).length);
console.log("ROOT=" + names.slice(0, 4).join(" | "));
if (found) {
  const hit = nodes.filter((n) => String(n.name ?? "").includes(marker));
  console.log("HIT=" + hit.map((n) => `${n.guid?.sessionID}:${n.guid?.localID} ${n.type} ${n.name}`).join(" ;; "));
}
