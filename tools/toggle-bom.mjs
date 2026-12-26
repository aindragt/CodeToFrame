// Tambah atau hapus BOM di awal dokumen clipboard, tanpa mengubah apa pun lagi.
// Header CF_HTML ikut diperbaiki karena panjangnya berubah.
//
// Pakai: node tools/toggle-bom.mjs <in.html> <out.html> add|remove

import fs from "node:fs";

const [inFile, outFile, mode] = process.argv.slice(2);
let html = fs.readFileSync(inFile, "utf8");
const BOM = "\uFEFF";
const hasBom = html.startsWith(BOM);

if (mode === "add") {
  if (!hasBom) html = BOM + html;
} else if (mode === "remove") {
  if (hasBom) html = html.slice(BOM.length);
} else {
  throw new Error("mode must be add or remove");
}

// Perbaiki EndHTML: diukur tanpa BOM (konvensi Figma), jadi = panjang byte minus BOM.
const byteLen = Buffer.byteLength(html, "utf8");
const bomBytes = html.startsWith(BOM) ? 3 : 0;
const startFragment = Number(/StartFragment:(\d{10})/.exec(html)[1]);
const endFragment = startFragment + html.slice(startFragment + bomBytes).indexOf("<!--EndFragment-->");

html = html
  .replace(/EndHTML:\d{10}/, "EndHTML:" + String(byteLen - bomBytes).padStart(10, "0"))
  .replace(/EndFragment:\d{10}/, "EndFragment:" + String(endFragment).padStart(10, "0"));

fs.writeFileSync(outFile, html);
console.log("wrote", outFile);
console.log("  mode     :", mode);
console.log("  had BOM  :", hasBom, "-> now:", html.startsWith(BOM));
console.log("  bytes    :", Buffer.byteLength(html, "utf8"));
console.log("  EndHTML  :", /EndHTML:(\d+)/.exec(html)[1]);
