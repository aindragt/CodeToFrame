// Campur dua payload fig-kiwi: ambil header+schema dari A, message dari B
// (atau sebaliknya). Dipakai untuk isolasi: bagian mana yang membuat Figma
// menolak paste.
//
// Pakai: node tools/splice-payload.mjs <A.html> <B.html> <out.html> <schema|message>
//   schema  -> schema chunk dari A, message chunk dari B
//   message -> message chunk dari A, schema chunk dari B

import fs from "node:fs";

function parse(html) {
  const m = /<!--\(figma\)([\s\S]*?)\(\/figma\)-->/.exec(html);
  const raw = Buffer.from(m[1].trim(), "base64");
  const version = raw.readUInt32LE(8);
  const l0 = raw.readUInt32LE(12);
  const schemaChunk = raw.subarray(16, 16 + l0);
  const l1 = raw.readUInt32LE(16 + l0);
  const msgChunk = raw.subarray(20 + l0, 20 + l0 + l1);
  const metaMatch = /<!--\(figmeta\)([\s\S]*?)\(\/figmeta\)-->/.exec(html);
  return { version, schemaChunk, msgChunk, meta: metaMatch ? metaMatch[1].trim() : null };
}

function rebuild(version, schemaChunk, msgChunk, metaB64) {
  const head = Buffer.alloc(16);
  Buffer.from("fig-kiwi").copy(head, 0);
  head.writeUInt32LE(version, 8);
  head.writeUInt32LE(schemaChunk.length, 12);
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32LE(msgChunk.length, 0);
  const payload = Buffer.concat([head, schemaChunk, lenBuf, msgChunk]);

  const frag =
    '<meta charset="utf-8"><span data-metadata="<!--(figmeta)' +
    metaB64 +
    '(/figmeta)-->" data-hash=""></span><span data-buffer="<!--(figma)' +
    payload.toString("base64") +
    '(/figma)-->" data-hash=""></span>';

  const prefix = "<html>\r\n<body>\r\n<!--StartFragment-->";
  const suffix = "<!--EndFragment-->\r\n</body>\r\n</html>";
  const head2 =
    "Version:0.9\r\nStartHTML:0000000105\r\nEndHTML:0000000000\r\nStartFragment:0000000141\r\nEndFragment:0000000000\r\n";
  const pre = prefix.length;
  const total = head2.length + pre + frag.length + suffix.length;
  const endHtml = String(total).padStart(10, "0");
  const endFrag = String(head2.length + pre + frag.length).padStart(10, "0");
  const h =
    "Version:0.9\r\nStartHTML:0000000105\r\nEndHTML:" +
    endHtml +
    "\r\nStartFragment:0000000141\r\nEndFragment:" +
    endFrag +
    "\r\n";
  return h + prefix + frag + suffix;
}

const [fileA, fileB, outFile, which] = process.argv.slice(2);
const A = parse(fs.readFileSync(fileA, "utf8"));
const B = parse(fs.readFileSync(fileB, "utf8"));

const schemaChunk = which === "schema" ? A.schemaChunk : B.schemaChunk;
const msgChunk = which === "schema" ? B.msgChunk : A.msgChunk;
const meta = B.meta ?? A.meta;

fs.writeFileSync(outFile, rebuild(A.version, schemaChunk, msgChunk, meta));
console.log("wrote", outFile);
console.log("  schema from", which === "schema" ? fileA : fileB, "=", schemaChunk.length, "bytes");
console.log("  message from", which === "schema" ? fileB : fileA, "=", msgChunk.length, "bytes");
