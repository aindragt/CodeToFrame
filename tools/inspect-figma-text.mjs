// Ringkas layout teks dari sebuah dump clipboard Figma (HTML_Format.txt).
//
// Dipakai saat mengambil ground truth baru dari Figma: jalankan
// tools/clipboard-dump.ps1 setelah Ctrl+C di Figma, lalu:
//   node tools/inspect-figma-text.mjs spikes/clipboard-dump/out/<stamp>
//
// Yang ditampilkan: ukuran node, lineHeight, jumlah baris visual dari
// derivedTextData.baselines (beserta potongan teks tiap baris), posisi glyph di
// awal baris, dan panjang peta offset karakter.

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import kiwi from "kiwi-schema";

const dir = process.argv[2];
if (!dir) {
  console.error("usage: node tools/inspect-figma-text.mjs <dump-dir>");
  process.exit(2);
}

let html = fs.readFileSync(path.join(dir, "HTML_Format.txt"), "utf8");
let m = /<!--\(figma\)([\s\S]*?)\(\/figma\)-->/.exec(html);
if (!m) {
  html = html.replace(/&lt;/g, "<").replace(/&gt;/g, ">");
  m = /<!--\(figma\)([\s\S]*?)\(\/figma\)-->/.exec(html);
}
if (!m) {
  console.error("no (figma) marker in HTML Format");
  process.exit(1);
}

const raw = Buffer.from(m[1].trim(), "base64");
const chunk0Len = raw.readUInt32LE(12);
const chunk0 = raw.subarray(16, 16 + chunk0Len);
const chunk1Len = raw.readUInt32LE(16 + chunk0Len);
const chunk1 = raw.subarray(20 + chunk0Len, 20 + chunk0Len + chunk1Len);
const compiled = kiwi.compileSchema(kiwi.decodeBinarySchema(zlib.inflateRawSync(chunk0)));
const message = compiled.decodeMessage(zlib.zstdDecompressSync(chunk1));
fs.writeFileSync(path.join(dir, "message.json"), JSON.stringify(message, null, 2));

for (const t of (message.nodeChanges || []).filter((n) => n.type === "TEXT")) {
  const chars = [...(t.textData?.characters ?? "")];
  const d = t.derivedTextData ?? {};
  console.log("=== TEXT", JSON.stringify(t.name));
  console.log("size", JSON.stringify(t.size), "autoResize", t.textAutoResize,
    "font", JSON.stringify(t.fontName), t.fontSize, "lineHeight", JSON.stringify(t.lineHeight),
    "align", t.textAlignHorizontal, t.textAlignVertical);
  console.log("characters", chars.length, "glyphs", (d.glyphs ?? []).length,
    "layoutSize", JSON.stringify(d.layoutSize), "logicalMap", (d.logicalIndexToCharacterOffsetMap ?? []).length);
  for (const [i, b] of (d.baselines ?? []).entries()) {
    const seg = chars.slice(b.firstCharacter, b.endCharacter).join("");
    const lineGlyphs = (d.glyphs ?? []).filter((g) => g.firstCharacter >= b.firstCharacter && g.firstCharacter < b.endCharacter);
    const minX = lineGlyphs.length ? Math.min(...lineGlyphs.map((g) => g.position.x)) : null;
    console.log(`  line ${i}: [${b.firstCharacter},${b.endCharacter}) lineY=${b.lineY} w=${b.width.toFixed(1)} baseY=${b.position.y.toFixed(2)} minGlyphX=${minX?.toFixed(2)} ${JSON.stringify(seg.slice(0, 40))}`);
  }
}
