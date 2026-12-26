// Bandingkan dua payload fig-kiwi secara mendalam: schema, chunk encoding,
// urutan field, dan setiap field pada setiap node.
//
// Pakai: node tools/deep-diff.mjs <a.html> <b.html>

import fs from "node:fs";
import zlib from "node:zlib";
import kiwi from "kiwi-schema";

function load(p) {
  const html = fs.readFileSync(p, "utf8");
  const raw = Buffer.from(/<!--\(figma\)([\s\S]*?)\(\/figma\)-->/.exec(html)[1].trim(), "base64");
  const l0 = raw.readUInt32LE(12);
  const schemaChunk = raw.subarray(16, 16 + l0);
  const l1 = raw.readUInt32LE(16 + l0);
  const msgChunk = raw.subarray(20 + l0, 20 + l0 + l1);

  let schemaInflated;
  let schemaMethod;
  try {
    schemaInflated = zlib.inflateRawSync(schemaChunk);
    schemaMethod = "deflate";
  } catch {
    schemaInflated = zlib.zstdDecompressSync(schemaChunk);
    schemaMethod = "zstd";
  }

  let msgInflated;
  let msgMethod;
  try {
    msgInflated = zlib.zstdDecompressSync(msgChunk);
    msgMethod = "zstd";
  } catch {
    msgInflated = zlib.inflateRawSync(msgChunk);
    msgMethod = "deflate";
  }

  const schema = kiwi.decodeBinarySchema(schemaInflated);
  const compiled = kiwi.compileSchema(schema);
  const msg = compiled.decodeMessage(msgInflated);

  return { raw, schemaChunk, msgChunk, schemaInflated, msgInflated, schema, compiled, msg, schemaMethod, msgMethod };
}

const [aFile, bFile] = process.argv.slice(2);
const A = load(aFile);
const B = load(bFile);

console.log("A:", aFile);
console.log("B:", bFile);
console.log();

console.log("container:");
console.log("  A magic/version:", A.raw.subarray(0, 8).toString(), A.raw.readUInt32LE(8));
console.log("  B magic/version:", B.raw.subarray(0, 8).toString(), B.raw.readUInt32LE(8));
console.log("  A schema chunk:", A.schemaChunk.length, "->", A.schemaInflated.length, `(${A.schemaMethod})`);
console.log("  B schema chunk:", B.schemaChunk.length, "->", B.schemaInflated.length, `(${B.schemaMethod})`);
console.log("  schema inflated identical:", Buffer.compare(A.schemaInflated, B.schemaInflated) === 0);
console.log("  A msg chunk:", A.msgChunk.length, "->", A.msgInflated.length, `(${A.msgMethod})`);
console.log("  B msg chunk:", B.msgChunk.length, "->", B.msgInflated.length, `(${B.msgMethod})`);
console.log("  msg inflated identical:", Buffer.compare(A.msgInflated, B.msgInflated) === 0);
console.log();

const ka = Object.keys(A.msg);
const kb = Object.keys(B.msg);
console.log("message field order:");
console.log("  A:", ka.join(" > "));
console.log("  B:", kb.join(" > "));
console.log("  same order:", ka.join() === kb.join());
console.log();

for (const k of new Set([...ka, ...kb])) {
  const va = JSON.stringify(A.msg[k]);
  const vb = JSON.stringify(B.msg[k]);
  if (va !== vb) {
    if (k === "nodeChanges" || k === "blobs") continue;
    console.log(`DIFF ${k}:`);
    console.log(`   A=${va}`);
    console.log(`   B=${vb}`);
  }
}
console.log();

const na = A.msg.nodeChanges ?? [];
const nb = B.msg.nodeChanges ?? [];
console.log("nodeChanges:", na.length, "vs", nb.length);
for (let i = 0; i < Math.max(na.length, nb.length); i++) {
  const x = na[i];
  const y = nb[i];
  if (!x || !y) {
    console.log(`  [${i}] missing in ${x ? "B" : "A"}`);
    continue;
  }
  const kx = Object.keys(x);
  const ky = Object.keys(y);
  if (kx.join() !== ky.join()) {
    console.log(`  [${i}] ${x.type} FIELD ORDER differs`);
    console.log(`       A: ${kx.join(",")}`);
    console.log(`       B: ${ky.join(",")}`);
  }
  for (const f of new Set([...kx, ...ky])) {
    const a = JSON.stringify(x[f]);
    const b = JSON.stringify(y[f]);
    if (a !== b) {
      console.log(`  [${i}] ${x.type} ${x.name} :: ${f}`);
      console.log(`       A=${a?.slice(0, 220)}`);
      console.log(`       B=${b?.slice(0, 220)}`);
    }
  }
}
