// Cetak definisi schema kiwi yang relevan dari dump clipboard.
// Pakai: node tools/inspect-schema.mjs <dumpDir> [Name ...]

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import kiwi from "kiwi-schema";

const [dumpDir, ...names] = process.argv.slice(2);
const html = fs.readFileSync(path.join(dumpDir, "HTML_Format.txt"), "utf8");
const b64 = /<!--\(figma\)([\s\S]*?)\(\/figma\)-->/.exec(html)[1].trim();
const raw = Buffer.from(b64, "base64");
const l0 = raw.readUInt32LE(12);
const schema = kiwi.decodeBinarySchema(zlib.inflateRawSync(raw.subarray(16, 16 + l0)));

const want = names.length ? names : ["Message", "NodeChange", "ParentIndex", "NodeChangeOrder", "GUID"];
for (const name of want) {
  const def = schema.definitions.find((d) => d.name === name);
  if (!def) {
    console.log(`=== ${name}: TIDAK ADA ===`);
    continue;
  }
  console.log(`=== ${name} kind=${def.kind} ===`);
  if (def.fields) {
    for (const f of def.fields) {
      console.log(`  ${f.name}: type=${f.type} array=${f.isArray} value=${f.value}`);
    }
  }
  if (def.values) console.log("  values:", def.values.join(","));
}
