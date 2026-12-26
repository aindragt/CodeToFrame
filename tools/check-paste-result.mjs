// Periksa hasil Ctrl+A / Ctrl+C dari Figma: apakah scene yang kita paste benar
// benar ada di sana? Dipakai oleh tools/figma-paste-test.ps1.
//
// Pakai: node tools/check-paste-result.mjs <paste-result.html> [nama-yang-dicari]

import fs from "node:fs";

const [file, ...needles] = process.argv.slice(2);
const html = fs.readFileSync(file, "utf8");

console.log("file     :", file);
console.log("length   :", html.length);

const meta = /<!--\(figmeta\)([\s\S]*?)\(\/figmeta\)-->/.exec(html);
if (meta) {
  console.log("figmeta  :", Buffer.from(meta[1].trim(), "base64").toString());
} else {
  console.log("figmeta  : (none)");
}

console.log("markers  :");
for (const marker of ["(figma)", "(figmeta)", "data-metadata"]) {
  console.log("  ", marker.padEnd(14), html.includes(marker));
}

const wanted = needles.length ? needles : ["Rust Pipeline Test"];
console.log("needles  :");
for (const n of wanted) {
  console.log("  ", JSON.stringify(n).padEnd(24), html.includes(n));
}

// NodeChange names live in the kiwi blob, but Figma's clipboard text fallback
// often contains layer names too. Print a few unique long-ish tokens as a hint.
const guessed = [...new Set(html.match(/[A-Za-z][A-Za-z0-9 _-]{5,40}/g) || [])]
  .filter((s) => !/^[A-Z ]+$/.test(s))
  .slice(0, 0);
void guessed;
