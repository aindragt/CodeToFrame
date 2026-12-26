// Buat varian payload: gabungkan chunk dari dua sumber.
//
//   --schema orig|ours   chunk schema dari capture asli atau dari hasil Rust
//   --msg orig|ours      chunk message dari capture asli atau dari hasil Rust
//   --meta orig|ours     figmeta dari capture asli atau dari hasil Rust
//
// Semua kombinasi memakai wrapper HTML dari capture asli (terbukti diterima),
// supaya yang diuji benar-benar hanya byte payload.
//
// Pakai: node tools/mix-payload.mjs <orig.html> <ours.html> <out.html> --schema orig --msg ours

import fs from "node:fs";

const args = process.argv.slice(2);
const positional = args.filter((a) => !a.startsWith("--") && !["orig", "ours"].includes(a));
const opt = (name, dflt) => {
  const i = args.indexOf("--" + name);
  return i >= 0 ? args[i + 1] : dflt;
};

const [origFile, oursFile, outFile] = positional;
const pickSchema = opt("schema", "orig");
const pickMsg = opt("msg", "ours");
const pickMeta = opt("meta", "orig");

function parse(p) {
  const html = fs.readFileSync(p, "utf8");
  const figmaMatch = /<!--\(figma\)([\s\S]*?)\(\/figma\)-->/.exec(html);
  const metaMatch = /<!--\(figmeta\)([\s\S]*?)\(\/figmeta\)-->/.exec(html);
  const raw = Buffer.from(figmaMatch[1].trim(), "base64");
  const l0 = raw.readUInt32LE(12);
  const schemaChunk = raw.subarray(16, 16 + l0);
  const l1 = raw.readUInt32LE(16 + l0);
  const msgChunk = raw.subarray(20 + l0, 20 + l0 + l1);
  return { html, raw, version: raw.readUInt32LE(8), schemaChunk, msgChunk, meta: metaMatch[1].trim() };
}

function rebuild(version, schemaChunk, msgChunk, metaB64) {
  const head = Buffer.alloc(16);
  Buffer.from("fig-kiwi").copy(head, 0);
  head.writeUInt32LE(version, 8);
  head.writeUInt32LE(schemaChunk.length, 12);
  const len = Buffer.alloc(4);
  len.writeUInt32LE(msgChunk.length, 0);
  const payload = Buffer.concat([head, schemaChunk, len, msgChunk]);

  const fragment =
    '<meta charset="utf-8"><span data-metadata="<!--(figmeta)' +
    metaB64 +
    '(/figmeta)-->" data-hash=""></span><span data-buffer="<!--(figma)' +
    payload.toString("base64") +
    '(/figma)-->" data-hash=""></span>';

  const prefix = "<html>\r\n<body>\r\n<!--StartFragment-->";
  const suffix = "<!--EndFragment-->\r\n</body>\r\n</html>";
  const BOM = "\uFEFF";

  let head2 = "";
  let out = "";
  for (let i = 0; i < 3; i++) {
    const startHtml = head2.length;
    const startFragment = startHtml + prefix.length;
    const endFragment = startFragment + fragment.length;
    const endHtml = endFragment + suffix.length;
    head2 =
      "Version:0.9\r\nStartHTML:" +
      String(startHtml).padStart(10, "0") +
      "\r\nEndHTML:" +
      String(endHtml).padStart(10, "0") +
      "\r\nStartFragment:" +
      String(startFragment).padStart(10, "0") +
      "\r\nEndFragment:" +
      String(endFragment).padStart(10, "0") +
      "\r\n";
    out = BOM + head2 + prefix + fragment + suffix;
  }
  return out;
}

const orig = parse(origFile);
const ours = parse(oursFile);

const schemaChunk = pickSchema === "orig" ? orig.schemaChunk : ours.schemaChunk;
const msgChunk = pickMsg === "orig" ? orig.msgChunk : ours.msgChunk;
const meta = pickMeta === "orig" ? orig.meta : ours.meta;

const html = rebuild(orig.version, schemaChunk, msgChunk, meta);
fs.writeFileSync(outFile, html);

console.log("wrote", outFile);
console.log("  schema:", pickSchema, "(" + schemaChunk.length + " bytes)");
console.log("  msg   :", pickMsg, "(" + msgChunk.length + " bytes)");
console.log("  meta  :", pickMeta);
console.log("  html  :", html.length, "chars");
