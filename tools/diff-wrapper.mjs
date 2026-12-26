// Bandingkan dua dokumen clipboard pada LEVEL WRAPPER saja.
//
// Blok besar (figma) dan (figmeta) diganti placeholder, lalu sisa HTML
// dibandingkan karakter per karakter. Dipakai untuk mencari beda yang membuat
// Figma menerima satu dokumen dan menolak yang lain.
//
// Pakai: node tools/diff-wrapper.mjs <a.html> <b.html>

import fs from "node:fs";

function skeleton(p) {
  const text = fs.readFileSync(p, "utf8");
  const figma = /<!--\(figma\)[\s\S]*?\(\/figma\)-->/.exec(text);
  const figmeta = /<!--\(figmeta\)[\s\S]*?\(\/figmeta\)-->/.exec(text);
  let s = text;
  if (figma) s = s.replace(figma[0], "<<FIGMA " + figma[0].length + " chars>>");
  if (figmeta) s = s.replace(figmeta[0], "<<FIGMETA " + figmeta[0].length + " chars>>");
  return s;
}

const [aFile, bFile] = process.argv.slice(2);
const a = skeleton(aFile);
const b = skeleton(bFile);

console.log("A:", aFile);
console.log("B:", bFile);
console.log("A skeleton length:", a.length, " B:", b.length);
console.log();

if (a === b) {
  console.log("IDENTICAL skeletons");
  process.exit(0);
}

let i = 0;
const n = Math.min(a.length, b.length);
while (i < n && a[i] === b[i]) i++;

console.log("first diff at char", i);
console.log();
const ctx = 160;
const shown = (s) => JSON.stringify(s.slice(Math.max(0, i - ctx), i + ctx));
console.log("A: ..." + shown(a));
console.log("B: ..." + shown(b));
console.log();

// Tampilkan semua perbedaan token-level sesudah titik beda pertama.
function tokens(s) {
  return s.match(/<[^>]*>|[^<]+/g) ?? [];
}
const ta = tokens(a);
const tb = tokens(b);
console.log("token counts:", ta.length, "vs", tb.length);
let shownDiffs = 0;
for (let k = 0; k < Math.max(ta.length, tb.length) && shownDiffs < 12; k++) {
  if (ta[k] !== tb[k]) {
    console.log(`  [${k}] A=${JSON.stringify(ta[k])}`);
    console.log(`       B=${JSON.stringify(tb[k])}`);
    shownDiffs++;
  }
}
