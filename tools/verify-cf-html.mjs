// Verifikasi header CF_HTML terhadap byte sebenarnya (bukan code unit UTF-16).
//
// Konvensi Figma: offset dihitung dari awal dokumen TANPA BOM, jadi EndHTML
// selalu 3 lebih kecil dari ukuran file. Skrip ini meniru konvensi itu.
//
// Pakai: node tools/verify-cf-html.mjs <file.html>

import fs from "node:fs";

const file = process.argv[2];
const text = fs.readFileSync(file, "utf8");
const bytes = Buffer.from(text, "utf8");
const hasBom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
const bomLen = hasBom ? 3 : 0;

const num = (name) => Number(new RegExp(name + ":(\\d{10})").exec(text)[1]);
const startHtml = num("StartHTML");
const endHtml = num("EndHTML");
const startFragment = num("StartFragment");
const endFragment = num("EndFragment");

const at = (offset, len) => bytes.subarray(offset + bomLen, offset + bomLen + len).toString();

const checks = [
  ["EndHTML == byte length - BOM", endHtml === bytes.length - bomLen, `${endHtml} vs ${bytes.length - bomLen}`],
  ["UTF-8 BOM present", hasBom, ""],
  ["StartHTML at <html>", at(startHtml, 6) === "<html>", at(startHtml, 6)],
  ["StartFragment at body", at(startFragment, 22) === '<meta charset="utf-8">', at(startFragment, 22)],
  ["EndFragment at marker", at(endFragment, 18) === "<!--EndFragment-->", at(endFragment, 18)],
  ["payload marker", text.includes("<!--(figma)") && text.includes("(/figma)-->"), ""],
  ["meta marker", text.includes("<!--(figmeta)") && text.includes("(/figmeta)-->"), ""],
];

let ok = true;
for (const [name, pass, detail] of checks) {
  if (!pass) ok = false;
  console.log(`${pass ? "OK  " : "FAIL"}  ${name}${detail ? "  (" + detail + ")" : ""}`);
}

console.log();
console.log("byte length :", bytes.length);
console.log("fragment len:", endFragment - startFragment);
console.log(ok ? "ALL CHECKS PASSED" : "SOME CHECKS FAILED");
process.exit(ok ? 0 : 1);
