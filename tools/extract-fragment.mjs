// Ambil fragment saja dari CF_HTML yang kita bangun.
//
// Chrome selalu menulis header CF_HTML-nya sendiri dan memperlakukan isi
// text/html sebagai konten halaman. Jadi yang harus dikirim ke clipboard bukan
// dokumen CF_HTML lengkap, melainkan fragment-nya saja:
//
//   <meta charset="utf-8"><span data-metadata=...><span data-buffer=...>teks
//
// Chrome lalu membungkusnya dengan header yang benar, dan Figma membaca atribut
// data-buffer setelah parsing HTML (di mana entitas escape sudah dibuka lagi).
//
// Pakai: node tools/extract-fragment.mjs <in.html> <out.html>

import fs from "node:fs";

const [inFile, outFile] = process.argv.slice(2);
const html = fs.readFileSync(inFile, "utf8");

const start = html.indexOf("<!--StartFragment-->");
const end = html.indexOf("<!--EndFragment-->");
if (start < 0 || end < 0) {
  throw new Error("no fragment markers in " + inFile);
}

const fragment = html.slice(start + "<!--StartFragment-->".length, end);
fs.writeFileSync(outFile, fragment);

console.log("in       :", inFile, html.length, "chars");
console.log("fragment :", outFile, fragment.length, "chars");
console.log("has meta :", fragment.includes("data-metadata="));
console.log("has buf  :", fragment.includes("data-buffer="));
console.log("has text :", fragment.includes("<span style"));
console.log("starts   :", JSON.stringify(fragment.slice(0, 60)));
