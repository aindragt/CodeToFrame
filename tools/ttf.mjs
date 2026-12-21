// Parser TTF minimal tanpa dependensi: head, hhea, maxp, hmtx, cmap(format 4), loca, glyf, name.
// Hanya glyph sederhana (bukan komposit). Cukup untuk teks Latin dasar.
//
// Pakai: import { loadFont } from "./ttf.mjs"

import fs from "node:fs";

const u16 = (b, o) => b.readUInt16BE(o);
const i16 = (b, o) => b.readInt16BE(o);
const u32 = (b, o) => b.readUInt32BE(o);

export function loadFont(filePath) {
  const buf = fs.readFileSync(filePath);

  if (u32(buf, 0) !== 0x00010000 && buf.subarray(0, 4).toString("latin1") !== "true") {
    throw new Error("bukan TrueType sfnt (CFF/OTF belum didukung)");
  }

  const numTables = u16(buf, 4);
  const tables = {};
  for (let i = 0; i < numTables; i++) {
    const rec = 12 + i * 16;
    const tag = buf.subarray(rec, rec + 4).toString("latin1");
    tables[tag] = { offset: u32(buf, rec + 8), length: u32(buf, rec + 12) };
  }
  for (const need of ["head", "hhea", "maxp", "hmtx", "cmap", "loca", "glyf"]) {
    if (!tables[need]) throw new Error(`tabel ${need} tidak ada`);
  }

  const head = tables.head.offset;
  const unitsPerEm = u16(buf, head + 18);
  const indexToLocFormat = i16(buf, head + 50);

  const hhea = tables.hhea.offset;
  const ascender = i16(buf, hhea + 4);
  const descender = i16(buf, hhea + 6);
  const lineGap = i16(buf, hhea + 8);
  const numOfLongHorMetrics = u16(buf, hhea + 34);

  const numGlyphs = u16(buf, tables.maxp.offset + 4);

  // loca
  const locaOff = tables.loca.offset;
  const glyphOffsets = (i) =>
    indexToLocFormat === 0
      ? u16(buf, locaOff + i * 2) * 2
      : u32(buf, locaOff + i * 4);
  const loca = new Uint32Array(numGlyphs + 1);
  for (let i = 0; i <= numGlyphs; i++) loca[i] = glyphOffsets(i);

  // hmtx
  const hmtxOff = tables.hmtx.offset;
  const advanceWidth = (gid) => {
    const idx = Math.min(gid, numOfLongHorMetrics - 1);
    return u16(buf, hmtxOff + idx * 4);
  };

  // cmap: pilih subtable format 4 (unicode BMP)
  const cmapOff = tables.cmap.offset;
  const numSub = u16(buf, cmapOff + 2);
  let sub = -1;
  for (let i = 0; i < numSub; i++) {
    const rec = cmapOff + 4 + i * 8;
    const platformID = u16(buf, rec);
    const encodingID = u16(buf, rec + 2);
    const off = u32(buf, rec + 4);
    const format = u16(buf, cmapOff + off);
    if (format === 4 && ((platformID === 3 && (encodingID === 1 || encodingID === 10)) || platformID === 0)) {
      sub = cmapOff + off;
      break;
    }
  }
  if (sub < 0) throw new Error("subtable cmap format 4 tidak ditemukan");

  const segCountX2 = u16(buf, sub + 6);
  const segCount = segCountX2 / 2;
  const endCodes = sub + 14;
  const startCodes = endCodes + segCountX2 + 2;
  const idDeltas = startCodes + segCountX2;
  const idRangeOffsets = idDeltas + segCountX2;

  function gidForCodePoint(cp) {
    if (cp > 0xffff) return 0;
    for (let i = 0; i < segCount; i++) {
      const end = u16(buf, endCodes + i * 2);
      if (cp > end) continue;
      const start = u16(buf, startCodes + i * 2);
      if (cp < start) return 0;
      const delta = i16(buf, idDeltas + i * 2);
      const rangeOffset = u16(buf, idRangeOffsets + i * 2);
      if (rangeOffset === 0) return (cp + delta) & 0xffff;
      const addr = idRangeOffsets + i * 2 + rangeOffset + (cp - start) * 2;
      if (addr + 2 > buf.length) return 0;
      const g = u16(buf, addr);
      return g === 0 ? 0 : (g + delta) & 0xffff;
    }
    return 0;
  }

  // glyf sederhana -> subpath (on/off curve dikonversi jadi segmen garis/kuadrat)
  const glyfOff = tables.glyf.offset;
  const cache = new Map();

  function glyphContours(gid) {
    if (cache.has(gid)) return cache.get(gid);
    const start = glyfOff + loca[gid];
    const end = glyfOff + loca[gid + 1];
    if (end <= start) {
      cache.set(gid, []);
      return [];
    }
    const numberOfContours = i16(buf, start);
    if (numberOfContours < 0) {
      // komposit: tidak didukung
      cache.set(gid, []);
      return [];
    }

    let p = start + 10;
    const endPts = [];
    for (let i = 0; i < numberOfContours; i++) endPts.push(u16(buf, p + i * 2));
    p += numberOfContours * 2;

    const instructionLength = u16(buf, p);
    p += 2 + instructionLength;

    const numPoints = numberOfContours ? endPts[numberOfContours - 1] + 1 : 0;
    const flags = new Uint8Array(numPoints);
    for (let i = 0; i < numPoints; ) {
      const f = buf[p++];
      flags[i++] = f;
      if (f & 0x08) {
        let repeat = buf[p++];
        while (repeat-- > 0 && i < numPoints) flags[i++] = f;
      }
    }

    const xs = new Int32Array(numPoints);
    let x = 0;
    for (let i = 0; i < numPoints; i++) {
      const f = flags[i];
      if (f & 0x02) {
        const v = buf[p++];
        x += f & 0x10 ? v : -v;
      } else if (!(f & 0x10)) {
        x += i16(buf, p);
        p += 2;
      }
      xs[i] = x;
    }
    const ys = new Int32Array(numPoints);
    let y = 0;
    for (let i = 0; i < numPoints; i++) {
      const f = flags[i];
      if (f & 0x04) {
        const v = buf[p++];
        y += f & 0x20 ? v : -v;
      } else if (!(f & 0x20)) {
        y += i16(buf, p);
        p += 2;
      }
      ys[i] = y;
    }

    // pecah per kontur, konversi ke daftar segmen
    const contours = [];
    let first = 0;
    for (const lastPt of endPts) {
      const pts = [];
      for (let i = first; i <= lastPt; i++) {
        pts.push({ x: xs[i], y: ys[i], on: (flags[i] & 0x01) !== 0 });
      }
      first = lastPt + 1;
      contours.push(normalizeContour(pts));
    }

    cache.set(gid, contours);
    return contours;
  }

  // Kontur TrueType ke daftar { op: "M"|"L"|"Q", pts: [[x,y],...] } dalam unit font.
  function normalizeContour(pts) {
    let n = pts.length;
    if (!n) return [];

    // pastikan mulai dari titik on-curve
    let startIdx = pts.findIndex((p) => p.on);
    if (startIdx < 0) {
      // semua off-curve: titik tengah dua titik pertama jadi awal
      const a = pts[0];
      const b = pts[1];
      pts = [{ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, on: true }, ...pts];
      startIdx = 0;
      n = pts.length;
    }

    const seq = [];
    for (let i = 0; i <= n; i++) seq.push(pts[(startIdx + i) % n]);

    const out = [{ op: "M", pts: [[seq[0].x, seq[0].y]] }];
    let control = null;

    for (let i = 1; i < seq.length; i++) {
      const p = seq[i];
      if (p.on) {
        if (control) {
          out.push({ op: "Q", pts: [[control.x, control.y], [p.x, p.y]] });
          control = null;
        } else {
          out.push({ op: "L", pts: [[p.x, p.y]] });
        }
      } else {
        if (control) {
          const mid = { x: (control.x + p.x) / 2, y: (control.y + p.y) / 2 };
          out.push({ op: "Q", pts: [[control.x, control.y], [mid.x, mid.y]] });
        }
        control = p;
      }
    }
    if (control) {
      const startPt = seq[0];
      out.push({ op: "Q", pts: [[control.x, control.y], [startPt.x, startPt.y]] });
    }
    return out;
  }

  function charToGlyph(ch) {
    return gidForCodePoint(ch.codePointAt(0));
  }

  return {
    unitsPerEm,
    ascender,
    descender,
    lineGap,
    numGlyphs,
    advanceWidth,
    glyphContours,
    charToGlyph,
    scaleEm: (v) => v / unitsPerEm,
  };
}

// Nama keluarga font dari tabel name (nameID 1), bila ada.
export function fontFamily(filePath) {
  try {
    const buf = fs.readFileSync(filePath);
    const numTables = u16(buf, 4);
    let nameOff = -1;
    for (let i = 0; i < numTables; i++) {
      const rec = 12 + i * 16;
      if (buf.subarray(rec, rec + 4).toString("latin1") === "name") {
        nameOff = u32(buf, rec + 8);
        break;
      }
    }
    if (nameOff < 0) return null;
    const count = u16(buf, nameOff + 2);
    const stringOffset = u16(buf, nameOff + 4);
    let fallback = null;
    for (let i = 0; i < count; i++) {
      const rec = nameOff + 6 + i * 12;
      const platformID = u16(buf, rec);
      const nameID = u16(buf, rec + 6);
      const length = u16(buf, rec + 8);
      const off = u16(buf, rec + 10);
      if (nameID !== 1) continue;
      const start = nameOff + stringOffset + off;
      const raw = buf.subarray(start, start + length);
      const value =
        platformID === 3 || platformID === 0
          ? (() => {
              let s = "";
              for (let k = 0; k + 1 < raw.length; k += 2) s += String.fromCharCode(u16(raw, k));
              return s;
            })()
          : raw.toString("latin1");
      if (platformID === 3) return value;
      if (fallback === null) fallback = value;
    }
    return fallback;
  } catch {
    return null;
  }
}
