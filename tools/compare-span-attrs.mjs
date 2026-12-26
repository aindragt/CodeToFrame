// Bandingkan atribut span pembawa payload antar dokumen clipboard.
//
// Pakai: node tools/compare-span-attrs.mjs <a.html> [b.html ...]

import fs from "node:fs";

const files = process.argv.slice(2);
for (const f of files) {
  const h = fs.readFileSync(f, "utf8");
  const meta = /<span data-metadata="([^"]*)"([^>]*)>/.exec(h);
  const buf = /<span data-buffer="([^"]*)"([^>]*)>/.exec(h);
  console.log("==== " + f);
  console.log("  meta attrs:", JSON.stringify(meta ? meta[2] : null));
  console.log("  buf  attrs:", JSON.stringify(buf ? buf[2] : null));
  const order = [];
  if (h.includes("data-metadata")) order.push("metadata");
  if (h.includes("data-buffer")) order.push("buffer");
  console.log("  span order:", order.join(" -> "));
  console.log("  has BOM   :", h.charCodeAt(0) === 0xfeff);
  console.log("  line ends :", h.includes("\r\n") ? "CRLF" : "LF");
  console.log();
}
