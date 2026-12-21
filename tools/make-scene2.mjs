// Buat scene minimal dengan meniru semua field message-level dari dump valid,
// hanya nodeChanges yang diganti. Ini menghindari field wajib yang terlewat.
//
// Pakai: node tools/make-scene2.mjs <dumpDir> <outHtml> [--text "Halo"]

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import kiwi from "kiwi-schema";

const [dumpDir, outFile, flag, textArg] = process.argv.slice(2);
if (!dumpDir || !outFile) {
  console.error('usage: node tools/make-scene2.mjs <dumpDir> <outHtml> [--text "Halo"]');
  process.exit(1);
}
const label = flag === "--text" && textArg ? textArg : "Halo Figma";

const html = fs.readFileSync(path.join(dumpDir, "HTML_Format.txt"), "utf8");
const metaSrc = /<!--\(figmeta\)([\s\S]*?)\(\/figmeta\)-->/.exec(html)[1].trim();
const b64 = /<!--\(figma\)([\s\S]*?)\(\/figma\)-->/.exec(html)[1].trim();
const raw = Buffer.from(b64, "base64");
const version = raw.readUInt32LE(8);
const l0 = raw.readUInt32LE(12);
const schemaChunk = raw.subarray(16, 16 + l0);
const l1 = raw.readUInt32LE(16 + l0);
const msgChunk = raw.subarray(20 + l0, 20 + l0 + l1);

const compiled = kiwi.compileSchema(kiwi.decodeBinarySchema(zlib.inflateRawSync(schemaChunk)));
const template = compiled.decodeMessage(zlib.zstdDecompressSync(msgChunk));

// --- identitas node
const S = template.sessionID || 5326;
const id = (localID) => ({ sessionID: S, localID });
const G = {
  doc: id(0),
  canvas: id(1),
  frame: id(90001),
  rect: id(90002),
  text: id(90003),
};

const ident = { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 };
const at = (x, y) => ({ m00: 1, m01: 0, m02: x, m10: 0, m11: 1, m12: y });
const solid = (r, g, b, a = 1) => ({
  type: "SOLID",
  color: { r, g, b, a },
  opacity: 1,
  visible: true,
  blendMode: "NORMAL",
  authoredColor: { space: "DEFAULT", c0: r, c1: g, c2: b, c3: a },
});
const parentOf = (g, position = "!") => ({ guid: g, position });

const nodes = [
  {
    guid: G.doc,
    phase: "CREATED",
    type: "DOCUMENT",
    name: "Document",
    visible: true,
    opacity: 1,
    transform: ident,
  },
  {
    guid: G.canvas,
    phase: "CREATED",
    parentIndex: parentOf(G.doc),
    type: "CANVAS",
    name: "Page 1",
    visible: true,
    opacity: 1,
    transform: ident,
    backgroundOpacity: 1,
    backgroundEnabled: true,
  },
  {
    guid: G.frame,
    phase: "CREATED",
    parentIndex: parentOf(G.canvas),
    type: "FRAME",
    name: "Synthesized Frame",
    visible: true,
    opacity: 1,
    autoRename: false,
    size: { x: 360, y: 240 },
    transform: at(0, 0),
    strokeWeight: 1,
    strokeAlign: "INSIDE",
    strokeJoin: "MITER",
    fillPaints: [solid(0.94, 0.95, 0.97)],
    stackMode: "NONE",
    frameMaskDisabled: true,
  },
  {
    guid: G.rect,
    phase: "CREATED",
    parentIndex: parentOf(G.frame),
    type: "ROUNDED_RECTANGLE",
    name: "Card",
    visible: true,
    opacity: 1,
    size: { x: 200, y: 120 },
    transform: at(80, 60),
    cornerRadius: 12,
    strokeWeight: 1,
    strokeAlign: "INSIDE",
    strokeJoin: "MITER",
    fillPaints: [solid(0.15, 0.4, 0.93)],
    frameMaskDisabled: true,
  },
  {
    guid: G.text,
    phase: "CREATED",
    parentIndex: parentOf(G.frame),
    type: "TEXT",
    name: "Label",
    visible: true,
    opacity: 1,
    size: { x: 200, y: 32 },
    transform: at(80, 24),
    strokeWeight: 1,
    strokeAlign: "OUTSIDE",
    strokeJoin: "MITER",
    fillPaints: [solid(0.1, 0.1, 0.1)],
    fontSize: 24,
    fontName: { family: "Inter", style: "Regular", postscript: "" },
    textAlignHorizontal: "CENTER",
    textAlignVertical: "CENTER",
    lineHeight: { value: 28, units: "PIXELS" },
    textData: {
      characters: label,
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
    },
    textAutoResize: "WIDTH_AND_HEIGHT",
    autoRename: true,
    fontVariantCommonLigatures: true,
    fontVariantContextualLigatures: true,
  },
];

// Tiru semua field message-level dari template, ganti isinya.
const message = { ...template };
message.nodeChanges = nodes;
message.blobs = [];
// arahkan paste ke root frame baru supaya seleksi masuk akal
message.pasteID = template.pasteID;
message.selectedNodeData = undefined;

const msgBytes = Buffer.from(compiled.encodeMessage(message));
const newChunk = zlib.zstdCompressSync(msgBytes);
const outRaw = Buffer.alloc(12 + 4 + schemaChunk.length + 4 + newChunk.length);
outRaw.write("fig-kiwi", 0, "latin1");
outRaw.writeUInt32LE(version, 8);
outRaw.writeUInt32LE(schemaChunk.length, 12);
schemaChunk.copy(outRaw, 16);
outRaw.writeUInt32LE(newChunk.length, 16 + schemaChunk.length);
newChunk.copy(outRaw, 20 + schemaChunk.length);

const meta = JSON.parse(Buffer.from(metaSrc, "base64").toString("utf8"));
meta.selectedNodeData = `${G.frame.sessionID}:${G.frame.localID}|4|0|0`;
meta.imageHashes = {};
const metaB64 = Buffer.from(JSON.stringify(meta) + "\n").toString("base64");
const figB64 = outRaw.toString("base64");

const body = `<meta charset="utf-8"><span data-metadata="<!--(figmeta)${metaB64}(/figmeta)-->"></span><span data-buffer="<!--(figma)${figB64}(/figma)-->"></span>`;
const prefix = "<html>\r\n<body>\r\n<!--StartFragment-->";
const suffix = "<!--EndFragment-->\r\n</body>\r\n</html>";
const header = (o) =>
  `Version:0.9\r\nStartHTML:${String(o.a).padStart(10, "0")}\r\nEndHTML:${String(o.b).padStart(10, "0")}\r\nStartFragment:${String(o.c).padStart(10, "0")}\r\nEndFragment:${String(o.d).padStart(10, "0")}\r\n`;

let o = { a: 0, b: 0, c: 0, d: 0 };
let out = "";
for (let i = 0; i < 3; i++) {
  const h = header(o);
  const a = h.length;
  const c = a + prefix.length;
  const d = c + body.length;
  const b = d + suffix.length;
  o = { a, b, c, d };
  out = h + prefix + body + suffix;
}

fs.writeFileSync(outFile, out, "utf8");
console.log(`ditulis ${outFile}; node=${nodes.length}; payload=${outRaw.length}`);
