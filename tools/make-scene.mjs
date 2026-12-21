// Buat payload clipboard Figma dari nol: scene minimal FRAME + RECTANGLE + TEXT.
// Pakai: node tools/make-scene.mjs <outHtml> [--text "Halo Figma"]

import fs from "node:fs";
import zlib from "node:zlib";
import kiwi from "kiwi-schema";

const [outFile, flagText, textValue] = process.argv.slice(2);
if (!outFile) {
  console.error('usage: node tools/make-scene.mjs <outHtml> [--text "Halo"]');
  process.exit(1);
}
const label = flagText === "--text" && textValue ? textValue : "Halo Figma";

// --- buat scene baru secara terstruktur
const T = {
  doc: { sessionID: 1, localID: 1 },
  canvas: { sessionID: 1, localID: 2 },
  frame: { sessionID: 1, localID: 3 },
  rect: { sessionID: 1, localID: 4 },
  text: { sessionID: 1, localID: 5 },
};

const guid = (g) => ({ sessionID: g.sessionID, localID: g.localID });
const ident = { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 };
const translate = (x, y) => ({ m00: 1, m01: 0, m02: x, m10: 0, m11: 1, m12: y });
const solid = (r, g, b, a = 1) => ({
  type: "SOLID",
  color: { r, g, b, a },
  opacity: 1,
  visible: true,
  blendMode: "NORMAL",
  authoredColor: { space: "DEFAULT", c0: r, c1: g, c2: b, c3: a },
});
const parent = (g, pos = "!") => ({ guid: guid(g), position: pos });

const common = (type, id, name, extra) => ({
  guid: guid(id),
  phase: "CREATED",
  type,
  name,
  visible: true,
  opacity: 1,
  ...extra,
});

const nodes = [
  common("DOCUMENT", T.doc, "Document", { transform: ident }),
  common("CANVAS", T.canvas, "Page 1", {
    parentIndex: parent(T.doc),
    transform: ident,
    backgroundOpacity: 1,
    backgroundEnabled: true,
  }),
  common("FRAME", T.frame, "Synthesized Frame", {
    parentIndex: parent(T.canvas),
    size: { x: 360, y: 240 },
    transform: translate(0, 0),
    strokeWeight: 1,
    strokeAlign: "INSIDE",
    strokeJoin: "MITER",
    fillPaints: [solid(0.94, 0.95, 0.97)],
    stackMode: "NONE",
    frameMaskDisabled: true,
  }),
  common("ROUNDED_RECTANGLE", T.rect, "Card", {
    parentIndex: parent(T.frame),
    size: { x: 200, y: 120 },
    transform: translate(80, 60),
    strokeWeight: 1,
    strokeAlign: "INSIDE",
    strokeJoin: "MITER",
    cornerRadius: 12,
    fillPaints: [solid(0.15, 0.4, 0.93)],
  }),
  common("TEXT", T.text, "Label", {
    parentIndex: parent(T.frame),
    size: { x: 200, y: 32 },
    transform: translate(80, 24),
    strokeWeight: 1,
    strokeAlign: "OUTSIDE",
    strokeJoin: "MITER",
    fillPaints: [solid(0.1, 0.1, 0.1)],
    fontSize: 24,
    fontName: { family: "Inter", style: "Regular", postscript: "" },
    textAlignHorizontal: "CENTER",
    textAlignVertical: "CENTER",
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
    textAutoResize: "NONE",
    autoRename: true,
  }),
];

const message = {
  type: "NODE_CHANGES",
  sessionID: 0,
  pasteID: 424242,
  pastePageId: { sessionID: 3312, localID: 2 },
  nodeChanges: nodes,
  blobs: [],
};

// --- encode kiwi. Schema diambil dari dump valid (schema ikut payload, bukan karya turunan)
const htmlSource = fs.readFileSync("spikes/clipboard-dump/out/20261221-004941/HTML_Format.txt", "utf8");
const srcB64 = /<!--\(figma\)([\s\S]*?)\(\/figma\)-->/.exec(htmlSource)[1].trim();
const srcRaw = Buffer.from(srcB64, "base64");
const srcChunk0Len = srcRaw.readUInt32LE(12);
const schemaChunk = srcRaw.subarray(16, 16 + srcChunk0Len);
const version = srcRaw.readUInt32LE(8);

const schema = kiwi.decodeBinarySchema(zlib.inflateRawSync(schemaChunk));
const compiled = kiwi.compileSchema(schema);

const msgBytes = Buffer.from(compiled.encodeMessage(message));
const msgChunk = zlib.zstdCompressSync(msgBytes);
const raw = Buffer.alloc(12 + 4 + schemaChunk.length + 4 + msgChunk.length);
raw.write("fig-kiwi", 0, "latin1");
raw.writeUInt32LE(version, 8);
raw.writeUInt32LE(schemaChunk.length, 12);
schemaChunk.copy(raw, 16);
raw.writeUInt32LE(msgChunk.length, 16 + schemaChunk.length);
msgChunk.copy(raw, 20 + schemaChunk.length);

const meta = {
  fileKey: "",
  pasteID: 424242,
  dataType: "scene",
  editorType: "design",
  environment: "www.figma.com",
  selectedNodeData: `${T.frame.sessionID}:${T.frame.localID}|4|0|0`,
  imageHashes: {},
};
const metaB64 = Buffer.from(JSON.stringify(meta) + "\n").toString("base64");
const figB64 = raw.toString("base64");

const body = `<meta charset="utf-8"><span data-metadata="<!--(figmeta)${metaB64}(/figmeta)-->"></span><span data-buffer="<!--(figma)${figB64}(/figma)-->"></span>`;
const prefix = "<html>\r\n<body>\r\n<!--StartFragment-->";
const suffix = "<!--EndFragment-->\r\n</body>\r\n</html>";
const headerTemplate = (o) =>
  `Version:0.9\r\nStartHTML:${String(o.startHtml).padStart(10, "0")}\r\nEndHTML:${String(o.endHtml).padStart(10, "0")}\r\nStartFragment:${String(o.startFrag).padStart(10, "0")}\r\nEndFragment:${String(o.endFrag).padStart(10, "0")}\r\n`;

let offsets = { startHtml: 0, endHtml: 0, startFrag: 0, endFrag: 0 };
let out = "";
for (let i = 0; i < 3; i++) {
  const header = headerTemplate(offsets);
  const startHtml = header.length;
  const startFrag = startHtml + prefix.length;
  const endFrag = startFrag + body.length;
  const endHtml = endFrag + suffix.length;
  offsets = { startHtml, endHtml, startFrag, endFrag };
  out = header + prefix + body + suffix;
}

fs.writeFileSync(outFile, out, "utf8");
console.log(`scene ditulis: ${outFile}`);
console.log(`payload ${raw.length} bytes, node ${nodes.length}, teks "${label}"`);
