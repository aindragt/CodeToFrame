// Ukur konvensi offset CF_HTML secara empiris: di mana sebenarnya `<html>`,
// `<meta charset>`, dan `<!--EndFragment-->` berada dalam BYTE, dibandingkan
// dengan nilai yang tertulis di header.
//
// Pakai: node tools/probe-offsets.mjs <file.html>

import fs from "node:fs";

const file = process.argv[2];
const text = fs.readFileSync(file, "utf8");
const bytes = Buffer.from(text, "utf8");
const bomLen = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;

const declared = (name) => Number(new RegExp(name + ":(\\d{10})").exec(text)[1]);

const htmlAt = bytes.indexOf("<html>");
const metaAt = bytes.indexOf('<meta charset="utf-8">');
const endFragAt = bytes.indexOf("<!--EndFragment-->");
const startFragMarkerEnd = bytes.indexOf("<!--StartFragment-->") + "<!--StartFragment-->".length;

console.log("file            :", file);
console.log("byte length     :", bytes.length);
console.log("BOM bytes       :", bomLen);
console.log();
console.log("              declared   actual(byte)   declared-bom   actual-bom");
const rows = [
  ["StartHTML", declared("StartHTML"), htmlAt],
  ["StartFragment", declared("StartFragment"), metaAt],
  ["EndFragment", declared("EndFragment"), endFragAt],
  ["EndHTML", declared("EndHTML"), bytes.length],
];
for (const [name, dec, act] of rows) {
  console.log(
    name.padEnd(14),
    String(dec).padStart(8),
    String(act).padStart(13),
    String(dec - bomLen).padStart(14),
    String(act - bomLen).padStart(13),
  );
}
console.log();
console.log("actual <html> byte offset   :", htmlAt);
console.log("marker <!--StartFragment--> ends at byte:", startFragMarkerEnd);
console.log("declared StartFragment equals marker end:", declared("StartFragment") === startFragMarkerEnd);
console.log(
  "declared StartFragment equals marker end - bom:",
  declared("StartFragment") === startFragMarkerEnd - bomLen,
);
