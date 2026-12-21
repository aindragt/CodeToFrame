// Decode blob glyph (commandsBlob) dari payload Figma.
// Hipotesis format: stream opcode + koordinat float32 LE.
//   0x00 = mulai / tutup path
//   0x01 = moveTo (1 titik)
//   0x02 = lineTo (1 titik)
//   0x03 = cubic bezier (3 titik)
//
// Pakai: node tools/parse-glyph-blobs.mjs <dumpDir> [blobIndex...]

import fs from "node:fs";
import path from "node:path";

const [dumpDir, ...idxArgs] = process.argv.slice(2);
const msg = JSON.parse(fs.readFileSync(path.join(dumpDir, "message.json"), "utf8"));
const blobs = msg.blobs;

const FLOATS = { 0x01: 1, 0x02: 1, 0x03: 3 };

function decode(blobBytes) {
  const buf = Buffer.from(blobBytes);
  let i = 0;
  const out = [];
  while (i < buf.length) {
    const op = buf[i++];
    if (op === 0x00) {
      out.push({ op: "end" });
      continue;
    }
    const n = FLOATS[op];
    if (!n) return { error: `opcode 0x${op.toString(16)} tidak dikenal di offset ${i - 1}`, partial: out };
    const pts = [];
    for (let k = 0; k < n; k++) {
      if (i + 8 > buf.length) return { error: `data kurang di offset ${i}`, partial: out };
      pts.push([buf.readFloatLE(i), buf.readFloatLE(i + 4)]);
      i += 8;
    }
    out.push({ op, pts });
  }
  return { commands: out };
}

const indices = idxArgs.length ? idxArgs.map(Number) : [0, 1, 2];
for (const idx of indices) {
  const b = blobs[idx];
  if (!b || !b.bytes) {
    console.log(`blob ${idx}: kosong`);
    continue;
  }
  const bytes = Object.values(b.bytes);
  console.log(`=== blob ${idx} (${bytes.length} byte) ===`);
  const r = decode(bytes);
  if (r.error) {
    console.log("  ERROR:", r.error);
    r.partial.forEach((c) => console.log("   ", c.op === "end" ? "end" : `0x0${c.op} ${JSON.stringify(c.pts)}`));
    continue;
  }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const c of r.commands) {
    if (!c.pts) continue;
    for (const [x, y] of c.pts) {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
  }
  console.log(`  ${r.commands.length} perintah, bbox x[${minX.toFixed(3)}, ${maxX.toFixed(3)}] y[${minY.toFixed(3)}, ${maxY.toFixed(3)}]`);
  for (const c of r.commands.slice(0, 24)) {
    if (c.op === "end") console.log("   end");
    else console.log(`   0x0${c.op} ${c.pts.map((p) => `(${p[0].toFixed(3)}, ${p[1].toFixed(3)})`).join(" ")}`);
  }
}
