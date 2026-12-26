// Bandingkan field-per-field dua payload clipboard (payload A = referensi yang
// terbukti berhasil, payload B = hasil encoder Rust).
// Pakai: node tools/diff-payload.mjs <a.html> <b.html>

import fs from "node:fs";
import zlib from "node:zlib";
import kiwi from "kiwi-schema";

function load(p) {
  const html = fs.readFileSync(p, "utf8");
  const raw = Buffer.from(/<!--\(figma\)([\s\S]*?)\(\/figma\)-->/.exec(html)[1].trim(), "base64");
  const l0 = raw.readUInt32LE(12);
  const compiled = kiwi.compileSchema(kiwi.decodeBinarySchema(zlib.inflateRawSync(raw.subarray(16, 16 + l0))));
  const l1 = raw.readUInt32LE(16 + l0);
  return compiled.decodeMessage(zlib.zstdDecompressSync(raw.subarray(20 + l0, 20 + l0 + l1)));
}

const [aPath, bPath] = process.argv.slice(2);
const A = load(aPath);
const B = load(bPath);

function cmp(tag, a, b) {
  if (!a || !b) {
    console.log(`=== ${tag} :: missing (a=${!!a} b=${!!b})`);
    return;
  }
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  console.log(`=== ${tag}`);
  const onlyA = ka.filter((k) => !kb.includes(k));
  const onlyB = kb.filter((k) => !ka.includes(k));
  if (onlyA.length) console.log("  only in A:", onlyA.join(", "));
  if (onlyB.length) console.log("  only in B:", onlyB.join(", "));
  for (const k of ka.filter((k) => kb.includes(k))) {
    const x = JSON.stringify(a[k]);
    const y = JSON.stringify(b[k]);
    if (x !== y) console.log(`  DIFF ${k}:\n     A=${x}\n     B=${y}`);
  }
  console.log();
}

for (const type of ["DOCUMENT", "CANVAS", "FRAME", "ROUNDED_RECTANGLE"]) {
  cmp(type, A.nodeChanges.find((n) => n.type === type), B.nodeChanges.find((n) => n.type === type));
}

console.log("=== customContainers / misc");
for (const k of ["customContainers", "ackID", "isCut", "pasteIsPartiallyOutsideEnclosingFrame"]) {
  console.log(`  ${k}: A=${JSON.stringify(A[k])} B=${JSON.stringify(B[k])}`);
}
