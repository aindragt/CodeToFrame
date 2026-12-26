// Chrome menulis ulang HTML dari extension: komentar di dalam atribut di-escape
// jadi entitas (&lt;!-- ... ). Figma mencari teks mentah "<!--(figma)" untuk
// menemukan payload, jadi hasil Chrome tidak bisa diterima.
//
// Skrip ini membatalkan escape itu dan memperbaiki panjang header, untuk
// mengukur apakah itu satu-satunya kerusakan.
//
// Pakai: node tools/unescape-chrome.mjs <in.html> <out.html>

import fs from "node:fs";

const [inFile, outFile] = process.argv.slice(2);
let html = fs.readFileSync(inFile, "utf8");

const original = html;
html = html
  .replace(/&lt;/g, "<")
  .replace(/&gt;/g, ">")
  .replace(/&quot;/g, '"')
  .replace(/&#39;/g, "'")
  .replace(/&amp;/g, "&");

// Chrome also collapses the blank line after the CF_HTML header. Figma's own
// writer has exactly one "\r\n" there, so restore CRLF and the single blank
// line that follows the header block.
html = html.replace(/\r?\n/g, "\r\n");
html = html.replace(
  /(EndFragment:\d{10}\r\n)/,
  "$1\r\n"
);

const BOM = "\uFEFF";
if (!html.startsWith(BOM)) html = BOM + html;

const bytes = Buffer.byteLength(html, "utf8");
const bomBytes = 3;
const startHtml = Number(/StartHTML:(\d{10})/.exec(html)[1]);
const startFragment = Number(/StartFragment:(\d{10})/.exec(html)[1]);
const fragmentAt = html.indexOf("<span") ;
const endFragmentAt = html.indexOf("<!--EndFragment-->");

html = html
  .replace(/EndHTML:\d{10}/, "EndHTML:" + String(bytes - bomBytes).padStart(10, "0"))
  .replace(
    /EndFragment:\d{10}/,
    "EndFragment:" + String(endFragmentAt - bomBytes).padStart(10, "0")
  );

fs.writeFileSync(outFile, html);

console.log("in            :", inFile, original.length, "chars");
console.log("out           :", outFile, html.length, "chars");
console.log("has figma     :", html.includes("<!--(figma)"));
console.log("has figmeta   :", html.includes("<!--(figmeta)"));
console.log("BOM           :", html.startsWith(BOM));
console.log("CRLF          :", !/[^\r]\n/.test(html));
console.log("EndHTML       :", /EndHTML:(\d+)/.exec(html)[1]);
console.log("EndFragment   :", /EndFragment:(\d+)/.exec(html)[1]);
console.log("StartHTML     :", startHtml, "StartFragment:", startFragment);
