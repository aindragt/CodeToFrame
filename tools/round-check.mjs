// Cek hasil Ctrl+V memakai HASH, bukan panjang.
//
// Panjang bisa kebetulan sama, dan yang lebih penting: kalau clipboard tidak
// berubah sama sekali, artinya Ctrl+C tidak sampai ke Figma dan hasilnya harus
// dianggap tidak sah (INVALID), bukan PASS.
//
// Pakai: node tools/round-check.mjs <payload.html> <copied.html> <marker>

import fs from "node:fs";
import crypto from "node:crypto";
import zlib from "node:zlib";
import kiwi from "kiwi-schema";

const [payloadFile, copyFile, marker] = process.argv.slice(2);

function sha(text) {
  return crypto.createHash("sha256").update(text.replace(/\r\n/g, "\n")).digest("hex").slice(0, 16);
}

const payloadHtml = fs.readFileSync(payloadFile, "utf8");
const copyHtml = fs.readFileSync(copyFile, "utf8");

const payloadHash = sha(payloadHtml);
const copyHash = sha(copyHtml);
const unchanged = payloadHash === copyHash;

function decodeNodes(html) {
  const m = /<!--\(figma\)([\s\S]*?)\(\/figma\)-->/.exec(html);
  if (!m) return null;
  const raw = Buffer.from(m[1].trim(), "base64");
  const schemaLen = raw.readUInt32LE(12);
  const schema = kiwi.decodeBinarySchema(zlib.inflateRawSync(raw.subarray(16, 16 + schemaLen)));
  const c = kiwi.compileSchema(schema);
  const msgLen = raw.readUInt32LE(16 + schemaLen);
  return c.decodeMessage(
    zlib.zstdDecompressSync(raw.subarray(20 + schemaLen, 20 + schemaLen + msgLen)),
  );
}

let msg = null;
try {
  msg = decodeNodes(copyHtml);
} catch (e) {
  console.log("RESULT=ERROR");
  console.log("DETAIL=" + String(e.message).slice(0, 160));
  process.exit(0);
}

const nodes = msg?.nodeChanges ?? [];
const names = nodes.map((n) => String(n.name ?? ""));
const found = marker ? names.some((n) => n.includes(marker)) : false;

// Clipboard yang identik byte-per-byte dengan payload berarti Ctrl+C tidak
// menghasilkan apa pun: Figma tidak menerima paste.
let result;
if (unchanged) result = "INVALID_NO_COPY";
else if (!msg) result = "FAIL_NO_PAYLOAD";
else if (found) result = "PASS";
else result = "FAIL";

console.log("RESULT=" + result);
console.log("MARKER=" + (marker ?? ""));
console.log("PAYLOAD_HASH=" + payloadHash);
console.log("COPY_HASH=" + copyHash);
console.log("NODES=" + nodes.length);
console.log("BLOBS=" + (msg?.blobs?.length ?? 0));
console.log("ROOT=" + names.slice(0, 5).join(" | "));
if (found) {
  const hit = nodes.filter((n) => String(n.name ?? "").includes(marker));
  console.log(
    "HIT=" +
      hit
        .slice(0, 5)
        .map((n) => `${n.guid?.sessionID}:${n.guid?.localID} ${n.type} ${n.name}`)
        .join(" ;; "),
  );
}
