// Varian v14/v15: isolasi perbedaan antara v11 (berhasil) dan v13 (gagal total).
// Perbedaan v11 -> v13:
//   v11: DOCUMENT 0:0, CANVAS 0:1 (guid asli), frame sessionID 5326 (session file asal)
//   v13: DOCUMENT & CANVAS ikut sessionID baru
// v14: guid doc/canvas seperti v11, node lain sessionID 5326, + rect & text
// v15: guid doc/canvas seperti v11, node lain sessionID baru
//
// Pakai: node tools/make-variants5.mjs <dumpDir> <outDir>

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import kiwi from "kiwi-schema";

const [dumpDir, outDir] = process.argv.slice(2);
if (!dumpDir || !outDir) {
  console.error("usage: node tools/make-variants5.mjs <dumpDir> <outDir>");
  process.exit(1);
}
fs.mkdirSync(outDir, { recursive: true });

const html = fs.readFileSync(path.join(dumpDir, "HTML_Format.txt"), "utf8");
const b64 = /<!--\(figma\)([\s\S]*?)\(\/figma\)-->/.exec(html)[1].trim();
const raw = Buffer.from(b64, "base64");
const version = raw.readUInt32LE(8);
const l0 = raw.readUInt32LE(12);
const schemaChunk = raw.subarray(16, 16 + l0);
const l1 = raw.readUInt32LE(16 + l0);
const msgChunk = raw.subarray(20 + l0, 20 + l0 + l1);

const compiled = kiwi.compileSchema(kiwi.decodeBinarySchema(zlib.inflateRawSync(schemaChunk)));
const template = compiled.decodeMessage(zlib.zstdDecompressSync(msgChunk));

const tpl = (type, name) => {
  const n = template.nodeChanges.find((x) => x.type === type && (!name || x.name === name));
  if (!n) throw new Error(`template ${type} tidak ada`);
  return structuredClone(n);
};

const at = (x, y) => ({ m00: 1, m01: 0, m02: x, m10: 0, m11: 1, m12: y });
const solid = (r, g, b, a = 1) => ({
  type: "SOLID",
  color: { r, g, b, a },
  opacity: 1,
  visible: true,
  blendMode: "NORMAL",
  authoredColor: { space: "DEFAULT", c0: r, c1: g, c2: b, c3: a },
});

const DOC = { sessionID: 0, localID: 0 };
const CANVAS = { sessionID: 0, localID: 1 };

function build(sessionID, frameLocal, rectLocal, textLocal, pasteID, outFile) {
  const G = {
    frame: { sessionID, localID: frameLocal },
    rect: { sessionID, localID: rectLocal },
    text: { sessionID, localID: textLocal },
  };

  const doc = tpl("DOCUMENT");
  doc.guid = DOC;

  const canvas = tpl("CANVAS");
  canvas.guid = CANVAS;
  canvas.parentIndex = { guid: DOC, position: "!" };
  canvas.name = "Page 1";

  const frame = tpl("FRAME", "Login Page");
  frame.guid = G.frame;
  frame.parentIndex = { guid: CANVAS, position: "!" };
  frame.name = "Synthetic Frame";
  frame.size = { x: 360, y: 240 };
  frame.transform = at(0, 0);
  frame.fillPaints = [solid(0.96, 0.97, 0.99)];
  frame.stackMode = "NONE";

  const rect = tpl("ROUNDED_RECTANGLE");
  rect.guid = G.rect;
  rect.parentIndex = { guid: G.frame, position: "!" };
  rect.name = "Card";
  rect.size = { x: 280, y: 90 };
  rect.transform = at(40, 40);
  rect.cornerRadius = 16;
  rect.fillPaints = [solid(0.13, 0.4, 0.93)];

  const text = tpl("TEXT");
  text.guid = G.text;
  text.parentIndex = { guid: G.frame, position: '"' };
  text.name = "Headline";
  text.size = { x: 280, y: 40 };
  text.transform = at(40, 152);
  text.fillPaints = [solid(0.08, 0.09, 0.11)];
  text.fontSize = 28;
  text.fontName = { family: "Inter", style: "Regular", postscript: "" };
  text.textAlignHorizontal = "LEFT";
  text.textAlignVertical = "TOP";
  text.textData = {
    ...text.textData,
    characters: "Halo dari clipboard",
    lines: [
      {
        lineType: "PLAIN",
        styleId: 0,
        indentationLevel: 0,
        sourceDirectionality: "AUTO",
        listStartOffset: 0,
        isFirstLineOfList: false,
      },
    ],
  };
  delete text.derivedTextData;

  const message = { ...template };
  message.sessionID = 0;
  message.pasteID = pasteID;
  message.pasteFileKey = "";
  message.pastePageId = CANVAS;
  message.nodeChanges = [doc, canvas, frame, rect, text];
  message.blobs = [];
  delete message.pasteAssetType;
  delete message.publishedAssetGuids;
  delete message.clipboardSelectionRegions;

  const msgBytes = Buffer.from(compiled.encodeMessage(message));
  const newChunk = zlib.zstdCompressSync(msgBytes);
  const outRaw = Buffer.alloc(12 + 4 + schemaChunk.length + 4 + newChunk.length);
  outRaw.write("fig-kiwi", 0, "latin1");
  outRaw.writeUInt32LE(version, 8);
  outRaw.writeUInt32LE(schemaChunk.length, 12);
  schemaChunk.copy(outRaw, 16);
  outRaw.writeUInt32LE(newChunk.length, 16 + schemaChunk.length);
  newChunk.copy(outRaw, 20 + schemaChunk.length);

  const meta = {
    fileKey: "",
    pasteID,
    dataType: "scene",
    editorType: "design",
    environment: "www.figma.com",
    selectedNodeData: `${sessionID}:${frameLocal}|4|0|0`,
    imageHashes: {},
  };
  const metaB64 = Buffer.from(JSON.stringify(meta) + "\n").toString("base64");
  const body = `<meta charset="utf-8"><span data-metadata="<!--(figmeta)${metaB64}(/figmeta)-->\"></span><span data-buffer="<!--(figma)${outRaw.toString("base64")}(/figma)-->\"></span>`;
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
  console.log(`  -> ${path.basename(outFile)} sessionID=${sessionID} pasteID=${pasteID} (${message.nodeChanges.length} node)`);
}

const base = (Date.now() % 2000000000) + 1;
build(5326, 99101, 99102, 99103, base, path.join(outDir, "v14-session-asli.html"));
build(768326, 1, 2, 3, base + 1, path.join(outDir, "v15-session-baru.html"));
console.log("selesai");
