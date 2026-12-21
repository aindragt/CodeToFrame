// Baca dump clipboard Figma, decode fig-kiwi, opsional modifikasi, lalu tulis ulang HTML CF_HTML
// ke file supaya bisa diset ke clipboard oleh PowerShell.
//
// Pakai: node tools/figma-clipboard.mjs <dumpDir> <outFile> [--rename "Nama Baru"]

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import kiwi from "kiwi-schema";

const [dumpDir, outFile, flag, renameTo] = process.argv.slice(2);
if (!dumpDir || !outFile) {
  console.error("usage: node tools/figma-clipboard.mjs <dumpDir> <outFile> [--rename <name>]");
  process.exit(1);
}

const htmlPath = path.join(dumpDir, "HTML_Format.txt");
const html = fs.readFileSync(htmlPath, "utf8");

const metaRe = /<!--\(figmeta\)([\s\S]*?)\(\/figmeta\)-->/;
const bufRe = /<!--\(figma\)([\s\S]*?)\(\/figma\)-->/;
const metaMatch = metaRe.exec(html);
const bufMatch = bufRe.exec(html);
if (!metaMatch || !bufMatch) throw new Error("marker figmeta/figma tidak ditemukan");

// --- decode payload fig-kiwi
const raw = Buffer.from(bufMatch[1].trim(), "base64");
if (raw.subarray(0, 8).toString("latin1") !== "fig-kiwi") throw new Error("bukan fig-kiwi");
const version = raw.readUInt32LE(8);
const chunk0Len = raw.readUInt32LE(12);
const chunk0 = raw.subarray(16, 16 + chunk0Len);
const chunk1Len = raw.readUInt32LE(16 + chunk0Len);
const chunk1 = raw.subarray(20 + chunk0Len, 20 + chunk0Len + chunk1Len);

const schemaBytes = zlib.inflateRawSync(chunk0);
const msgBytes = zlib.zstdDecompressSync(chunk1);

const schema = kiwi.decodeBinarySchema(schemaBytes);
const compiled = kiwi.compileSchema(schema);
const message = compiled.decodeMessage(msgBytes);

// --- modifikasi opsional
if (flag === "--rename") {
  if (!renameTo) throw new Error("--rename butuh argumen nama");
  const target = (message.nodeChanges || []).find((n) => n.type === "FRAME");
  if (!target) throw new Error("tidak ada FRAME untuk di-rename");
  const old = target.name;
  target.name = renameTo;
  console.log(`rename FRAME "${old}" -> "${renameTo}"`);
}

// --- encode ulang
const newMsgBytes = Buffer.from(compiled.encodeMessage(message));
const newChunk1 = zlib.zstdCompressSync(newMsgBytes);
const newRaw = Buffer.alloc(12 + 4 + chunk0.length + 4 + newChunk1.length);
newRaw.write("fig-kiwi", 0, "latin1");
newRaw.writeUInt32LE(version, 8);
newRaw.writeUInt32LE(chunk0.length, 12);
chunk0.copy(newRaw, 16);
newRaw.writeUInt32LE(newChunk1.length, 16 + chunk0.length);
newChunk1.copy(newRaw, 20 + chunk0.length);

const newB64 = newRaw.toString("base64");
console.log(`payload: ${raw.length} -> ${newRaw.length} bytes`);

// --- rebuild HTML CF_HTML dengan offset baru
const headerRe = /^Version:0\.9\r?\nStartHTML:\d+\r?\nEndHTML:\d+\r?\nStartFragment:\d+\r?\nEndFragment:\d+\r?\n/;
const startIdx = html.indexOf("<!--StartFragment-->") + "<!--StartFragment-->".length;
const endIdx = html.indexOf("<!--EndFragment-->");
if (startIdx < 0 || endIdx < 0) throw new Error("fragment marker tidak ditemukan");

let body = html.slice(startIdx, endIdx);
body = body.replace(metaRe, metaMatch[0]);
body = body.replace(bufRe, `<!--(figma)${newB64}(/figma)-->`);

const prefix = `<html>\r\n<body>\r\n<!--StartFragment-->`;
const suffix = `<!--EndFragment-->\r\n</body>\r\n</html>`;
const headerTemplate = (offsets) =>
  `Version:0.9\r\nStartHTML:${String(offsets.startHtml).padStart(10, "0")}\r\nEndHTML:${String(offsets.endHtml).padStart(10, "0")}\r\nStartFragment:${String(offsets.startFrag).padStart(10, "0")}\r\nEndFragment:${String(offsets.endFrag).padStart(10, "0")}\r\n`;

// hitung offset dua kali karena lebar angka header memengaruhi panjangnya
let offsets = { startHtml: 0, endHtml: 0, startFrag: 0, endFrag: 0 };
let out = "";
for (let i = 0; i < 3; i++) {
  const header = headerTemplate(offsets);
  const startHtml = header.length;
  const startFrag = startHtml + prefix.length;
  const endFrag = startFrag + body.length;
  const endHtml = endFrag + suffix.length;
  offsets = { startHtml, endHtml, startFrag, endFrag };
  out = header + prefix + body + suffix;
}

fs.writeFileSync(outFile, out, "utf8");
console.log(`ditulis: ${outFile} (${out.length} chars)`);
