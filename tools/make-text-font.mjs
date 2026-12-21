// Scene dengan teks dari FONT SUNGGUHAN (TrueType), bukan glyph buatan tangan.
// Skema: dump Figma sebagai template message/schema, node dibuat manual.
//
// Pakai: node tools/make-text-font.mjs <dumpDir> <outHtml> [--font path] [--text "..."] [--size 40]

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import kiwi from "kiwi-schema";
import { loadFont, fontFamily } from "./ttf.mjs";

const args = process.argv.slice(2);
const dumpDir = args[0];
const outFile = args[1];
if (!dumpDir || !outFile) {
  console.error('usage: node tools/make-text-font.mjs <dumpDir> <outHtml> [--font path] [--text "..."] [--size 40]');
  process.exit(1);
}
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const fontPath = opt("font", "C:/Windows/Fonts/segoeui.ttf");
const label = opt("text", "Hello Figma");
const fontSize = Number(opt("size", "40"));

// ---------- baca template ----------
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

// ---------- font ----------
const font = loadFont(fontPath);
const family = fontFamily(fontPath) || "Inter";
const upm = font.unitsPerEm;

// ---------- glyph -> blob ----------
function signedArea(contour) {
  // area dari titik-tegak (abaikan kontrol, cukup untuk menentukan arah)
  let a = 0;
  for (let i = 0; i < contour.length; i++) {
    const p = contour[i].pts[contour[i].pts.length - 1];
    const q = contour[(i + 1) % contour.length].pts[contour[(i + 1) % contour.length].pts.length - 1];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

function encodeBlob(contours) {
  const parts = [];
  const op = (v) => parts.push({ k: "op", v });
  const f = (v) => parts.push({ k: "f", v });
  const pt = (p) => {
    f(p[0]);
    f(p[1]);
  };

  op(0x00);
  for (const segs of contours) {
    if (!segs.length) continue;
    const startPt = segs[0].pts[0];
    op(0x01);
    pt(startPt);
    let last = startPt;
    for (let i = 1; i < segs.length; i++) {
      const s = segs[i];
      if (s.op === "L") {
        op(0x02);
        pt(s.pts[0]);
        last = s.pts[0];
      } else if (s.op === "Q") {
        op(0x03);
        pt(s.pts[0]);
        pt(s.pts[1]);
        last = s.pts[1];
      }
    }
    if (Math.abs(last[0] - startPt[0]) > 1e-6 || Math.abs(last[1] - startPt[1]) > 1e-6) {
      op(0x02);
      pt(startPt);
    }
    op(0x00);
  }

  const size = parts.reduce((n, p) => n + (p.k === "op" ? 1 : 4), 0);
  const buf = Buffer.alloc(size);
  let o = 0;
  for (const p of parts) {
    if (p.k === "op") {
      buf.writeUInt8(p.v, o);
      o += 1;
    } else {
      buf.writeFloatLE(p.v, o);
      o += 4;
    }
  }
  return buf;
}

function glyphToBlob(ch) {
  const gid = font.charToGlyph(ch);
  if (!gid) return null;
  const contours = font.glyphContours(gid).map((segs) =>
    segs.map((s) => ({ op: s.op, pts: s.pts.map(([x, y]) => [x / upm, y / upm]) })),
  );
  if (!contours.length) return null;
  return encodeBlob(contours);
}

// ---------- layout satu baris ----------
const lineHeight = fontSize * 1.25;
const ascentPx = (font.ascender / upm) * fontSize;
const descentPx = (-font.descender / upm) * fontSize;
const baselineY = (lineHeight - (ascentPx + descentPx)) / 2 + ascentPx;

const blobs = [];
const glyphs = [];
const logical = [];
let penX = 0;
let missing = [];

for (let i = 0; i < label.length; i++) {
  const ch = label[i];
  const gid = font.charToGlyph(ch);
  const advEm = font.advanceWidth(gid) / upm;

  if (ch !== " ") {
    const blob = glyphToBlob(ch);
    if (!blob) {
      missing.push(ch);
    } else {
      blobs.push({ bytes: blob });
      glyphs.push({
        commandsBlob: blobs.length - 1,
        position: { x: penX, y: baselineY },
        fontSize,
        firstCharacter: i,
        advance: advEm,
        rotation: 0,
      });
    }
  }

  logical.push(penX);
  penX += advEm * fontSize;
}

const textWidth = penX;

// ---------- scene ----------
const DOC = { sessionID: 0, localID: 0 };
const CANVAS = { sessionID: 0, localID: 1 };
const SESSION = 5326;
const G = {
  frame: { sessionID: SESSION, localID: 99401 },
  text: { sessionID: SESSION, localID: 99402 },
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

const doc = tpl("DOCUMENT");
doc.guid = DOC;

const canvas = tpl("CANVAS");
canvas.guid = CANVAS;
canvas.parentIndex = { guid: DOC, position: "!" };
canvas.name = "Page 1";

const frame = tpl("FRAME", "Login Page");
frame.guid = G.frame;
frame.parentIndex = { guid: CANVAS, position: "!" };
frame.name = `${family} Text`;
frame.size = { x: Math.ceil(textWidth) + 80, y: Math.ceil(lineHeight) + 80 };
frame.transform = at(0, 0);
frame.fillPaints = [solid(1, 1, 1)];
frame.stackMode = "NONE";

const text = tpl("TEXT", "Text");
text.guid = G.text;
text.parentIndex = { guid: G.frame, position: "!" };
text.name = label;
text.size = { x: textWidth, y: lineHeight };
text.transform = at(40, 40);
text.fontSize = fontSize;
text.lineHeight = { value: lineHeight, units: "PIXELS" };
text.fontName = { family, style: "Regular", postscript: "" };
text.textAlignHorizontal = "LEFT";
text.textAlignVertical = "TOP";
text.textAutoResize = "NONE";
text.fillPaints = [solid(0, 0, 0)];
text.textData = {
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
};
text.derivedTextData = {
  layoutSize: { x: textWidth, y: lineHeight },
  baselines: [
    {
      position: { x: 0, y: baselineY },
      width: textWidth,
      lineY: 0,
      lineHeight,
      lineAscent: ascentPx,
      firstCharacter: 0,
      endCharacter: label.length,
    },
  ],
  glyphs,
  fontMetaData: [
    {
      key: { family, style: "Regular", postscript: "" },
      fontLineHeight: (font.ascender - font.descender + font.lineGap) / upm,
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

// ---------- encode ----------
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

fs.writeFileSync(outFile, out, "utf8");
console.log(`ditulis ${outFile}`);
console.log(`font=${family} size=${fontSize} teks="${label}" glyph=${glyphs.length} blob=${blobs.length} lebar=${textWidth.toFixed(1)}px`);
if (missing.length) console.log("huruf tanpa glyph:", [...new Set(missing)].join(" "));
