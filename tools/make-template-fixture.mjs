// Bekukan artefak dari satu capture Figma menjadi fixture biner untuk crate Rust:
//   - schema.chunk : chunk skema ter-deflate, apa adanya dari payload
//   - template.msg : pesan kiwi minimal (DOCUMENT, CANVAS, FRAME, TEXT, ROUNDED_RECTANGLE, VECTOR)
//
// Builder scene di Rust meng-clone node dari template ini (sama seperti v19), jadi
// tidak butuh file dump saat runtime.
//
// Pakai: node tools/make-template-fixture.mjs <clipboard.html> <outDir>

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import kiwi from "kiwi-schema";

const [htmlPath, outDir] = process.argv.slice(2);
if (!htmlPath || !outDir) {
  console.error("usage: node tools/make-template-fixture.mjs <clipboard.html> <outDir>");
  process.exit(1);
}

const html = fs.readFileSync(htmlPath, "utf8");
const b64 = /<!--\(figma\)([\s\S]*?)\(\/figma\)-->/.exec(html)[1].trim();
const raw = Buffer.from(b64, "base64");
const version = raw.readUInt32LE(8);
const l0 = raw.readUInt32LE(12);
const schemaChunk = raw.subarray(16, 16 + l0);
const l1 = raw.readUInt32LE(16 + l0);
const msgChunk = raw.subarray(20 + l0, 20 + l0 + l1);

const schema = kiwi.decodeBinarySchema(zlib.inflateRawSync(schemaChunk));
const compiled = kiwi.compileSchema(schema);
const message = compiled.decodeMessage(zlib.zstdDecompressSync(msgChunk));

const pick = (type, name) => {
  const node = message.nodeChanges.find((n) => n.type === type && (!name || n.name === name));
  if (!node) throw new Error(`node ${type} ${name ?? ""} tidak ada di capture`);
  return node;
};

const templates = [
  pick("DOCUMENT"),
  pick("CANVAS"),
  pick("FRAME"),
  pick("FRAME", "Login Page"),
  pick("TEXT"),
  pick("ROUNDED_RECTANGLE"),
];
try {
  templates.push(pick("VECTOR"));
} catch {}
try {
  templates.push(pick("ELLIPSE"));
} catch {}

const minimal = {
  ...message,
  sessionID: 0,
  pasteID: 1,
  pasteFileKey: "",
  pastePageId: { sessionID: 0, localID: 1 },
  nodeChanges: templates,
  blobs: [],
};
for (const key of ["pasteAssetType", "publishedAssetGuids", "clipboardSelectionRegions"]) {
  delete minimal[key];
}

const msgBytes = Buffer.from(compiled.encodeMessage(minimal));

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, "schema.chunk"), schemaChunk);
fs.writeFileSync(path.join(outDir, "template.msg"), msgBytes);
fs.writeFileSync(
  path.join(outDir, "template.json"),
  JSON.stringify(
    {
      version,
      schema_definitions: schema.definitions.length,
      schema_chunk_bytes: schemaChunk.length,
      template_message_bytes: msgBytes.length,
      node_types: templates.map((t) => t.type),
      source: path.basename(htmlPath),
    },
    null,
    2,
  ) + "\n",
);

console.log(`version=${version} schema_chunk=${schemaChunk.length}B template=${msgBytes.length}B`);
console.log(`node template: ${templates.map((t) => t.type).join(", ")}`);
