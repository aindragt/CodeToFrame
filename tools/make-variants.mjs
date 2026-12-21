// Buat varian payload uji dari dump valid untuk isolasi penyebab paste gagal.
// Pakai: node tools/make-variants.mjs <dumpDir> <outDir>

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import kiwi from "kiwi-schema";

const [dumpDir, outDir] = process.argv.slice(2);
if (!dumpDir || !outDir) {
  console.error("usage: node tools/make-variants.mjs <dumpDir> <outDir>");
  process.exit(1);
}
fs.mkdirSync(outDir, { recursive: true });

const html = fs.readFileSync(path.join(dumpDir, "HTML_Format.txt"), "utf8");
const metaSrc = /<!--\(figmeta\)([\s\S]*?)\(\/figmeta\)-->/.exec(html)[1].trim();
const b64 = /<!--\(figma\)([\s\S]*?)\(\/figma\)-->/.exec(html)[1].trim();
const raw = Buffer.from(b64, "base64");
const version = raw.readUInt32LE(8);
const l0 = raw.readUInt32LE(12);
const schemaChunk = raw.subarray(16, 16 + l0);
const l1 = raw.readUInt32LE(16 + l0);
const origMsgChunk = raw.subarray(20 + l0, 20 + l0 + l1);

const compiled = kiwi.compileSchema(kiwi.decodeBinarySchema(zlib.inflateRawSync(schemaChunk)));
const originalMessage = compiled.decodeMessage(zlib.zstdDecompressSync(origMsgChunk));

function buildHtml(message, meta, outFile) {
  const msgBytes = Buffer.from(compiled.encodeMessage(message));
  const newChunk = zlib.zstdCompressSync(msgBytes);
  const outRaw = Buffer.alloc(12 + 4 + schemaChunk.length + 4 + newChunk.length);
  outRaw.write("fig-kiwi", 0, "latin1");
  outRaw.writeUInt32LE(version, 8);
  outRaw.writeUInt32LE(schemaChunk.length, 12);
  schemaChunk.copy(outRaw, 16);
  outRaw.writeUInt32LE(newChunk.length, 16 + schemaChunk.length);
  newChunk.copy(outRaw, 20 + schemaChunk.length);

  const metaB64 = Buffer.from(JSON.stringify(meta) + "\n").toString("base64");
  const body = `<meta charset="utf-8"><span data-metadata="<!--(figmeta)${metaB64}(/figmeta)-->"></span><span data-buffer="<!--(figma)${outRaw.toString("base64")}(/figma)-->"></span>`;
  const prefix = "<html>\r\n<body>\r\n<!--StartFragment-->";
  const suffix = "<!--EndFragment-->\r\n</body>\r\n</html>";
  const hdr = (o) =>
    `Version:0.9\r\nStartHTML:${String(o.a).padStart(10, "0")}\r\nEndHTML:${String(o.b).padStart(10, "0")}\r\nStartFragment:${String(o.c).padStart(10, "0")}\r\nEndFragment:${String(o.d).padStart(10, "0")}\r\n`;
  let o = { a: 0, b: 0, c: 0, d: 0 };
  let out = "";
  for (let i = 0; i < 3; i++) {
    const h = hdr(o);
    const a = h.length;
    const c = a + prefix.length;
    const d = c + body.length;
    const b = d + suffix.length;
    o = { a, b, c, d };
    out = h + prefix + body + suffix;
  }
  fs.writeFileSync(outFile, out, "utf8");
  console.log(`  -> ${path.basename(outFile)} (${message.nodeChanges.length} node, ${out.length} char)`);
}

const baseMeta = JSON.parse(Buffer.from(metaSrc, "base64").toString("utf8"));

// --- V1: baseline. Payload asli di-decode lalu di-encode ulang tanpa perubahan.
{
  const msg = compiled.decodeMessage(zlib.zstdDecompressSync(origMsgChunk));
  buildHtml(msg, baseMeta, path.join(outDir, "v1-baseline.html"));
}

// --- V2: payload asli + satu FRAME baru ditambahkan ke tree lama.
{
  const msg = compiled.decodeMessage(zlib.zstdDecompressSync(origMsgChunk));
  const S = msg.sessionID || 5326;
  const canvas = msg.nodeChanges.find((n) => n.type === "CANVAS");
  const leaf = msg.nodeChanges[msg.nodeChanges.length - 1];
  const newId = { sessionID: S, localID: leaf.guid.localID + 1000 };
  const ident = { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 };
  msg.nodeChanges.push({
    guid: newId,
    phase: "CREATED",
    parentIndex: { guid: canvas.guid, position: "!" },
    type: "FRAME",
    name: "Added Frame",
    visible: true,
    opacity: 1,
    size: { x: 120, y: 80 },
    transform: { m00: 1, m01: 0, m02: 2000, m10: 0, m11: 1, m12: 0 },
    strokeWeight: 1,
    strokeAlign: "INSIDE",
    strokeJoin: "MITER",
    fillPaints: [
      {
        type: "SOLID",
        color: { r: 0.9, g: 0.2, b: 0.2, a: 1 },
        opacity: 1,
        visible: true,
        blendMode: "NORMAL",
        authoredColor: { space: "DEFAULT", c0: 0.9, c1: 0.2, c2: 0.2, c3: 1 },
      },
    ],
    frameMaskDisabled: true,
  });
  buildHtml(msg, baseMeta, path.join(outDir, "v2-added-frame.html"));
}

// --- V3: scene sintetis, tapi metadata figmeta dibuang ke minimal.
{
  const msg = { ...compiled.decodeMessage(zlib.zstdDecompressSync(origMsgChunk)) };
  const S = msg.sessionID || 5326;
  const G = {
    doc: { sessionID: S, localID: 0 },
    canvas: { sessionID: S, localID: 1 },
    frame: { sessionID: S, localID: 95000 },
    text: { sessionID: S, localID: 95001 },
  };
  const ident = { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 };
  msg.nodeChanges = [
    { guid: G.doc, phase: "CREATED", type: "DOCUMENT", name: "Document", visible: true, opacity: 1, transform: ident },
    {
      guid: G.canvas, phase: "CREATED", parentIndex: { guid: G.doc, position: "!" }, type: "CANVAS",
      name: "Page 1", visible: true, opacity: 1, transform: ident, backgroundOpacity: 1, backgroundEnabled: true,
    },
    {
      guid: G.frame, phase: "CREATED", parentIndex: { guid: G.canvas, position: "!" }, type: "FRAME",
      name: "Synthetic V3", visible: true, opacity: 1, size: { x: 300, y: 200 },
      transform: ident, strokeWeight: 1, strokeAlign: "INSIDE", strokeJoin: "MITER",
      fillPaints: [{
        type: "SOLID", color: { r: 1, g: 1, b: 1, a: 1 }, opacity: 1, visible: true,
        blendMode: "NORMAL", authoredColor: { space: "DEFAULT", c0: 1, c1: 1, c2: 1, c3: 1 },
      }],
      frameMaskDisabled: true,
    },
    {
      guid: G.text, phase: "CREATED", parentIndex: { guid: G.frame, position: "!" }, type: "TEXT",
      name: "Text V3", visible: true, opacity: 1, size: { x: 200, y: 40 }, transform: { m00: 1, m01: 0, m02: 50, m10: 0, m11: 1, m12: 80 },
      strokeWeight: 1, strokeAlign: "OUTSIDE", strokeJoin: "MITER",
      fillPaints: [{
        type: "SOLID", color: { r: 0, g: 0, b: 0, a: 1 }, opacity: 1, visible: true,
        blendMode: "NORMAL", authoredColor: { space: "DEFAULT", c0: 0, c1: 0, c2: 0, c3: 1 },
      }],
      fontSize: 24, fontName: { family: "Inter", style: "Regular", postscript: "" },
      textAlignHorizontal: "LEFT", textAlignVertical: "CENTER",
      lineHeight: { value: 28, units: "PIXELS" },
      textData: { characters: "Varian 3", lines: [{ lineType: "PLAIN", styleId: 0, indentationLevel: 0, sourceDirectionality: "AUTO", listStartOffset: 0, isFirstLineOfList: false }] },
      textAutoResize: "WIDTH_AND_HEIGHT", autoRename: true,
      fontVariantCommonLigatures: true, fontVariantContextualLigatures: true,
    },
  ];
  msg.blobs = [];
  const minimalMeta = {
    fileKey: "",
    pasteID: msg.pasteID,
    dataType: "scene",
    editorType: "design",
    environment: "www.figma.com",
    selectedNodeData: `${G.frame.sessionID}:${G.frame.localID}|4|0|0`,
    imageHashes: {},
  };
  buildHtml(msg, minimalMeta, path.join(outDir, "v3-synthetic-minimal-meta.html"));
}

console.log("selesai");
