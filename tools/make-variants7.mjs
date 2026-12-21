// v17: teks 100% sintetis. Glyph outline dibuat sendiri dari segmen garis,
// derivedTextData dihitung manual. Tidak memakai blob/font dari dump.
//
// Huruf yang didukung: H E L O (garis lurus saja, tanpa kurva).
// Pakai: node tools/make-variants7.mjs <dumpDir> <outDir>

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import kiwi from "kiwi-schema";

const [dumpDir, outDir] = process.argv.slice(2);
if (!dumpDir || !outDir) {
  console.error("usage: node tools/make-variants7.mjs <dumpDir> <outDir>");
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

// ---------- authoring glyph ----------
// Ruang em: x 0..1 (lebar huruf 0.62), y 0..1 naik ke atas dari baseline.
const CAP = 0.7; // cap height
const W = 0.62;

// tiap glyph: array subpath, tiap subpath array titik [x,y]
const GLYPHS = {
  H: [
    [
      [0.0, 0.0],
      [0.0, CAP],
      [0.12, CAP],
      [0.12, 0.4],
      [0.5, 0.4],
      [0.5, CAP],
      [W, CAP],
      [W, 0.0],
      [0.5, 0.0],
      [0.5, 0.28],
      [0.12, 0.28],
      [0.12, 0.0],
    ],
  ],
  E: [
    [
      [0.0, 0.0],
      [0.0, CAP],
      [0.55, CAP],
      [0.55, 0.58],
      [0.13, 0.58],
      [0.13, 0.4],
      [0.48, 0.4],
      [0.48, 0.3],
      [0.13, 0.3],
      [0.13, 0.12],
      [0.58, 0.12],
      [0.58, 0.0],
    ],
  ],
  L: [
    [
      [0.0, 0.0],
      [0.0, CAP],
      [0.13, CAP],
      [0.13, 0.12],
      [0.55, 0.12],
      [0.55, 0.0],
    ],
  ],
  // O memakai pendekatan oktagon (tanpa kurva) supaya tetap parse-safe
  O: [
    [
      [0.16, 0.0],
      [0.46, 0.0],
      [W, 0.3],
      [W, CAP - 0.3],
      [0.46, CAP],
      [0.16, CAP],
      [0.0, CAP - 0.3],
      [0.0, 0.3],
    ],
  ],
};

function encodeGlyph(subpaths) {
  const parts = [];
  const op = (v) => parts.push({ kind: "op", v });
  const f = (v) => parts.push({ kind: "f", v });
  const point = (p) => {
    f(p[0]);
    f(p[1]);
  };

  op(0x00); // mulai
  for (const pts of subpaths) {
    for (let i = 0; i < pts.length; i++) {
      op(i === 0 ? 0x01 : 0x02);
      point(pts[i]);
    }
    // contour wajib ditutup eksplisit: lineTo kembali ke titik awal sebelum 0x00
    const first = pts[0];
    const last = pts[pts.length - 1];
    if (Math.abs(first[0] - last[0]) > 1e-6 || Math.abs(first[1] - last[1]) > 1e-6) {
      op(0x02);
      point(first);
    }
    op(0x00); // tutup subpath
  }

  const buf = Buffer.alloc(parts.reduce((n, p) => n + (p.kind === "op" ? 1 : 4), 0));
  let o = 0;
  for (const p of parts) {
    if (p.kind === "op") {
      buf.writeUInt8(p.v, o);
      o += 1;
    } else {
      buf.writeFloatLE(p.v, o);
      o += 4;
    }
  }
  return buf;
}

// ---------- scene ----------
const DOC = { sessionID: 0, localID: 0 };
const CANVAS = { sessionID: 0, localID: 1 };
const SESSION = 5326;
const G = {
  frame: { sessionID: SESSION, localID: 99301 },
  text: { sessionID: SESSION, localID: 99302 },
};
const pasteID = (Date.now() % 2000000000) + 1;

const at = (x, y) => ({ m00: 1, m01: 0, m02: x, m10: 0, m11: 1, m12: y });
const solid = (r, g, b, a = 1) => ({
  type: "SOLID",
  color: { r, g, b, a },
  opacity: 1,
  visible: true,
  blendMode: "NORMAL",
  authoredColor: { space: "DEFAULT", c0: r, c1: g, c2: b, c3: a },
});

const word = "HELLO";
const fontSize = 48;
const lineHeight = fontSize * 1.2;
const advanceEm = 0.72; // lebar huruf + tracking
const originX = 40;
const originY = 40;

// baseline & glyph manual
const blobs = [];
const glyphs = [];
const logical = [];

const baselineY = (lineHeight + fontSize * 0.7) / 2 - 4; // kira-kira center vertikal

let x = 0;
for (let i = 0; i < word.length; i++) {
  const ch = word[i];
  const def = GLYPHS[ch];
  if (!def) throw new Error(`huruf ${ch} belum dibuat`);
  const blob = encodeGlyph(def);
  blobs.push({ bytes: blob });
  glyphs.push({
    commandsBlob: blobs.length - 1,
    position: { x, y: baselineY },
    fontSize,
    firstCharacter: i,
    advance: advanceEm,
    rotation: 0,
  });
  logical.push(x);
  x += advanceEm * fontSize;
}

const textWidth = word.length * advanceEm * fontSize;
const textHeight = lineHeight;

const doc = tpl("DOCUMENT");
doc.guid = DOC;

const canvas = tpl("CANVAS");
canvas.guid = CANVAS;
canvas.parentIndex = { guid: DOC, position: "!" };
canvas.name = "Page 1";

const frame = tpl("FRAME", "Login Page");
frame.guid = G.frame;
frame.parentIndex = { guid: CANVAS, position: "!" };
frame.name = "Synthetic Text Frame";
frame.size = { x: 420, y: 160 };
frame.transform = at(0, 0);
frame.fillPaints = [solid(1, 1, 1)];
frame.stackMode = "NONE";

const text = tpl("TEXT", "Text");
text.guid = G.text;
text.parentIndex = { guid: G.frame, position: "!" };
text.name = "HELLO";
text.size = { x: textWidth, y: textHeight };
text.transform = at(originX, originY);
text.fontSize = fontSize;
text.lineHeight = { value: lineHeight, units: "PIXELS" };
text.textAlignHorizontal = "LEFT";
text.textAlignVertical = "TOP";
text.textAutoResize = "NONE";
text.fillPaints = [solid(0, 0, 0)];
text.textData = {
  characters: word,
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
text.derivedTextData = {
  layoutSize: { x: textWidth, y: textHeight },
  baselines: [
    {
      position: { x: 0, y: baselineY },
      width: textWidth,
      lineY: 0,
      lineHeight,
      lineAscent: fontSize * 0.7,
      firstCharacter: 0,
      endCharacter: word.length,
    },
  ],
  glyphs,
  fontMetaData: [
    {
      key: { family: "Inter", style: "Regular", postscript: "" },
      fontLineHeight: 1.2,
      fontStyle: "NORMAL",
      fontWeight: 400,
    },
  ],
  truncationStartIndex: -1,
  truncatedHeight: -1,
  logicalIndexToCharacterOffsetMap: logical,
};

const message = { ...template };
message.sessionID = 0;
message.pasteID = pasteID;
message.pasteFileKey = "";
message.pastePageId = CANVAS;
message.nodeChanges = [doc, canvas, frame, text];
message.blobs = blobs;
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
  selectedNodeData: `${G.frame.sessionID}:${G.frame.localID}|4|0|0`,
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

const outFile = path.join(outDir, "v17-synthetic-text.html");
fs.writeFileSync(outFile, out, "utf8");
console.log(`ditulis ${outFile}`);
console.log(`pasteID=${pasteID} teks="${word}" glyph=${glyphs.length} blob=${blobs.length}`);
