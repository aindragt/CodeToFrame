// Uji tabel opcode glyph blob: cari kombinasi yang menghasilkan parse bersih sampai akhir buffer.
// Kandidat: 0x01 moveTo(1 titik), 0x02 lineTo(1 titik), 0x03 quad/cubic (? titik).
//
// Pakai: node tools/probe-glyph-opcodes.mjs <dumpDir>

import fs from "node:fs";
import path from "node:path";

const dumpDir = process.argv[2];
const msg = JSON.parse(fs.readFileSync(path.join(dumpDir, "message.json"), "utf8"));
const bytesOf = (b) => Buffer.from(Object.values(b.bytes));

function tryParse(buf, opPoints) {
  let i = 0;
  const cmds = [];
  while (i < buf.length) {
    const op = buf[i++];
    if (op === 0x00) {
      cmds.push({ op: "end" });
      continue;
    }
    const n = opPoints[op];
    if (!n) return { ok: false, reason: `op 0x${op.toString(16)} @${i - 1}`, cmds };
    if (i + n * 8 > buf.length) return { ok: false, reason: `data kurang @${i}`, cmds };
    const pts = [];
    for (let k = 0; k < n; k++) {
      pts.push(buf.readFloatLE(i), buf.readFloatLE(i + 4));
      i += 8;
    }
    if (pts.some((v) => !Number.isFinite(v) || Math.abs(v) > 4)) {
      return { ok: false, reason: `koordinat aneh @${i}`, cmds };
    }
    cmds.push({ op, pts });
  }
  return { ok: true, cmds };
}

const candidates = [
  { 0x01: 1, 0x02: 1, 0x03: 2 }, // quad
  { 0x01: 1, 0x02: 1, 0x03: 3 }, // cubic
  { 0x01: 1, 0x02: 1, 0x03: 2, 0x04: 3 },
  { 0x01: 1, 0x02: 2, 0x03: 3 },
];

for (const cand of candidates) {
  const label = Object.entries(cand).map(([k, v]) => `0x${(+k).toString(16)}:${v}`).join(" ");
  let ok = 0;
  let fail = 0;
  const fails = [];
  for (let idx = 0; idx < msg.blobs.length; idx++) {
    if (!msg.blobs[idx] || !msg.blobs[idx].bytes) continue;
    const r = tryParse(bytesOf(msg.blobs[idx]), cand);
    if (r.ok) ok++;
    else {
      fail++;
      if (fails.length < 3) fails.push(`blob${idx}: ${r.reason}`);
    }
  }
  console.log(`[${label}] sukses=${ok} gagal=${fail} ${fails.join(" | ")}`);
}

// tampilkan hasil parse blob 0 dengan kandidat terbaik (quad)
const best = { 0x01: 1, 0x02: 1, 0x03: 2 };
const r0 = tryParse(bytesOf(msg.blobs[0]), best);
console.log("\nblob 0 (quad):", r0.ok ? "OK" : r0.reason);
if (r0.ok) {
  for (const c of r0.cmds.slice(0, 16)) {
    console.log("  ", c.op === "end" ? "end" : `0x0${c.op} ${c.pts.join(", ")}`);
  }
}
