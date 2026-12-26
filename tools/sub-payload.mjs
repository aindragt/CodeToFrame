// Ganti HANYA blok (figma) di dalam HTML referensi dengan byte payload dari
// file lain. Semua bagian lain -- wrapper, fallback teks, header CF_HTML,
// figmeta -- diambil apa adanya dari file referensi.
//
// Ini isolasi paling ketat: kalau hasilnya tetap gagal di Figma, berarti
// byte payload-nya yang salah, bukan HTML di sekitarnya (atau sebaliknya).
//
// Pakai: node tools/sub-payload.mjs <ref.html> <payload.html> <out.html>

import fs from "node:fs";

function payloadOf(html) {
  const m = /<!--\(figma\)([\s\S]*?)\(\/figma\)-->/.exec(html);
  if (!m) throw new Error("no (figma) block");
  return m[1].trim();
}

const [refFile, payloadFile, outFile] = process.argv.slice(2);
let refHtml = fs.readFileSync(refFile, "utf8");
const newPayload = payloadOf(fs.readFileSync(payloadFile, "utf8"));

const oldPayload = payloadOf(refHtml);
refHtml = refHtml.replace(oldPayload, newPayload);

// Perbaiki header CF_HTML: panjang total berubah, offset fragment bergeser.
const startFragment = Number(/StartFragment:(\d{10})/.exec(refHtml)[1]);
const endFragment = startFragment + refHtml.slice(startFragment).indexOf("<!--EndFragment-->");
const endHtml = refHtml.length;
const fix = (s) =>
  s
    .replace(/EndHTML:\d{10}/, "EndHTML:" + String(endHtml).padStart(10, "0"))
    .replace(/EndFragment:\d{10}/, "EndFragment:" + String(endFragment).padStart(10, "0"));

refHtml = fix(refHtml);
fs.writeFileSync(outFile, refHtml);

console.log("wrote", outFile);
console.log("  ref     :", refFile, "(" + oldPayload.length + " b64 chars)");
console.log("  payload :", payloadFile, "(" + newPayload.length + " b64 chars)");
console.log("  html len:", refHtml.length, " endFragment:", endFragment);
