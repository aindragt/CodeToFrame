// Ubah elemen DOM (dengan computed style) menjadi deskripsi scene untuk WASM.
//
// Dimuat sebagai classic script; lihat catatan di wasm.js.
//
// Prinsipnya: ambil apa yang benar-benar terlihat, dalam koordinat halaman, lalu
// susun ulang sebagai kumpulan frame/rect/text. Yang tidak bisa direpresentasikan
// dengan jujur dilewati, bukan ditebak.

(() => {
  const NS = (globalThis.CodeToFrame = globalThis.CodeToFrame ?? {});

  const MAX_DEPTH = 48;
  const MAX_NODES = 2000;

/** Nilai px dari computed style, atau 0 bila bukan angka. */
function px(value) {
  if (!value || value === "auto" || value === "normal") return 0;
  const n = parseFloat(value);
  return Number.isFinite(n) ? n : 0;
}

/**
 * "rgb(1, 2, 3)" / "rgba(1, 2, 3, 0.5)" / "#fff" -> { hex, alpha }
 *
 * Transparent colours return null unless `keepTransparent` is set; gradient
 * stops need the alpha-0 endpoints (`transparent`, `rgba(..., 0)`), while a
 * transparent background means "no fill".
 */
function parseColor(value, keepTransparent = false) {
  if (!value) return null;
  const v = value.trim().toLowerCase();

  if (v === "transparent") return keepTransparent ? { hex: "#000000", alpha: 0 } : null;

  const rgb = /^rgba?\(([^)]+)\)$/.exec(v);
  if (rgb) {
    const parts = rgb[1].split(/[,\s/]+/).filter(Boolean);
    const r = Number(parts[0]);
    const g = Number(parts[1]);
    const b = Number(parts[2]);
    const a = parts.length > 3 ? Number(parts[3]) : 1;
    if (![r, g, b, a].every(Number.isFinite)) return null;
    if (a === 0 && !keepTransparent) return null;
    return { hex: toHex(r, g, b), alpha: a };
  }

  const h6 = /^#([0-9a-f]{6})$/.exec(v);
  if (h6) return { hex: "#" + h6[1], alpha: 1 };

  const h3 = /^#([0-9a-f]{3})$/.exec(v);
  if (h3) {
    const [r, g, b] = h3[1].split("");
    return { hex: "#" + r + r + g + g + b + b, alpha: 1 };
  }

  return null;
}

/** parseColor result -> "#rrggbb" or "#rrggbbaa" when translucent. */
function hexWithAlpha(c) {
  if (!c) return null;
  if (c.alpha >= 0.999) return c.hex;
  const a = Math.max(0, Math.min(255, Math.round(c.alpha * 255)));
  return c.hex + a.toString(16).padStart(2, "0");
}

/**
 * One entry per visible side of a CSS border: `{ w, style, color }`, or null.
 * Sides with width 0, style none/hidden or a transparent colour are dropped.
 */
function borderSides(style) {
  const keys = [
    ["borderTopWidth", "borderTopStyle", "borderTopColor"],
    ["borderRightWidth", "borderRightStyle", "borderRightColor"],
    ["borderBottomWidth", "borderBottomStyle", "borderBottomColor"],
    ["borderLeftWidth", "borderLeftStyle", "borderLeftColor"],
  ];
  const sides = [null, null, null, null];
  for (let i = 0; i < 4; i++) {
    const [wk, sk, ck] = keys[i];
    const w = px(style[wk]);
    const s = style[sk];
    if (w <= 0 || s === "none" || s === "hidden") continue;
    const color = hexWithAlpha(parseColor(style[ck]));
    if (!color) continue;
    sides[i] = { w: Math.round(w * 100) / 100, style: s, color };
  }
  return sides;
}

const ENGINE_BORDER_STYLES = new Set(["solid", "dashed", "dotted"]);

/**
 * CSS border -> a drawing plan. Figma's stroke is one paint for the whole box,
 * so it only fits borders whose visible sides share one colour and one of
 * solid/dashed/dotted:
 *
 *   { kind: "stroke", color, widths: [t, r, b, l], style }
 *     Drawn by the engine as an inside stroke (independent widths, dash pattern).
 *   { kind: "bars", bars: [{ name, x, y, width, height, fill }] }
 *     Mixed colours/styles, `double`, or styles the engine cannot stroke
 *     (groove/ridge/inset/outset): drawn as plain bar rects in the element's
 *     own box, top/bottom spanning the full width and left/right between them,
 *     like CSS corners. A dashed/dotted side inside a mixed border becomes a
 *     solid bar. `double` becomes two bars of w/3 with a gap of w/3.
 *   null  nothing visible.
 *
 * `bars` coordinates are relative to the element's border box (may be negative
 * for an outline). Outlines use the same ring idea outside the border box.
 */
function borderPlan(style, width, height) {
  const sides = borderSides(style);
  const visible = sides.filter(Boolean);
  if (visible.length === 0) return null;
  const first = visible[0];
  const uniform = visible.every((s) => s.color === first.color && s.style === first.style);
  if (uniform && ENGINE_BORDER_STYLES.has(first.style)) {
    return {
      kind: "stroke",
      color: first.color,
      widths: sides.map((s) => (s ? s.w : 0)),
      style: first.style,
    };
  }

  const bars = [];
  const add = (name, x, y, w, h, fill) => {
    if (w > 0.01 && h > 0.01) {
      bars.push({
        name,
        x: round2(x),
        y: round2(y),
        width: round2(w),
        height: round2(h),
        fill,
      });
    }
  };
  const [top, right, bottom, left] = sides;
  const y0 = top ? top.w : 0;
  const y1 = height - (bottom ? bottom.w : 0);
  // Each side is one bar, or two bars of w/3 for `double`.
  const pieces = (w, style) =>
    style === "double" ? [[0, w / 3], [2 * w / 3, w / 3]] : [[0, w]];
  for (const [off, thick] of top ? pieces(top.w, top.style) : []) {
    add("border-top", 0, off, width, thick, top.color);
  }
  for (const [off, thick] of bottom ? pieces(bottom.w, bottom.style) : []) {
    add("border-bottom", 0, height - bottom.w + off, width, thick, bottom.color);
  }
  for (const [off, thick] of left ? pieces(left.w, left.style) : []) {
    add("border-left", off, y0, thick, y1 - y0, left.color);
  }
  for (const [off, thick] of right ? pieces(right.w, right.style) : []) {
    add("border-right", width - right.w + off, y0, thick, y1 - y0, right.color);
  }
  return bars.length > 0 ? { kind: "bars", bars } : null;
}

/**
 * CSS `outline` as four border-box-relative bars around the element, or [].
 * `outline-offset` moves the inner edge of the ring away from (positive) or
 * into (negative) the border box; the ring is `outline-width` thick.
 */
function outlineBars(style, width, height) {
  const s = style.outlineStyle;
  if (!s || !ENGINE_BORDER_STYLES.has(s)) return [];
  const w = px(style.outlineWidth);
  if (w <= 0) return [];
  const color = hexWithAlpha(parseColor(style.outlineColor));
  if (!color) return [];
  const off = px(style.outlineOffset);
  const outerX = -off - w;
  const outerY = -off - w;
  const outerW = width + 2 * (off + w);
  const outerH = height + 2 * (off + w);
  if (outerW <= 0 || outerH <= 0) return [];
  const bars = [];
  const add = (name, x, y, bw, bh) => {
    if (bw > 0.01 && bh > 0.01) {
      bars.push({
        name,
        x: round2(x),
        y: round2(y),
        width: round2(bw),
        height: round2(bh),
        fill: color,
      });
    }
  };
  add("outline-top", outerX, outerY, outerW, w);
  add("outline-bottom", outerX, outerY + outerH - w, outerW, w);
  add("outline-left", outerX, outerY + w, w, outerH - 2 * w);
  add("outline-right", outerX + outerW - w, outerY + w, w, outerH - 2 * w);
  return bars;
}

/** Flat JSON border fields shared by frame and rect (stroke plans only). */
function borderFields(border) {
  if (!border || border.kind !== "stroke") return {};
  const [t, r, b, l] = border.widths;
  const uniform = t === r && r === b && b === l;
  return {
    stroke: border.color,
    strokeWidth: uniform ? t : Math.max(t, r, b, l),
    ...(uniform ? {} : { borderWidths: border.widths }),
    ...(border.style !== "solid" ? { borderStyle: border.style } : {}),
  };
}

/** Split on `sep` only outside parentheses (commas inside rgba() stay put). */
function splitTopLevel(text, sep) {
  const out = [];
  let depth = 0;
  let cur = "";
  for (const ch of text) {
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    if (ch === sep && depth === 0) {
      out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) out.push(cur);
  return out.map((s) => s.trim()).filter(Boolean);
}

/** Split a CSS value on whitespace outside parentheses. */
function words(text) {
  const out = [];
  let depth = 0;
  let cur = "";
  for (const ch of text) {
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    if (/\s/.test(ch) && depth === 0) {
      if (cur) {
        out.push(cur);
        cur = "";
      }
    } else {
      cur += ch;
    }
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * Computed `box-shadow` -> array of `{ x, y, blur, spread, color, inset? }`.
 *
 * Figma's DROP_SHADOW / INNER_SHADOW `radius` and `spread` match the CSS blur
 * radius and spread 1:1 (confirmed against real Figma captures of Tailwind
 * shadow utilities, e.g. `0 4px 6px -1px` -> offset(0,4) radius 6 spread -1).
 * Unparseable layers are skipped rather than guessed.
 */
function parseShadows(value) {
  if (!value || value === "none") return [];
  const out = [];
  for (const layer of splitTopLevel(value, ",")) {
    let color = null;
    const lengths = [];
    let inset = false;
    for (const tok of words(layer)) {
      const lower = tok.toLowerCase();
      if (lower === "inset") {
        inset = true;
        continue;
      }
      const c = parseColor(tok, true);
      if (c) {
        color = c;
        continue;
      }
      const n = parseFloat(tok);
      if (Number.isFinite(n)) lengths.push(n);
    }
    if (!color || lengths.length < 2) continue;
    const [x = 0, y = 0, blur = 0, spread = 0] = lengths;
    out.push({
      x: round2(x),
      y: round2(y),
      blur: round2(Math.max(0, blur)),
      spread: round2(spread),
      color: hexWithAlpha(color),
      ...(inset ? { inset: true } : {}),
    });
  }
  return out;
}

/** Direction part of `linear-gradient(...)` -> CSS angle in degrees, or null. */
function gradientAngle(dir, width, height) {
  const d = dir.trim().toLowerCase();
  const deg = /^(-?[\d.]+)deg$/.exec(d);
  if (deg) return Number(deg[1]);
  const to = /^to\s+(.+)$/.exec(d);
  if (!to) return null;
  const sides = to[1].split(/\s+/).filter(Boolean);
  if (sides.length === 1) {
    const single = { top: 0, right: 90, bottom: 180, left: 270 }[sides[0]];
    return single === undefined ? null : single;
  }
  if (sides.length !== 2) return null;
  const has = (s) => sides.includes(s);
  if (has("top") && has("right")) return (Math.atan2(height, width) * 180) / Math.PI;
  if (has("bottom") && has("right")) return 180 - (Math.atan2(height, width) * 180) / Math.PI;
  if (has("bottom") && has("left")) return 180 + (Math.atan2(height, width) * 180) / Math.PI;
  if (has("top") && has("left")) return 360 - (Math.atan2(height, width) * 180) / Math.PI;
  return null;
}

/** Split a computed gradient prelude on ` at ` into shape/size part and position part. */
function splitAtPosition(text) {
  const t = text.trim();
  const m = /(?:^|\s+)at\s+/i.exec(t);
  if (!m) return { before: t, after: null };
  return { before: t.slice(0, m.index).trim(), after: t.slice(m.index + m[0].length).trim() };
}

/** CSS `<position>` tokens (1-2) -> `[x px, y px]` relative to a width x height box, or null. */
function parsePosition(tokens, width, height) {
  if (tokens.length === 0 || tokens.length > 2) return null;
  const axis = (tok, basis, horizontal) => {
    const t = tok.toLowerCase();
    const kw = horizontal
      ? { left: 0, center: 0.5, right: 1 }
      : { top: 0, center: 0.5, bottom: 1 };
    if (t in kw) return kw[t] * basis;
    return parseLenPct(tok, basis);
  };
  const x = axis(tokens[0], width, true);
  const y = tokens.length === 2 ? axis(tokens[1], height, false) : height / 2;
  if (x === null || y === null) return null;
  return [x, y];
}

/** `<length>` or `<percentage>` token -> px against `basis`, or null. */
function parseLenPct(tok, basis) {
  const m = /^(-?[\d.]+)(px|%)$/.exec(tok.trim().toLowerCase());
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  return m[2] === "%" ? (n / 100) * basis : n;
}

/** `<angle>` token (deg/grad/rad/turn, or a bare 0) -> degrees, or null. */
function parseAngleDeg(tok) {
  const m = /^(-?[\d.]+)(deg|grad|rad|turn)?$/.exec(tok.trim().toLowerCase());
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  switch (m[2]) {
    case "grad":
      return (n * 360) / 400;
    case "rad":
      return (n * 180) / Math.PI;
    case "turn":
      return n * 360;
    default:
      return n;
  }
}

/**
 * CSS radial ending shape -> `[rx, ry]` in px, or null if the prelude is not
 * understood. `prelude` = `{ shape: "circle"|"ellipse", extent, explicit, center }`
 * where `extent` is a keyword or "explicit" (radii already in `explicit`).
 * Sizing rules follow CSS Images 3: closest/farthest side are measured along
 * each axis from the centre; corner extents reuse the same side's aspect ratio
 * and scale it so the ellipse passes through the closest/farthest corner.
 */
function radialRadii(prelude, width, height) {
  const [cx, cy] = prelude.center;
  if (prelude.extent === "explicit") return prelude.explicit;
  const dl = cx, dr = width - cx, dt = cy, db = height - cy;
  const corners = [
    [dl, dt],
    [dr, dt],
    [dl, db],
    [dr, db],
  ];
  if (prelude.shape === "circle") {
    const dists = corners.map(([dx, dy]) => Math.hypot(dx, dy));
    let r;
    if (prelude.extent === "closest-side") r = Math.min(dl, dr, dt, db);
    else if (prelude.extent === "farthest-side") r = Math.max(dl, dr, dt, db);
    else if (prelude.extent === "closest-corner") r = Math.min(...dists);
    else r = Math.max(...dists);
    return [r, r];
  }
  const near = prelude.extent.startsWith("closest");
  const rxSide = near ? Math.min(dl, dr) : Math.max(dl, dr);
  const rySide = near ? Math.min(dt, db) : Math.max(dt, db);
  if (prelude.extent.endsWith("side")) return [rxSide, rySide];
  if (rxSide <= 1e-6 || rySide <= 1e-6) return [0, 0];
  const factors = corners.map(([dx, dy]) => Math.hypot(dx / rxSide, dy / rySide));
  const k = near ? Math.min(...factors) : Math.max(...factors);
  return [rxSide * k, rySide * k];
}

/** Radial prelude (`circle closest-side at 20px 30px`, `50% 40% at ...`, ...) or null. */
function parseRadialPrelude(text, width, height) {
  const { before, after } = splitAtPosition(text);
  const center = after === null ? [width / 2, height / 2] : parsePosition(words(after), width, height);
  if (!center) return null;
  let shape = null;
  let extent = null;
  const lengths = [];
  for (const raw of words(before)) {
    const t = raw.toLowerCase();
    if (t === "circle" || t === "ellipse") shape = t;
    else if (["closest-side", "closest-corner", "farthest-side", "farthest-corner"].includes(t)) extent = t;
    else if (/^-?[\d.]+(px|%)$/.test(t)) lengths.push(t);
    else return null; // colour interpolation method, calc(), ...: skip the layer
  }
  let explicit = null;
  if (lengths.length === 1) {
    if (lengths[0].endsWith("%") || shape === "ellipse") return null; // % circle / one-value ellipse invalid in computed CSS
    const r = parseLenPct(lengths[0], width);
    if (r === null) return null;
    shape = "circle";
    explicit = [r, r];
  } else if (lengths.length === 2) {
    const rx = parseLenPct(lengths[0], width);
    const ry = parseLenPct(lengths[1], height);
    if (rx === null || ry === null) return null;
    shape = "ellipse";
    explicit = [rx, ry];
  } else if (lengths.length > 2) {
    return null;
  }
  if (explicit) extent = "explicit";
  return {
    shape: shape || "ellipse",
    extent: extent || "farthest-corner",
    explicit,
    center,
  };
}

/** Conic prelude (`from 45deg at 25% 75%`) -> `{ fromDeg, center }` or null. */
function parseConicPrelude(text, width, height) {
  const { before, after } = splitAtPosition(text);
  const center = after === null ? [width / 2, height / 2] : parsePosition(words(after), width, height);
  if (!center) return null;
  let fromDeg = 0;
  const toks = words(before);
  if (toks.length > 0) {
    if (toks.length !== 2 || toks[0].toLowerCase() !== "from") return null; // interpolation method, ...: skip
    const a = parseAngleDeg(toks[1]);
    if (a === null) return null;
    fromDeg = a;
  }
  return { fromDeg, center };
}

/**
 * Colour stops and transition hints of one gradient. `positionOf(token)`
 * maps a single position token to gradient-space units (0..1 = the full
 * gradient line) or null. Returns stops with CSS fix-up applied (first missing
 * -> 0, last -> 1, non-decreasing across stops and hints, gaps evenly spaced)
 * and any transition hint kept on the stop before it (`hint`), or null when a
 * stop cannot be read (unsupported colour syntax, hint at either end, two
 * hints in a row) so the caller skips the layer. `finishStops` then expands
 * the hints and the colour interpolation method into plain sRGB stops.
 */
function parseStops(stopParts, positionOf) {
  const items = [];
  for (const part of stopParts) {
    const toks = words(part);
    if (toks.length === 0) continue;
    const c = parseColor(toks[0], true);
    if (!c) {
      // No leading colour: a transition hint is a single bare position.
      // Anything else (unsupported colour syntax, two bare positions) skips.
      if (toks.length !== 1) return null;
      const p = positionOf(toks[0]);
      if (p === null || !Number.isFinite(p)) return null;
      items.push({ hint: p });
      continue;
    }
    const positions = [];
    for (const tok of toks.slice(1)) {
      const p = positionOf(tok);
      if (p === null || !Number.isFinite(p)) return null;
      positions.push(p);
    }
    const color = hexWithAlpha(c);
    if (positions.length === 0) items.push({ color, position: null });
    else for (const p of positions) items.push({ color, position: p });
  }
  const stopIdx = [];
  items.forEach((it, i) => {
    if (!("hint" in it)) stopIdx.push(i);
  });
  if (stopIdx.length < 2) return null;
  // A hint needs a colour stop on both sides and only one per gap.
  if ("hint" in items[0] || "hint" in items[items.length - 1]) return null;
  for (let i = 1; i < items.length; i++) {
    if ("hint" in items[i] && "hint" in items[i - 1]) return null;
  }

  // Fix-up 1/2: first colour stop without a position -> 0, last -> 1.
  if (items[stopIdx[0]].position === null) items[stopIdx[0]].position = 0;
  if (items[stopIdx[stopIdx.length - 1]].position === null) items[stopIdx[stopIdx.length - 1]].position = 1;
  // Fix-up 3: a stop or hint before an earlier stop/hint takes that position.
  let prev = -Infinity;
  for (const it of items) {
    if ("hint" in it) {
      if (it.hint < prev) it.hint = prev;
      prev = it.hint;
    } else {
      if (it.position === null) continue;
      if (it.position < prev) it.position = prev;
      prev = it.position;
    }
  }
  // Fix-up 4: runs of unpositioned colour stops are evenly spaced between the
  // colour stops around them (hints do not take part in the spacing).
  for (let k = 0; k < stopIdx.length; ) {
    if (items[stopIdx[k]].position !== null) {
      k++;
      continue;
    }
    let e = k;
    while (e < stopIdx.length && items[stopIdx[e]].position === null) e++;
    const start = items[stopIdx[k - 1]].position;
    const end = items[stopIdx[e]].position;
    const n = e - k + 1;
    for (let m = k; m < e; m++) {
      items[stopIdx[m]].position = start + ((end - start) * (m - k + 1)) / n;
    }
    k = e;
  }

  const stops = [];
  for (const it of items) {
    if ("hint" in it) stops[stops.length - 1].hint = it.hint;
    else stops.push({ color: it.color, position: it.position });
  }
  return stops;
}

/**
 * Replace each CSS transition hint with ordinary colour stops. A hint at
 * relative position H between two stops (A at p0, B at p1) bends the blend so
 * the halfway colour lands at H: the weight of B at relative point P is
 * P^(ln 0.5 / ln H). Figma paints gradients with plain linear stop
 * interpolation, so the curve is sampled exactly the way Blink does
 * (`ReplaceColorHintsWithColorStops` in css_gradient_value.cc): 9 stops, 2 on
 * the short side and 7 on the long side, each carrying the exact weight.
 * Chrome draws that same polyline, so the result matches Chrome's rendering.
 * H at or before the left stop becomes a hard switch right after it; H at or
 * past the right stop holds the left colour until the right stop.
 *
 * `mix(a, b, weight)` blends the two colours; the default is sRGB, and a
 * colour-space interpolation method passes `mixInSpace` so the generated
 * stops carry colours mixed in that space (as Blink does for `in <space>`).
 */
function expandHints(stops, mix = mixHex) {
  if (!stops.some((s) => s.hint !== undefined)) return stops;
  const out = [];
  for (let i = 0; i < stops.length; i++) {
    const a = stops[i];
    out.push({ color: a.color, position: a.position });
    if (a.hint === undefined || i + 1 >= stops.length) continue;
    const b = stops[i + 1];
    const total = b.position - a.position;
    if (!(total > 1e-9)) continue; // zero-length segment: already a hard edge
    const h = (a.hint - a.position) / total;
    if (h <= 0) {
      out.push({ color: b.color, position: a.position });
      continue;
    }
    if (h >= 1) {
      out.push({ color: a.color, position: b.position });
      continue;
    }
    const gamma = Math.log(0.5) / Math.log(h);
    const rel = [];
    if (h > 1 - h) {
      // Hint closer to the right stop: 7 samples before it, 2 after.
      for (let y = 0; y < 7; y++) rel.push((h * (7 + y)) / 13);
      rel.push(h + (1 - h) / 3, h + ((1 - h) * 2) / 3);
    } else {
      // Hint closer to the left stop: 2 samples before it, 7 after.
      rel.push(h / 3, (h * 2) / 3);
      for (let y = 0; y < 7; y++) rel.push(h + ((1 - h) * y) / 13);
    }
    for (const p of rel) {
      out.push({ color: mix(a.color, b.color, Math.pow(p, gamma)), position: a.position + p * total });
    }
  }
  return out;
}

/** Parse `#rrggbbaa` -> [r, g, b, a] 0..255 / 0..1, or null. */
function hexRgba(hex) {
  const m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(hex);
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, m[2] ? parseInt(m[2], 16) / 255 : 1];
}

/** Linear blend of two `#rrggbbaa` colours (premultiplied, like CSS gradients). */
function mixHex(a, b, f) {
  const ca = hexRgba(a);
  const cb = hexRgba(b);
  if (!ca || !cb) return a;
  const w = Math.max(0, Math.min(1, f));
  const alpha = ca[3] + (cb[3] - ca[3]) * w;
  const ch = (k) => {
    if (alpha < 1e-6) return 0;
    return Math.round((ca[k] * ca[3] * (1 - w) + cb[k] * cb[3] * w) / alpha);
  };
  const hex2 = (v) => v.toString(16).padStart(2, "0");
  return `#${hex2(ch(0))}${hex2(ch(1))}${hex2(ch(2))}${alpha >= 0.999 ? "" : hex2(Math.round(alpha * 255))}`;
}

// ---------------------------------------------------------------------------
// CSS colour interpolation methods (`in oklab`, `in oklch longer hue`, ...).
//
// Figma paints gradient stops with plain sRGB interpolation, so a gradient
// with a non-sRGB interpolation method is resampled here into closely spaced
// sRGB stops. Colours are converted with the CSS Color 4 matrices/transfer
// functions, interpolated with premultiplied alpha (hue not premultiplied),
// hue methods applied for polar spaces, and clipped per channel back into
// sRGB (what Chrome's gradient painting does for out-of-gamut stops).
// ---------------------------------------------------------------------------

const M_SRGB_TO_XYZ = [
  [0.41239079926595934, 0.357584339383878, 0.1804807884018343],
  [0.21263900587151027, 0.715168678767756, 0.07219231536073371],
  [0.01933081871559182, 0.11919477979462598, 0.9505321522496607],
];
const M_XYZ_TO_SRGB = [
  [3.2409699419045226, -1.537383177570094, -0.4986107602930034],
  [-0.9692436362808796, 1.8759675015077202, 0.04155505740717559],
  [0.05563007969699366, -0.20397695888897652, 1.0569715142428786],
];
const M_D65_TO_D50 = [
  [1.0479298208405488, 0.022946793341019088, -0.05019222954313557],
  [0.029627815688159344, 0.990434484573249, -0.01707382502938514],
  [-0.009243058152591178, 0.015055144896577895, 0.7518742899580008],
];
const M_D50_TO_D65 = [
  [0.9554734527042182, -0.023098536874261423, 0.0632593086610217],
  [-0.028369706963208136, 1.0099954580058226, 0.021041398966943008],
  [0.012314001688319899, -0.020507696433477912, 1.3303659366080753],
];
const M_XYZ_TO_LMS = [
  [0.819022437996703, 0.3619062600528904, -0.1288737815209879],
  [0.0329836539323885, 0.9292868615863434, 0.0361446663506424],
  [0.0481771893596242, 0.2642395317527308, 0.6335478284694309],
];
const M_LMS_TO_OKLAB = [
  [0.2104542553, 0.793617785, -0.0040720468],
  [1.9779984951, -2.428592205, 0.4505937099],
  [0.0259040371, 0.7827717662, -0.808675766],
];
const M_OKLAB_TO_LMS = [
  [1, 0.3963377774, 0.2158037573],
  [1, -0.1055613458, -0.0638541728],
  [1, -0.0894841775, -1.291485548],
];
const M_LMS_TO_XYZ = [
  [1.2268798758459243, -0.5578149944602171, 0.2813910456659647],
  [-0.0405757452148008, 1.112286803280317, -0.0717110580655164],
  [-0.0763729366746601, -0.4214933324022432, 1.5869240198367816],
];
const M_P3_TO_XYZ = [
  [0.4865709486482162, 0.26566769316909306, 0.1982172852343625],
  [0.2289745640697488, 0.6917385218365064, 0.079286914093745],
  [0, 0.04511338185890264, 1.043944368900976],
];
const M_XYZ_TO_P3 = [
  [2.493496911941425, -0.9313836179191239, -0.40271078445071684],
  [-0.8294889695615747, 1.7626640603183463, 0.023624685841943577],
  [0.03584583024378447, -0.07617238926804182, 0.9568845240076872],
];
const M_A98_TO_XYZ = [
  [0.5766690429101305, 0.1855582379065463, 0.1882286462349947],
  [0.29734497525053605, 0.6273635662554661, 0.07529145849399788],
  [0.02703136138641234, 0.07068885253582723, 0.9913375368376388],
];
const M_XYZ_TO_A98 = [
  [2.0415879038107465, -0.5650069742788596, -0.34473135077832956],
  [-0.9692436362808795, 1.8759675015077202, 0.04155505740717557],
  [0.013444280632031142, -0.11836239223101838, 1.0151749943912054],
];
const M_PROPHOTO_TO_XYZ_D50 = [
  [0.7977604896723027, 0.13518583717574031, 0.0313493495815248],
  [0.2880711282292934, 0.7118432178101014, 0.00008565396060525902],
  [0, 0, 0.8251046025104601],
];
const M_XYZ_D50_TO_PROPHOTO = [
  [1.3457989731028281, -0.25558010007997534, -0.05110628506753401],
  [-0.5446224939028347, 1.5082327413132781, 0.02053603239147973],
  [0, 0, 1.2119675456389454],
];
const M_REC2020_TO_XYZ = [
  [0.6369580483012914, 0.14461690358620832, 0.1688809751641721],
  [0.2627002120112671, 0.6779980715188708, 0.05930171646986196],
  [0, 0.028072693049087428, 1.060985057710791],
];
const M_XYZ_TO_REC2020 = [
  [1.716651187971268, -0.355670783776392, -0.25336628137366],
  [-0.666684351832489, 1.616481236634939, 0.0157685458139111],
  [0.017639857445311, -0.042770613257809, 0.942103121235474],
];
const D50_WHITE = [0.3457 / 0.3585, 1, (1 - 0.3457 - 0.3585) / 0.3585];
const LAB_EPS = 216 / 24389;
const LAB_KAPPA = 24389 / 27;

const COLOR_SPACES = [
  "srgb",
  "srgb-linear",
  "display-p3",
  "a98-rgb",
  "prophoto-rgb",
  "rec2020",
  "lab",
  "oklab",
  "xyz",
  "xyz-d50",
  "xyz-d65",
  "hsl",
  "hwb",
  "lch",
  "oklch",
];
const POLAR_SPACES = ["hsl", "hwb", "lch", "oklch"];
const HUE_METHODS = ["shorter", "longer", "increasing", "decreasing"];
// Chroma at or below which Chrome treats the hue of an sRGB colour converted
// to LCH/OKLCH as powerless (`none`), so the neighbour's hue is carried.
const ACHROMATIC_LCH = 0.02;
const ACHROMATIC_OKLCH = 0.02;
// Below this OKLCH chroma a grey's round-trip through sRGB loses the carried
// hue to float noise in Chrome, so gradients against a chromatic colour are
// skipped instead of guessing.
const OKLCH_NOISE = 1e-4;

function mat3(m, v) {
  return [
    m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
    m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
    m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
  ];
}

function srgbToLinear(c) {
  const s = c < 0 ? -1 : 1;
  const a = Math.abs(c);
  return a <= 0.04045 ? c / 12.92 : s * Math.pow((a + 0.055) / 1.055, 2.4);
}

function linearToSrgb(c) {
  const s = c < 0 ? -1 : 1;
  const a = Math.abs(c);
  return a <= 0.0031308 ? c * 12.92 : s * (1.055 * Math.pow(a, 1 / 2.4) - 0.055);
}

function a98ToLinear(c) {
  return Math.sign(c) * Math.pow(Math.abs(c), 563 / 256);
}
function linearToA98(c) {
  return Math.sign(c) * Math.pow(Math.abs(c), 256 / 563);
}

function rec2020ToLinear(c) {
  const alpha = 1.09929682680944;
  const beta = 0.018053968510807;
  const a = Math.abs(c);
  if (a < beta * 4.5) return c / 4.5;
  return Math.sign(c) * Math.pow((a + alpha - 1) / alpha, 1 / 0.45);
}
function linearToRec2020(c) {
  const alpha = 1.09929682680944;
  const beta = 0.018053968510807;
  const a = Math.abs(c);
  if (a <= beta) return c * 4.5;
  return Math.sign(c) * (alpha * Math.pow(a, 0.45) - (alpha - 1));
}

function prophotoToLinear(c) {
  const a = Math.abs(c);
  if (a <= 16 / 512) return c / 16;
  return Math.sign(c) * Math.pow(a, 1.8);
}
function linearToProphoto(c) {
  const a = Math.abs(c);
  if (a >= 1 / 512) return Math.sign(c) * Math.pow(a, 1 / 1.8);
  return c * 16;
}

function xyzD50ToLab(xyz) {
  const f = (t) => (t > LAB_EPS ? Math.cbrt(t) : (LAB_KAPPA * t + 16) / 116);
  const fx = f(xyz[0] / D50_WHITE[0]);
  const fy = f(xyz[1] / D50_WHITE[1]);
  const fz = f(xyz[2] / D50_WHITE[2]);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}
function labToXyzD50(lab) {
  const fy = (lab[0] + 16) / 116;
  const fx = fy + lab[1] / 500;
  const fz = fy - lab[2] / 200;
  const x = fx * fx * fx > LAB_EPS ? fx * fx * fx : (116 * fx - 16) / LAB_KAPPA;
  const y = lab[0] > LAB_KAPPA * LAB_EPS ? Math.pow((lab[0] + 16) / 116, 3) : lab[0] / LAB_KAPPA;
  const z = fz * fz * fz > LAB_EPS ? fz * fz * fz : (116 * fz - 16) / LAB_KAPPA;
  return [x * D50_WHITE[0], y * D50_WHITE[1], z * D50_WHITE[2]];
}

function xyzD65ToOklab(xyz) {
  const lms = mat3(M_XYZ_TO_LMS, xyz).map((v) => Math.cbrt(v));
  return mat3(M_LMS_TO_OKLAB, lms);
}
function oklabToXyzD65(lab) {
  const lms = mat3(M_OKLAB_TO_LMS, lab).map((v) => v * v * v);
  return mat3(M_LMS_TO_XYZ, lms);
}

function labToLch(lab, achromatic = 1e-4) {
  const c = Math.hypot(lab[1], lab[2]);
  const h = c <= achromatic ? NaN : ((Math.atan2(lab[2], lab[1]) * 180) / Math.PI + 360) % 360;
  return [lab[0], c, h];
}
function lchToLab(lch) {
  const h = (Number.isNaN(lch[2]) ? 0 : lch[2]) * (Math.PI / 180);
  return [lch[0], lch[1] * Math.cos(h), lch[1] * Math.sin(h)];
}

function srgbToHsl(rgb) {
  const max = Math.max(rgb[0], rgb[1], rgb[2]);
  const min = Math.min(rgb[0], rgb[1], rgb[2]);
  const l = (max + min) / 2;
  const d = max - min;
  if (d < 1e-9) return [NaN, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  let h;
  if (max === rgb[0]) h = ((rgb[1] - rgb[2]) / d) % 6;
  else if (max === rgb[1]) h = (rgb[2] - rgb[0]) / d + 2;
  else h = (rgb[0] - rgb[1]) / d + 4;
  h *= 60;
  if (h < 0) h += 360;
  return [h, s, l];
}
function hueToRgb(h) {
  const a = ((h % 360) + 360) % 360;
  const k = (n) => (n + a / 30) % 12;
  const f = (n) => 0.5 - 0.5 * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return [f(0), f(8), f(4)];
}
function hslToSrgb(hsl) {
  const h = Number.isNaN(hsl[0]) ? 0 : hsl[0];
  const s = Math.max(0, hsl[1]);
  const l = hsl[2];
  const a = s * Math.min(l, 1 - l);
  const f = (n) => l - a * Math.max(-1, Math.min(((n + h / 30) % 12) - 3, 9 - ((n + h / 30) % 12), 1));
  return [f(0), f(8), f(4)];
}
function srgbToHwb(rgb) {
  const hsl = srgbToHsl(rgb);
  return [hsl[0], Math.min(rgb[0], rgb[1], rgb[2]), 1 - Math.max(rgb[0], rgb[1], rgb[2])];
}
function hwbToSrgb(hwb) {
  const w = hwb[1];
  const b = hwb[2];
  if (w + b >= 1) {
    const g = w / (w + b);
    return [g, g, g];
  }
  const pure = hueToRgb(Number.isNaN(hwb[0]) ? 0 : hwb[0]);
  const k = 1 - w - b;
  return pure.map((v) => v * k + w);
}

/** Convert `#rrggbb[aa]` to [c0,c1,c2,alpha] in `space` (hue NaN if powerless). */
function colorToSpace(hex, space) {
  const rgba = hexRgba(hex);
  if (!rgba) return null;
  const rgb = [rgba[0] / 255, rgba[1] / 255, rgba[2] / 255];
  const alpha = rgba[3];
  if (space === "srgb") return [rgb[0], rgb[1], rgb[2], alpha];
  if (space === "hsl") return [...srgbToHsl(rgb), alpha];
  if (space === "hwb") return [...srgbToHwb(rgb), alpha];
  const lin = rgb.map(srgbToLinear);
  if (space === "srgb-linear") return [...lin, alpha];
  const xyz65 = mat3(M_SRGB_TO_XYZ, lin);
  if (space === "xyz-d65") return [...xyz65, alpha];
  if (space === "oklab") return [...xyzD65ToOklab(xyz65), alpha];
  if (space === "oklch") return [...labToLch(xyzD65ToOklab(xyz65), ACHROMATIC_OKLCH), alpha];
  const xyz50 = mat3(M_D65_TO_D50, xyz65);
  if (space === "xyz-d50") return [...xyz50, alpha];
  if (space === "lab") return [...xyzD50ToLab(xyz50), alpha];
  if (space === "lch") return [...labToLch(xyzD50ToLab(xyz50), ACHROMATIC_LCH), alpha];
  if (space === "display-p3") return [...mat3(M_XYZ_TO_P3, xyz65).map(linearToSrgb), alpha];
  if (space === "a98-rgb") return [...mat3(M_XYZ_TO_A98, xyz65).map(linearToA98), alpha];
  if (space === "rec2020") return [...mat3(M_XYZ_TO_REC2020, xyz65).map(linearToRec2020), alpha];
  if (space === "prophoto-rgb") return [...mat3(M_XYZ_D50_TO_PROPHOTO, xyz50).map(linearToProphoto), alpha];
  return null;
}

/** Linear sRGB (may be out of gamut) from [c0,c1,c2] in `space`. */
function spaceToLinearSrgb(c, space) {
  if (space === "srgb-linear") return [c[0], c[1], c[2]];
  if (space === "srgb") return c.map(srgbToLinear);
  if (space === "hsl") return hslToSrgb(c).map(srgbToLinear);
  if (space === "hwb") return hwbToSrgb(c).map(srgbToLinear);
  let xyz65;
  if (space === "display-p3") xyz65 = mat3(M_P3_TO_XYZ, c.map(srgbToLinear));
  else if (space === "a98-rgb") xyz65 = mat3(M_A98_TO_XYZ, c.map(a98ToLinear));
  else if (space === "rec2020") xyz65 = mat3(M_REC2020_TO_XYZ, c.map(rec2020ToLinear));
  else if (space === "prophoto-rgb") {
    xyz65 = mat3(M_D50_TO_D65, mat3(M_PROPHOTO_TO_XYZ_D50, c.map(prophotoToLinear)));
  } else if (space === "xyz-d65") xyz65 = c;
  else if (space === "oklab") xyz65 = oklabToXyzD65(c);
  else if (space === "oklch") xyz65 = oklabToXyzD65(lchToLab(c));
  else {
    let xyz50;
    if (space === "xyz-d50") xyz50 = c;
    else if (space === "lab") xyz50 = labToXyzD50(c);
    else if (space === "lch") xyz50 = labToXyzD50(lchToLab(c));
    else return [0, 0, 0];
    xyz65 = mat3(M_D50_TO_D65, xyz50);
  }
  return mat3(M_XYZ_TO_SRGB, xyz65);
}

function inSrgbGamut(lin) {
  return lin.every((v) => v >= -1e-7 && v <= 1 + 1e-7);
}

/**
 * CSS gamut mapping into sRGB (OKLCH chroma reduction, JND 0.02), returning
 * encoded sRGB components 0..1. Colours already in gamut are only clamped.
 */
function gamutMapSrgb(lin) {
  // Chrome clips out-of-sRGB interpolated colours per channel (observed on
  // OKLCH/OKLab paths outside the sRGB gamut); it does not chroma-reduce them.
  return lin.map((v) => linearToSrgb(Math.max(0, Math.min(1, v))));
}

function hueIndex(space) {
  return space === "hsl" || space === "hwb" ? 0 : space === "lch" || space === "oklch" ? 2 : -1;
}

/** Interpolate two hue angles per CSS Color 4 hue interpolation methods. */
function lerpHue(h1, h2, t, mode) {
  h1 = ((h1 % 360) + 360) % 360;
  h2 = ((h2 % 360) + 360) % 360;
  const d = h2 - h1;
  if (mode === "shorter") {
    if (d > 180) h1 += 360;
    else if (d < -180) h2 += 360;
  } else if (mode === "longer") {
    if (d > 0 && d < 180) h1 += 360;
    else if (d > -180 && d <= 0) h2 += 360;
  } else if (mode === "increasing") {
    if (h2 < h1) h2 += 360;
  } else if (mode === "decreasing") {
    if (h1 < h2) h1 += 360;
  }
  return (((h1 + (h2 - h1) * t) % 360) + 360) % 360;
}

/** Mix two `#rrggbbaa` colours at weight `t` in `method.space`. */
function mixInSpace(aHex, bHex, t, method) {
  const w = Math.max(0, Math.min(1, t));
  const ca = colorToSpace(aHex, method.space);
  const cb = colorToSpace(bHex, method.space);
  if (!ca || !cb) return mixHex(aHex, bHex, w);
  const alpha = ca[3] + (cb[3] - ca[3]) * w;
  const hi = hueIndex(method.space);
  const c = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    if (i === hi) continue;
    if (alpha < 1e-9) c[i] = 0;
    else c[i] = (ca[i] * ca[3] * (1 - w) + cb[i] * cb[3] * w) / alpha;
  }
  if (hi >= 0) {
    let ha = ca[hi];
    let hb = cb[hi];
    if (Number.isNaN(ha)) ha = hb;
    if (Number.isNaN(hb)) hb = ha;
    c[hi] = Number.isNaN(ha) ? 0 : lerpHue(ha, hb, w, method.hue);
  }
  if (alpha < 1e-9) return "#00000000";
  const rgb = gamutMapSrgb(spaceToLinearSrgb(c, method.space));
  const hex2 = (v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, "0");
  const a = Math.round(alpha * 255);
  return `#${hex2(rgb[0])}${hex2(rgb[1])}${hex2(rgb[2])}${a >= 255 ? "" : a.toString(16).padStart(2, "0")}`;
}

/** Parse the tokens after `in`: `<space>` or `<space> <hue-method> hue`. */
function parseInterpolationTokens(toks) {
  const space = toks[0]?.toLowerCase();
  if (!space || !COLOR_SPACES.includes(space)) return null;
  let hue = "shorter";
  if (toks.length === 3) {
    if (!POLAR_SPACES.includes(space) || toks[2].toLowerCase() !== "hue" ||
        !HUE_METHODS.includes(toks[1].toLowerCase())) return null;
    hue = toks[1].toLowerCase();
  } else if (toks.length !== 1) {
    return null;
  }
  return { space: space === "xyz" ? "xyz-d65" : space, hue };
}

/**
 * Pull the CSS colour interpolation method out of a computed gradient prelude:
 * `to right in oklab` -> `{ rest: "to right", method: {space:"oklab",hue:"shorter"} }`.
 * Returns `{ rest, method: null }` when there is no `in`, or null for an
 * unsupported space / hue method so the layer is skipped.
 */
function extractInterpolation(text) {
  const toks = words(text);
  const idx = toks.findIndex((t) => t.toLowerCase() === "in");
  if (idx === -1) return { rest: text, method: null };
  if (toks.slice(idx + 1).some((t) => t.toLowerCase() === "in")) return null;
  const method = parseInterpolationTokens(toks.slice(idx + 1));
  if (!method) return null;
  return { rest: toks.slice(0, idx).join(" "), method };
}

/**
 * Turn fixed-up stops (with optional hints) into the plain sRGB stops Figma
 * paints. Default sRGB keeps the exact Blink hint expansion (`expandHints`);
 * any other colour space first expands hints the same 9-stop way but with
 * colours mixed in that space, then samples each segment adaptively until
 * linear sRGB between neighbouring stops stays within 1/255 of the true CSS
 * colour. Returns null for combinations Chrome does not render sensibly, so
 * the caller skips the layer:
 *   - a hint in a polar space with a non-default hue method (Chrome applies
 *     the hue method again to the generated stops, giving rainbow artefacts);
 *   - LCH between an achromatic colour (chroma <= 0.02) and a chromatic one,
 *     or OKLCH between a neutral (chroma <= 0.0001) and a chromatic colour:
 *     Chrome's float-noise hue for such greys makes its own pixels
 *     unreproducible (the hue it renders drifts with the round-trip through
 *     sRGB). Two achromatic colours have no hue to lose and are kept.
 */
function finishStops(stops, method) {
  if (!stops) return null;
  if (!method || method.space === "srgb") return expandHints(stops);
  if (stops.some((s) => s.hint !== undefined)) {
    if (POLAR_SPACES.includes(method.space) && method.hue !== "shorter") return null;
    stops = expandHints(stops, (a, b, w) => mixInSpace(a, b, w, method));
  }
  if (method.space === "oklch" || method.space === "lch") {
    const chroma = (hex) => {
      const c = colorToSpace(hex, method.space);
      return c ? c[1] : 0;
    };
    const isLch = method.space === "lch";
    for (let i = 0; i + 1 < stops.length; i++) {
      const ca = chroma(stops[i].color);
      const cb = chroma(stops[i + 1].color);
      const bad = isLch
        ? ca <= ACHROMATIC_LCH !== cb <= ACHROMATIC_LCH
        : (ca <= OKLCH_NOISE && cb > ACHROMATIC_OKLCH) ||
          (cb <= OKLCH_NOISE && ca > ACHROMATIC_OKLCH);
      if (bad) return null;
    }
  }
  const out = [];
  for (let i = 0; i < stops.length; i++) {
    const a = stops[i];
    if (i === 0) out.push({ color: a.color, position: a.position });
    if (i + 1 >= stops.length) continue;
    const b = stops[i + 1];
    const end = { color: b.color, position: b.position };
    const total = b.position - a.position;
    if (!(total > 1e-9)) {
      out.push(end); // hard edge: zero-length segment
      continue;
    }
    const colorAt = (p) =>
      p <= 0 ? a.color : p >= 1 ? b.color : mixInSpace(a.color, b.color, p, method);
    const refine = (p0, c0, p1, c1, depth) => {
      const end = { color: c1, position: a.position + p1 * total };
      if (depth >= 7) {
        out.push(end);
        return;
      }
      const pm = (p0 + p1) / 2;
      const cm = colorAt(pm);
      const lin = mixHex(c0, c1, 0.5);
      const x = hexRgba(cm);
      const y = hexRgba(lin);
      let diff = 0;
      if (x && y) {
        diff = Math.max(
          Math.abs(x[0] - y[0]),
          Math.abs(x[1] - y[1]),
          Math.abs(x[2] - y[2]),
          Math.abs(x[3] * 255 - y[3] * 255)
        );
      }
      if (depth >= 2 && diff <= 1) {
        out.push(end);
        return;
      }
      refine(p0, c0, pm, cm, depth + 1);
      refine(pm, cm, p1, c1, depth + 1);
    };
    refine(0, a.color, 1, b.color, 0);
  }
  return out;
}

/**
 * Colour of a non-repeating stop list at gradient position x: clamped to the
 * first/last colour outside the stops, linearly blended between neighbours
 * (premultiplied, like CSS gradients). A zero-length segment is a hard edge.
 */
function gradientColorAt(stops, x) {
  const first = stops[0];
  if (x <= first.position) return first.color;
  const last = stops[stops.length - 1];
  if (x >= last.position) return last.color;
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i];
    const b = stops[i + 1];
    if (x >= a.position && x <= b.position) {
      const span = b.position - a.position;
      if (span < 1e-9) return a.color;
      return mixHex(a.color, b.color, (x - a.position) / span);
    }
  }
  return last.color;
}

/**
 * Colour of a repeating stop pattern at position x, where the pattern spans
 * `[stops[0].position, stops[last].position]` and repeats with that period.
 */
function patternColorAt(stops, x, p0, period) {
  let t = x - p0;
  t -= Math.floor(t / period) * period; // [0, period)
  return gradientColorAt(stops, p0 + t);
}

/**
 * Expand a repeating gradient's pattern into plain stops covering 0..limit:
 * every stop shifted by multiples of the period lands inside [0, limit], with
 * explicit boundary stops (colour sampled from the pattern) so that the start
 * and end colours are right. Positions are returned in 0..1 (divided by
 * `limit`). Default limit 1 = the whole gradient line / ending shape:
 *   - linear: 0..1 already spans the full gradient line;
 *   - conic: 0..1 already spans the full turn;
 *   - radial: the caller passes the farthest box corner's distance in ending-
 *     shape radii, because CSS keeps repeating past the ending shape up to the
 *     corners while Figma clamps beyond the last stop. The caller then scales
 *     the radii by the same factor.
 * Returns null when the period is zero or the pattern is too dense (more than
 * `maxStops`), so the caller can skip the layer instead of emitting a huge
 * paint.
 */
function repeatStops(stops, maxStops = 256, limit = 1) {
  const p0 = stops[0].position;
  const pn = stops[stops.length - 1].position;
  const period = pn - p0;
  if (!(period > 1e-6)) return null;
  const out = [];
  const k0 = Math.floor((0 - p0) / period) - 1;
  for (let k = k0; ; k++) {
    const base = k * period;
    if (base + p0 > limit + 1e-6) break;
    for (const s of stops) {
      const p = base + s.position;
      // A stop that closes the previous period lands on 0 and is immediately
      // overridden by the first stop of this period at 0; skip that duplicate.
      if (k < 0 && p <= 1e-6) continue;
      if (p < -1e-6 || p > limit + 1e-6) continue;
      const q = Math.min(limit, Math.max(0, p)) / limit;
      out.push({ color: s.color, position: q });
      if (out.length > maxStops) return null;
    }
  }
  if (out.length === 0 || out.length > maxStops) return null;
  if (out[0].position > 1e-4) out.unshift({ color: patternColorAt(stops, 0, p0, period), position: 0 });
  if (out[out.length - 1].position < 1 - 1e-4) {
    out.push({ color: patternColorAt(stops, limit, p0, period), position: 1 });
  }
  return out.map((s) => ({ color: s.color, position: Math.round(s.position * 10000) / 10000 }));
}

/**
 * Non-repeating stops cropped to the 0..1 gradient line. Stops inside the box
 * are left where they are (Figma already holds the first/last colour before
 * the first and after the last stop). CSS also allows stops outside the box,
 * e.g. after fix-up `red, 120%, blue` puts blue at 1.2: those are dropped and
 * a boundary stop with the colour the gradient has at 0 or 1 is added, so the
 * inside of the box keeps the CSS colours instead of having the out-of-range
 * positions squashed into 0..1. Positions are rounded to 4 decimals.
 */
function cropStops(stops) {
  const first = stops[0];
  const last = stops[stops.length - 1];
  const round4 = (p) => Math.round(Math.max(0, Math.min(1, p)) * 10000) / 10000;
  if (!(first.position < -1e-6) && !(last.position > 1 + 1e-6)) {
    return stops.map((s) => ({ color: s.color, position: round4(s.position) }));
  }
  const out = stops.filter((s) => s.position >= -1e-6 && s.position <= 1 + 1e-6);
  if (first.position < -1e-6) out.unshift({ color: gradientColorAt(stops, 0), position: 0 });
  if (last.position > 1 + 1e-6) out.push({ color: gradientColorAt(stops, 1), position: 1 });
  if (out.length === 1) {
    // Every stop fell outside the box: a flat colour across the whole line.
    const c = out[0].color;
    out.splice(0, 1, { color: c, position: 0 }, { color: c, position: 1 });
  }
  return out.map((s) => ({ color: s.color, position: round4(s.position) }));
}

/**
 * One CSS gradient layer -> scene layer descriptor, or null when it cannot be
 * represented exactly and is skipped rather than approximated:
 *   linear-gradient()            -> { kind: "linear", angle, stops }
 *   radial-gradient()            -> { kind: "radial", cx, cy, rx, ry, stops }
 *   conic-gradient()             -> { kind: "conic", cx, cy, from, stops }
 * Repeating variants expand to plain stops over 0..1. `cx/cy/rx/ry` are CSS
 * pixels from the box's top-left corner; `angle`/`from` are CSS degrees
 * (0 = up, clockwise). Colours are `#rrggbb[aa]`; positions are 0..1 of the
 * gradient line (linear/radial) or of a full turn (conic). Transition hints
 * are expanded into plain stops (see `expandHints`) and colour interpolation
 * methods (`in oklab`, `in oklch longer hue`, ...) are resampled into sRGB
 * stops (see `finishStops`). Layers whose stops cannot be read, or that
 * `finishStops` refuses (see there), are skipped rather than approximated.
 */
function parseGradientLayer(layer, width, height) {
  const m = /^(repeating-)?(linear|radial|conic)-gradient\(/i.exec(layer);
  if (!m || !layer.endsWith(")")) return null;
  const repeating = !!m[1];
  const type = m[2].toLowerCase();
  const inner = layer.slice(layer.indexOf("(") + 1, -1);
  const parts = splitTopLevel(inner, ",");
  if (parts.length < 2) return null;
  const w = width > 0 ? width : 1;
  const h = height > 0 ? height : 1;

  if (type === "linear") {
    let angle = 180;
    let stopParts = parts;
    let method = null;
    const ex = extractInterpolation(parts[0]);
    if (!ex) return null;
    const first = parts[0].trim().toLowerCase();
    if (ex.method !== null || first.startsWith("to ") || first.endsWith("deg")) {
      method = ex.method;
      if (ex.rest.trim()) {
        const a = gradientAngle(ex.rest, w, h);
        if (a === null) return null;
        angle = a;
      }
      stopParts = parts.slice(1);
    }
    const rad = (angle * Math.PI) / 180;
    const lineLen = Math.max(Math.abs(w * Math.sin(rad)) + Math.abs(h * Math.cos(rad)), 1e-3);
    const raw = finishStops(
      parseStops(stopParts, (tok) => {
        const mm = /^(-?[\d.]+)(px|%)$/.exec(tok.toLowerCase());
        if (!mm) return null;
        const n = Number(mm[1]);
        return mm[2] === "%" ? n / 100 : n / lineLen;
      }),
      method
    );
    if (!raw) return null;
    const stops = repeating ? repeatStops(raw) : cropStops(raw);
    if (!stops) return null;
    return { kind: "linear", angle: round2(angle), stops };
  }

  const ex0 = extractInterpolation(parts[0]);
  if (!ex0) return null;
  const method = ex0.method;
  const firstTok = words(ex0.rest)[0];
  const hasPrelude = method !== null || !(firstTok && parseColor(firstTok, true));
  const stopParts = hasPrelude ? parts.slice(1) : parts;
  if (stopParts.length < 2) return null;

  if (type === "radial") {
    const prelude = hasPrelude
      ? parseRadialPrelude(ex0.rest, w, h)
      : { shape: "ellipse", extent: "farthest-corner", explicit: null, center: [w / 2, h / 2] };
    if (!prelude) return null;
    const [rx, ry] = radialRadii(prelude, w, h);
    if (!(rx > 1e-6) || !(ry > 1e-6)) return null;
    const raw = finishStops(
      parseStops(stopParts, (tok) => {
        const mm = /^(-?[\d.]+)(px|%)$/.exec(tok.toLowerCase());
        if (!mm) return null;
        const n = Number(mm[1]);
        return mm[2] === "%" ? n / 100 : n / rx;
      }),
      method
    );
    if (!raw) return null;
    let stops;
    let outRx = rx;
    let outRy = ry;
    if (repeating) {
      // CSS keeps tiling a repeating radial gradient past its ending shape up
      // to the farthest box corner. Figma instead clamps (unpredictably, to
      // the second-to-last stop when the last two share position 1.0), so the
      // pattern is tiled up to that corner and the radii are scaled by the
      // same factor: the old unit `limit` becomes 1.0.
      const cx = prelude.center[0];
      const cy = prelude.center[1];
      const limit = Math.max(
        1,
        ...[
          [0, 0],
          [w, 0],
          [0, h],
          [w, h],
        ].map(([x, y]) => Math.hypot((x - cx) / rx, (y - cy) / ry))
      );
      stops = repeatStops(raw, 256, limit);
      if (!stops) return null;
      outRx = rx * limit;
      outRy = ry * limit;
    } else {
      stops = cropStops(raw);
    }
    if (!stops) return null;
    return {
      kind: "radial",
      cx: round2(prelude.center[0]),
      cy: round2(prelude.center[1]),
      rx: round2(outRx),
      ry: round2(outRy),
      stops,
    };
  }

  // conic-gradient(): stop positions are a fraction of one turn.
  const prelude = hasPrelude ? parseConicPrelude(ex0.rest, w, h) : { fromDeg: 0, center: [w / 2, h / 2] };
  if (!prelude) return null;
  const raw = finishStops(
    parseStops(stopParts, (tok) => {
      const t = tok.toLowerCase();
      if (t.endsWith("%")) {
        const n = parseFloat(t);
        return Number.isFinite(n) ? n / 100 : null;
      }
      const deg = parseAngleDeg(t);
      return deg === null ? null : deg / 360;
    }),
    method
  );
  if (!raw) return null;
  const stops = repeating ? repeatStops(raw) : cropStops(raw);
  if (!stops) return null;
  return {
    kind: "conic",
    cx: round2(prelude.center[0]),
    cy: round2(prelude.center[1]),
    from: round2(prelude.fromDeg % 360),
    stops,
  };
}

/** `url("...")` layer -> the URL with CSS escapes removed, or null. */
function parseUrlLayer(layer) {
  const m = /^url\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^)\s]*))\s*\)$/i.exec(layer);
  if (!m) return null;
  const raw = m[1] ?? m[2] ?? m[3] ?? "";
  return raw.replace(/\\(.)/g, "$1");
}

/**
 * Figma image fit for a CSS `background-size` + `background-repeat` pair:
 * cover -> FILL, contain -> FIT, 100% 100% -> STRETCH, repeating at natural
 * size -> TILE. Anything else (explicit px sizes, auto + no-repeat) falls back
 * to FILL, the closest honest cover of the box.
 */
function imageModeFor(size, repeat, width, height) {
  const s = (size || "").trim().toLowerCase();
  if (/(^|\s)cover(\s|$)/.test(s)) return "FILL";
  if (/(^|\s)contain(\s|$)/.test(s)) return "FIT";
  if (repeat && repeat !== "no-repeat") return "TILE";
  const parts = s.split(/\s+/).filter(Boolean);
  if (parts.length === 2) {
    const pct = parts.every((p) => p === "100%");
    const pxPair =
      parts[0].endsWith("px") &&
      parts[1].endsWith("px") &&
      Math.abs(parseFloat(parts[0]) - width) < 0.5 &&
      Math.abs(parseFloat(parts[1]) - height) < 0.5;
    if (pct || pxPair) return "STRETCH";
  }
  return "FILL";
}

/** `background-position` axis -> { pct } (percentage of leftover space) or { px }. */
function parsePositionAxis(raw, fallbackPct) {
  const t = String(raw == null ? "" : raw).trim().toLowerCase();
  if (!t) return { pct: fallbackPct };
  if (t === "left" || t === "top") return { pct: 0 };
  if (t === "center") return { pct: 50 };
  if (t === "right" || t === "bottom") return { pct: 100 };
  if (t.endsWith("%")) {
    const n = parseFloat(t);
    if (Number.isFinite(n)) return { pct: n };
  }
  if (t.endsWith("px")) {
    const n = parseFloat(t);
    if (Number.isFinite(n)) return { px: n };
  }
  const n = parseFloat(t);
  return Number.isFinite(n) ? { px: n } : { pct: fallbackPct };
}

/** One `background-position` layer ("50% 100%" or "x y" keyword form). */
function parsePositionLayer(raw) {
  const parts = String(raw || "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { x: parsePositionAxis("", 0), y: parsePositionAxis("", 0) };
  if (parts.length === 1) {
    const t = parts[0].toLowerCase();
    if (t === "top" || t === "bottom") {
      return { x: parsePositionAxis("center", 50), y: parsePositionAxis(t, 0) };
    }
    return { x: parsePositionAxis(t, 0), y: parsePositionAxis("center", 50) };
  }
  return { x: parsePositionAxis(parts[0], 0), y: parsePositionAxis(parts[1], 0) };
}

/** `background-repeat` layer -> per-axis repeat flags. */
function parseRepeatAxes(repeat) {
  const t = String(repeat || "").trim().toLowerCase() || "repeat";
  if (t === "repeat-x") return { x: true, y: false };
  if (t === "repeat-y") return { x: false, y: true };
  const parts = t.split(/\s+/);
  const on = (p) => p !== "no-repeat";
  if (parts.length === 1) {
    const r = on(parts[0]);
    return { x: r, y: r };
  }
  return { x: on(parts[0]), y: on(parts[1]) };
}

/** `background-size` layer resolved to tile size in CSS px. */
function resolveTileSize(size, iw, ih, bw, bh) {
  const s = String(size || "auto").trim().toLowerCase();
  if (s === "cover") {
    const k = Math.max(bw / iw, bh / ih);
    return { w: iw * k, h: ih * k, cover: true };
  }
  if (s === "contain") {
    const k = Math.min(bw / iw, bh / ih);
    return { w: iw * k, h: ih * k, contain: true };
  }
  const parts = s.split(/\s+/).filter(Boolean);
  const len = (tok, base) => {
    if (!tok || tok === "auto") return null;
    if (tok.endsWith("%")) {
      const n = parseFloat(tok);
      return Number.isFinite(n) ? (base * n) / 100 : null;
    }
    if (tok.endsWith("px") || /^-?[\d.]+$/.test(tok)) {
      const n = parseFloat(tok);
      return Number.isFinite(n) ? n : null;
    }
    return null;
  };
  let w = len(parts[0] || "auto", bw);
  let h = len(parts[1] || "auto", bh);
  if (w === null && h === null) {
    w = iw;
    h = ih;
  } else if (w === null) {
    w = h * (iw / ih);
  } else if (h === null) {
    h = w * (ih / iw);
  }
  return { w, h };
}

/** Source-pixel crop of a placed tile, or null when it uses the whole image. */
function cropOf(iw, ih, srcX, srcY, srcW, srcH) {
  const sx = Math.max(0, Math.min(iw - 1, Math.round(srcX)));
  const sy = Math.max(0, Math.min(ih - 1, Math.round(srcY)));
  const sw = Math.max(1, Math.min(iw - sx, Math.round(srcW)));
  const sh = Math.max(1, Math.min(ih - sy, Math.round(srcH)));
  if (sx === 0 && sy === 0 && sw === iw && sh === ih) return null;
  return { sx, sy, sw, sh };
}

/** Visible window of a single (non-repeating) tile along one axis. */
function tileAxis(boxLen, off, tileLen, imgLen) {
  const lo = Math.max(0, off);
  const hi = Math.min(boxLen, off + tileLen);
  if (hi - lo <= 0.01) return null;
  const s0 = ((lo - off) * imgLen) / tileLen;
  const s1 = ((hi - off) * imgLen) / tileLen;
  const full =
    Math.abs(lo) < 0.51 &&
    Math.abs(hi - boxLen) < 0.51 &&
    Math.abs(s0) < 0.51 &&
    Math.abs(s1 - imgLen) < 0.51;
  return { tiled: false, full, lo, hi, s0, s1 };
}

/** Visible part of a repeating axis: whole axis when the tile fits, otherwise
 * the phase window of the first tile that overlaps the box. */
function repeatAxis(boxLen, off, tileLen, imgLen) {
  if (tileLen <= boxLen + 0.01) {
    return { tiled: true, full: false, lo: 0, hi: boxLen, s0: 0, s1: imgLen };
  }
  let phase = off % tileLen;
  if (phase > 0) phase -= tileLen;
  const lo = Math.max(0, phase);
  const hi = Math.min(boxLen, phase + tileLen);
  if (hi - lo <= 0.01) return null;
  const s0 = ((lo - phase) * imgLen) / tileLen;
  const s1 = ((hi - phase) * imgLen) / tileLen;
  return { tiled: false, full: false, lo, hi, s0, s1 };
}

/**
 * Decide how one CSS background image layer lands inside the element box.
 *
 *   { type: "fill", mode }                       element's own image fill
 *   { type: "crop" | "tile", crop, x, y, w, h }  positioned child rect
 *
 * `fill` is used when Figma's box-filling scale modes express the layer
 * (cover, contain, stretch, plain tiling from the origin). Sprites positioned
 * with `background-position` (icon sheets, hover states) and single-axis
 * repeats (a 1px gradient strip pinned to the bottom) cannot be a fill: they
 * become a cropped or tiled bitmap placed at the CSS-computed offset.
 */
function planUrlLayer(layer, iw, ih, bw, bh) {
  if (!(iw > 0 && ih > 0 && bw > 0 && bh > 0)) return null;
  const rep = parseRepeatAxes(layer.repeat);
  const size = resolveTileSize(layer.size, iw, ih, bw, bh);
  const tw = size.w;
  const th = size.h;
  if (!(tw > 0 && th > 0)) return null;
  if (size.cover && !rep.x && !rep.y) return { type: "fill", mode: "FILL" };
  if (size.contain && !rep.x && !rep.y) return { type: "fill", mode: "FIT" };
  const left = layer.posX.pct != null ? ((bw - tw) * layer.posX.pct) / 100 : layer.posX.px || 0;
  const top = layer.posY.pct != null ? ((bh - th) * layer.posY.pct) / 100 : layer.posY.px || 0;
  const natural = Math.abs(tw - iw) < 0.01 && Math.abs(th - ih) < 0.01;
  const atOrigin = Math.abs(left) < 0.01 && Math.abs(top) < 0.01;

  if (!rep.x && !rep.y) {
    const ax = tileAxis(bw, left, tw, iw);
    const ay = tileAxis(bh, top, th, ih);
    if (!ax || !ay) return null;
    const crop = cropOf(iw, ih, ax.s0, ay.s0, ax.s1 - ax.s0, ay.s1 - ay.s0);
    const w = ax.hi - ax.lo;
    const h = ay.hi - ay.lo;
    const coversBox =
      Math.abs(ax.lo) < 0.51 && Math.abs(ay.lo) < 0.51 && Math.abs(w - bw) < 0.51 && Math.abs(h - bh) < 0.51;
    if (coversBox && !crop) return { type: "fill", mode: "STRETCH" };
    return { type: "crop", crop, x: ax.lo, y: ay.lo, w, h };
  }

  if (!natural) return { type: "fill", mode: "TILE" };
  const ax = rep.x ? repeatAxis(bw, left, tw, iw) : tileAxis(bw, left, tw, iw);
  const ay = rep.y ? repeatAxis(bh, top, th, ih) : tileAxis(bh, top, th, ih);
  if (!ax || !ay) return null;
  if (ax.tiled && ay.tiled) return { type: "fill", mode: "TILE" };
  if (ax.full && ay.full) return { type: "fill", mode: "STRETCH" };
  const crop = cropOf(iw, ih, ax.s0, ay.s0, ax.s1 - ax.s0, ay.s1 - ay.s0);
  const w = ax.hi - ax.lo;
  const h = ay.hi - ay.lo;
  const mode = ax.tiled || ay.tiled ? "TILE" : "STRETCH";
  return { type: "tile", mode, crop, x: ax.lo, y: ay.lo, w, h };
}

/** Crop-cache key for a plan that needs a cut-out bitmap. */
function cropKey(url, crop) {
  return `${url}|${crop.sx},${crop.sy},${crop.sw},${crop.sh}`;
}

/**
 * Computed `background-image` (plus size/repeat/position lists) -> raw layers
 * in CSS order (first = topmost):
 *   { kind: "linear", angle, stops }
 *   { kind: "radial", cx, cy, rx, ry, stops }
 *   { kind: "conic", cx, cy, from, stops }
 *   { kind: "url", url, size, repeat, posX, posY }
 * Unsupported layers (image-set(), gradients whose stops use colour syntax
 * other than rgb()/hex, grey-to-colour gradients in oklch/lch, gradients with
 * degenerate sizes) are skipped rather than approximated.
 */
function parseBackgroundLayers(style, width, height) {
  const value = style.backgroundImage;
  if (!value || value === "none") return [];
  const layerTexts = splitTopLevel(value, ",");
  const sizes = splitTopLevel(style.backgroundSize || "", ",");
  const repeats = splitTopLevel(style.backgroundRepeat || "", ",");
  const posX = splitTopLevel(style.backgroundPositionX || "", ",");
  const posY = splitTopLevel(style.backgroundPositionY || "", ",");
  const positions = splitTopLevel(style.backgroundPosition || "", ",");
  const pick = (list, i) => list[i] ?? list[list.length - 1] ?? "";
  const out = [];
  for (let i = 0; i < layerTexts.length; i++) {
    const text = layerTexts[i];
    const grad = parseGradientLayer(text, width, height);
    if (grad) {
      out.push(grad);
      continue;
    }
    const url = parseUrlLayer(text);
    if (url) {
      let pos;
      if (posX.length > 0 && posY.length > 0 && (posX[0] || posY[0])) {
        pos = {
          x: parsePositionAxis(pick(posX, i), 0),
          y: parsePositionAxis(pick(posY, i), 0),
        };
      } else {
        pos = parsePositionLayer(pick(positions, i));
      }
      out.push({
        kind: "url",
        url,
        size: pick(sizes, i) || "auto",
        repeat: pick(repeats, i) || "repeat",
        posX: pos.x,
        posY: pos.y,
      });
    }
  }
  return out;
}

/** CSS `object-fit` -> Figma image scale mode for <img> elements. */
function objectFitMode(fit) {
  switch ((fit || "").trim().toLowerCase()) {
    case "contain":
      return "FIT";
    case "cover":
      return "FILL";
    case "none":
    case "scale-down":
      return "FIT";
    default:
      return "STRETCH"; // "fill" (the initial value) stretches to the box
  }
}

// ---------- image bytes: hash, base64, fetch ----------

/** SHA-1 of a byte array as 40 lowercase hex chars (Figma's image key). */
function sha1Hex(bytes) {
  const len = bytes.length;
  const padded = new Uint8Array((((len + 8) >> 6) + 1) << 6);
  padded.set(bytes);
  padded[len] = 0x80;
  const dv = new DataView(padded.buffer);
  dv.setUint32(padded.length - 8, Math.floor((len * 8) / 0x100000000));
  dv.setUint32(padded.length - 4, (len * 8) >>> 0);
  let h0 = 0x67452301, h1 = 0xefcdab89, h2 = 0x98badcfe, h3 = 0x10325476, h4 = 0xc3d2e1f0;
  const w = new Uint32Array(80);
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4);
    for (let i = 16; i < 80; i++) {
      const x = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16];
      w[i] = (x << 1) | (x >>> 31);
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4;
    for (let i = 0; i < 80; i++) {
      let f, k;
      if (i < 20) { f = (b & c) | (~b & d); k = 0x5a827999; }
      else if (i < 40) { f = b ^ c ^ d; k = 0x6ed9eba1; }
      else if (i < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8f1bbcdc; }
      else { f = b ^ c ^ d; k = 0xca62c1d6; }
      const t = ((((a << 5) | (a >>> 27)) >>> 0) + f + e + k + w[i]) >>> 0;
      e = d; d = c; c = ((b << 30) | (b >>> 2)) >>> 0; b = a; a = t;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0; h4 = (h4 + e) >>> 0;
  }
  return [h0, h1, h2, h3, h4].map((v) => v.toString(16).padStart(8, "0")).join("");
}

function bytesToBase64(bytes) {
  let out = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    out += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(out);
}

function base64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function parseDataUrl(url) {
  const m = /^data:([^,]*?),(.*)$/is.exec(url);
  if (!m) return null;
  const meta = m[1].split(";");
  const isB64 = meta.length > 1 && meta[meta.length - 1].trim().toLowerCase() === "base64";
  const mime = (meta[0] || "").trim().toLowerCase();
  try {
    const bytes = isB64
      ? base64ToBytes(m[2].replace(/\s+/g, ""))
      : new TextEncoder().encode(decodeURIComponent(m[2]));
    return { bytes, mime };
  } catch {
    return null;
  }
}

function looksLikeSvg(bytes) {
  const head = new TextDecoder("utf-8", { fatal: false })
    .decode(bytes.subarray(0, 512))
    .trimStart()
    .toLowerCase();
  return head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"));
}

/** Decode the image in a Blob/URL to learn its intrinsic pixel size. */
function measureImage(src) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

/**
 * Pixel size for a rasterised SVG: `scale` times the CSS box, capped so the
 * longest side stays at 1024 px (crisp icons without huge bitmaps).
 */
function rasterSize(width, height, scale) {
  const longest = Math.max(width, height) || 1;
  const k = Math.min(scale, 1024 / longest);
  return {
    width: Math.max(1, Math.round(width * k)),
    height: Math.max(1, Math.round(height * k)),
  };
}

/**
 * Rasterise SVG bytes to PNG. `scale` > 1 renders the vector at a larger
 * bitmap (icons then stay sharp when the image fill is scaled or exported);
 * the default is the old natural-size raster.
 */
function rasterizeSvg(src, scale = 1) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const width = img.naturalWidth || 300;
      const height = img.naturalHeight || 150;
      const target = rasterSize(width, height, Math.max(1, scale));
      try {
        const canvas = document.createElement("canvas");
        canvas.width = target.width;
        canvas.height = target.height;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        canvas.toBlob(async (blob) => {
          if (!blob) return resolve(null);
          resolve({ bytes: new Uint8Array(await blob.arrayBuffer()), width: canvas.width, height: canvas.height });
        }, "image/png");
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

const MAX_IMAGE_BYTES = 4_000_000;
const MAX_TOTAL_IMAGE_BYTES = 16_000_000;
const MAX_IMAGE_COUNT = 120;
const MAX_INLINE_SVG_COUNT = 150;

/**
 * URLs that would become image layers under `root`: every visible <img>
 * (currentSrc, the srcset pick the browser actually shows), every `url(...)`
 * layer of computed background-image and background/`content: url(...)` of
 * visible ::before/::after pseudo-elements.
 */
function collectImageUrls(root) {
  const win = root.ownerDocument.defaultView;
  const out = [];
  const seen = new Set();
  const add = (u) => {
    if (u && !seen.has(u) && out.length < MAX_IMAGE_COUNT) {
      seen.add(u);
      out.push(u);
    }
  };
  const addBg = (image) => {
    if (!image || !image.includes("url(")) return;
    for (const l of splitTopLevel(image, ",")) {
      const u = parseUrlLayer(l);
      if (u) add(u);
    }
  };
  const visit = (el) => {
    if (!el || el.nodeType !== 1) return;
    if (SKIP_TAGS.has(el.tagName)) return;
    if (el.tagName === "IMG") {
      const url = el.currentSrc || el.src;
      if (url && el.complete && el.naturalWidth > 0) add(url);
    }
    if (el.tagName === "INPUT" && (el.getAttribute("type") || "").toLowerCase() === "image") {
      const url = el.getAttribute("src") ? el.src : "";
      if (url) add(url);
    }
    const cs = win.getComputedStyle(el);
    if (cs) addBg(cs.backgroundImage);
    // Pseudo-elements can paint their own background image or `content: url(...)`.
    for (const pseudo of ["::before", "::after"]) {
      const ps = win.getComputedStyle(el, pseudo);
      if (!ps || !ps.content || ps.content === "none" || ps.content === "normal") continue;
      if (ps.display === "none" || ps.visibility === "hidden" || ps.visibility === "collapse") continue;
      if (ps.opacity !== "" && Number(ps.opacity) === 0) continue;
      addBg(ps.backgroundImage);
      const u = parsePseudoContent(ps.content).url;
      if (u) add(u);
    }
    for (const c of el.children) visit(c);
  };
  visit(root);
  return out;
}

/**
 * Fetch image bytes for `urls`, hash them (SHA-1) and prepare the payload:
 *   { byUrl: Map<url, { hash, width, height }>, data: { hash: base64 } }
 *
 * Same-origin, data: and CORS-enabled responses work; a cross-origin image
 * that refuses CORS cannot be read from a content script and is skipped (the
 * element keeps its box/fill, just without the bitmap). SVG is rasterised to
 * PNG at its natural size because Figma image fills want a bitmap.
 */
async function loadImages(urls) {
  const byUrl = new Map();
  const data = {};
  let total = 0;
  const loaded = new Map(); // hash -> { hash, width, height }
  for (const url of urls) {
    try {
      const fromData = url.startsWith("data:") ? parseDataUrl(url) : null;
      let bytes, mime, width, height;
      if (fromData) {
        bytes = fromData.bytes;
        mime = fromData.mime;
      } else {
        const res = await fetch(url, { credentials: "omit" });
        if (!res.ok) continue;
        mime = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
        if (mime && !mime.startsWith("image/") && mime !== "application/octet-stream") continue;
        bytes = new Uint8Array(await res.arrayBuffer());
      }
      if (!bytes || bytes.length === 0) continue;

      let dims;
      if (mime === "image/svg+xml" || looksLikeSvg(bytes)) {
        const blobUrl = URL.createObjectURL(new Blob([bytes], { type: "image/svg+xml" }));
        try {
          const natural = await measureImage(blobUrl);
          const longest = Math.max(natural?.width || 0, natural?.height || 0);
          // Small icons are rendered at 4x (up to 128 px) so the vector stays
          // sharp; larger artwork keeps its natural size.
          const scale = longest > 0 ? Math.min(4, Math.max(1, 128 / longest)) : 1;
          const raster = await rasterizeSvg(blobUrl, scale);
          if (!raster) continue;
          bytes = raster.bytes;
          dims = { width: raster.width, height: raster.height };
        } finally {
          URL.revokeObjectURL(blobUrl);
        }
      } else {
        const blobUrl = URL.createObjectURL(new Blob([bytes], { type: mime || "application/octet-stream" }));
        try {
          dims = await measureImage(blobUrl);
        } finally {
          URL.revokeObjectURL(blobUrl);
        }
        if (!dims || !(dims.width > 0) || !(dims.height > 0)) continue;
      }

      if (bytes.length > MAX_IMAGE_BYTES || total + bytes.length > MAX_TOTAL_IMAGE_BYTES) continue;
      const hash = sha1Hex(bytes);
      total += bytes.length;
      const entry = { hash, width: dims.width, height: dims.height };
      loaded.set(hash, entry);
      if (!data[hash]) data[hash] = bytesToBase64(bytes);
      byUrl.set(url, entry);
    } catch {
      // Network error, CORS refusal or undecodable bytes: skip this image.
    }
  }
  return { byUrl, data, bytes: total };
}

/**
 * Cut sprite/phase windows out of the loaded background bitmaps.
 *
 * planUrlLayer() can ask for a sub-rectangle of a background image (sprite
 * sheets moved with `background-position`, layers larger than the box).
 * Decoding, cropping and re-hashing happens once per unique crop and lands in
 * `bank.crops` (key -> { hash, width, height }) plus `bank.data[hash]`, so the
 * synchronous scene builder only has to look the hash up.
 */
async function prepareBackgroundCrops(root, bank) {
  if (!bank || !bank.byUrl || !bank.data) return;
  bank.crops = new Map();
  const win = root.ownerDocument.defaultView;
  const jobs = new Map();
  const planFor = (style, w, h) => {
    if (!style || !(w > 0 && h > 0)) return;
    for (const layer of parseBackgroundLayers(style, w, h)) {
      if (layer.kind !== "url") continue;
      const img = bank.byUrl.get(layer.url);
      if (!img) continue;
      const plan = planUrlLayer(layer, img.width, img.height, w, h);
      if (!plan || plan.type === "fill" || !plan.crop) continue;
      const key = cropKey(layer.url, plan.crop);
      if (!jobs.has(key)) jobs.set(key, { url: layer.url, crop: plan.crop });
    }
  };
  const visit = (el) => {
    if (!el || el.nodeType !== 1) return;
    if (SKIP_TAGS.has(el.tagName)) return;
    const style = win.getComputedStyle(el);
    if (style && style.display !== "none") {
      const rect = el.getBoundingClientRect();
      planFor(style, rect.width, rect.height);
    }
    for (const pseudo of ["::before", "::after"]) {
      const ps = win.getComputedStyle(el, pseudo);
      if (!ps || !ps.content || ps.content === "none" || ps.content === "normal") continue;
      if (ps.display === "none" || ps.visibility === "hidden") continue;
      let w = px(ps.width);
      let h = px(ps.height);
      if (ps.boxSizing !== "border-box") {
        if (w > 0) w += px(ps.paddingLeft) + px(ps.paddingRight) + px(ps.borderLeftWidth) + px(ps.borderRightWidth);
        if (h > 0) h += px(ps.paddingTop) + px(ps.paddingBottom) + px(ps.borderTopWidth) + px(ps.borderBottomWidth);
      }
      planFor(ps, w, h);
    }
    for (const c of el.children) visit(c);
  };
  visit(root);
  if (jobs.size === 0) return;

  const bitmaps = new Map();
  const loadBitmap = async (url) => {
    if (bitmaps.has(url)) return bitmaps.get(url);
    let bmp = null;
    try {
      const img = bank.byUrl.get(url);
      if (img && bank.data[img.hash]) {
        const bytes = base64ToBytes(bank.data[img.hash]);
        bmp = await createImageBitmap(new Blob([bytes]));
      }
    } catch {
      bmp = null;
    }
    bitmaps.set(url, bmp);
    return bmp;
  };
  for (const [key, job] of jobs) {
    try {
      const bmp = await loadBitmap(job.url);
      if (!bmp) continue;
      const { sx, sy, sw, sh } = job.crop;
      const canvas = document.createElement("canvas");
      canvas.width = sw;
      canvas.height = sh;
      const ctx = canvas.getContext("2d");
      if (!ctx) continue;
      ctx.drawImage(bmp, sx, sy, sw, sh, 0, 0, sw, sh);
      const blob = await new Promise((res) => canvas.toBlob(res, "image/png"));
      if (!blob) continue;
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const hash = sha1Hex(bytes);
      if (!bank.data[hash]) bank.data[hash] = bytesToBase64(bytes);
      bank.crops.set(key, { hash, width: sw, height: sh });
    } catch {
      // A crop that cannot be produced leaves the layer uncropped.
    }
  }
}

// ---------------------------------------------------------------------------
// Inline SVG
//
// An inline <svg> is a leaf image in the scene: its markup is cloned, every
// element's computed presentation styles are baked into attributes (external
// page CSS does not exist inside an SVG blob), fragment references
// (`<use href="#icon">`, `url(#grad)`, clip paths) are resolved from the
// document when they live in another sprite, and the result is rasterised at
// 4x the CSS box (capped at 1024 px) into the same image bank as <img> and
// background images. Figma gets a sharp bitmap per icon; editable vector nodes
// are a later engine feature.
// ---------------------------------------------------------------------------

const SVG_NS = "http://www.w3.org/2000/svg";
const XLINK_NS = "http://www.w3.org/1999/xlink";

function isSvgRoot(el) {
  return !!el && el.namespaceURI === SVG_NS && el.localName === "svg";
}

/** Outermost rendered <svg> elements under `root` (not those inside an svg). */
function collectInlineSvgs(root) {
  const win = root.ownerDocument.defaultView;
  const out = [];
  const visit = (el) => {
    if (!el || el.nodeType !== 1) return;
    if (SKIP_TAGS.has(el.tagName)) return;
    if (isSvgRoot(el)) {
      if (el !== root && out.length < MAX_INLINE_SVG_COUNT) {
        const cs = win.getComputedStyle(el);
        const r = el.getBoundingClientRect();
        if (
          cs.display !== "none" &&
          cs.visibility !== "hidden" &&
          cs.visibility !== "collapse" &&
          !(cs.opacity !== "" && Number(cs.opacity) === 0) &&
          r.width > 0 && r.height > 0 &&
          !(r.width <= 2 && r.height <= 2)
        ) {
          out.push(el);
        }
      }
      return;
    }
    for (const c of el.children) visit(c);
  };
  visit(root);
  return out;
}

const SVG_BAKE_PROPS = [
  "fill", "fill-opacity", "fill-rule", "stroke", "stroke-opacity", "stroke-width",
  "stroke-linecap", "stroke-linejoin", "stroke-dasharray", "stroke-dashoffset",
  "stroke-miterlimit", "opacity", "visibility", "clip-rule", "stop-color",
  "stop-opacity", "color", "paint-order", "vector-effect", "shape-rendering",
  "text-anchor", "dominant-baseline", "font-family", "font-size", "font-weight",
  "font-style", "letter-spacing",
];

// Non-inherited presentation properties. They are safe to bake on elements
// inside <defs>/<symbol> and on <use> targets copied from a sprite: inherited
// paint (fill, stroke, color, font...) must keep flowing from the <use> that
// instantiates the symbol, not from the hidden sprite's own context.
const SVG_DEF_BAKE_PROPS = new Set(["opacity", "stop-color", "stop-opacity", "vector-effect"]);
const SVG_DEF_HOSTS =
  "defs,symbol,clipPath,mask,pattern,marker,linearGradient,radialGradient";

/**
 * Copy the computed presentation styles of `orig` and its SVG descendants onto
 * an identical `clone` tree, as presentation attributes. Inline style
 * declarations for those properties are removed so the resolved value wins.
 * Elements inside definition containers (and copied <use> targets, via
 * `minimal`) only get the non-inherited properties baked.
 */
function bakeSvgStyles(orig, clone, win, minimal = false) {
  const origEls = [orig, ...orig.querySelectorAll("*")];
  const cloneEls = [clone, ...clone.querySelectorAll("*")];
  const n = Math.min(origEls.length, cloneEls.length);
  for (let i = 0; i < n; i++) {
    const o = origEls[i];
    const c = cloneEls[i];
    if (o.namespaceURI !== SVG_NS) continue;
    const cs = win.getComputedStyle(o);
    if (!cs) continue;
    const limited =
      minimal || (i > 0 && o.closest && o.closest(SVG_DEF_HOSTS) !== null);
    for (const prop of SVG_BAKE_PROPS) {
      if (limited && !SVG_DEF_BAKE_PROPS.has(prop)) continue;
      const v = cs.getPropertyValue(prop);
      if (v === "") continue;
      c.setAttribute(prop, v);
      if (c.hasAttribute("style") && c.style.getPropertyValue(prop) !== "") {
        c.style.removeProperty(prop);
      }
    }
    // CSS transforms on inner shapes (rotated badges, animated spinners);
    // skipped on the root, where a CSS transform positions the box itself.
    if (i > 0) {
      const tf = cs.transform;
      if (tf && tf !== "none") c.setAttribute("transform", tf);
    }
    if (cs.display === "none") c.setAttribute("display", "none");
    else if (c.getAttribute("display") === "none") c.removeAttribute("display");
  }
}

/**
 * Make every `#id` reference inside `clone` resolvable inside the standalone
 * SVG document: ids defined elsewhere in the page (icon sprites, shared
 * gradients/clip paths) are copied into a <defs> at the top of the clone, with
 * their computed styles baked. `<use>` elements whose target does not exist at
 * all lose their href so they render nothing instead of a broken reference.
 */
function resolveSvgRefs(clone, doc, win) {
  const present = new Set();
  const reindex = () => {
    present.clear();
    for (const n of clone.querySelectorAll("[id]")) present.add(n.getAttribute("id"));
  };
  reindex();
  let defs = null;

  const copyTarget = (id, depth) => {
    if (present.has(id)) return true;
    if (!id || depth > 6) return false;
    const target = doc.getElementById(id);
    if (!target || target.namespaceURI !== SVG_NS) return false;
    const tc = target.cloneNode(true);
    // A sprite's own context is not the <use> context: only non-inherited
    // properties are baked here, paint is inherited from the <use> at render.
    bakeSvgStyles(target, tc, win, true);
    if (!defs) {
      defs = doc.createElementNS(SVG_NS, "defs");
      clone.insertBefore(defs, clone.firstChild);
    }
    defs.appendChild(tc);
    present.add(id);
    resolveIn(tc, depth + 1);
    return true;
  };

  const resolveIn = (scope, depth) => {
    const els = [scope, ...scope.querySelectorAll("*")];
    for (const el of els) {
      for (const attr of ["href", "xlink:href"]) {
        const v = el.getAttribute(attr);
        if (v && v.startsWith("#")) {
          if (!copyTarget(v.slice(1), depth) && el.localName === "use") {
            el.removeAttribute(attr);
          }
        }
      }
      for (const attr of [...el.attributes]) {
        if (attr.name === "href" || attr.name === "xlink:href") continue;
        if (!attr.value || !attr.value.includes("url(")) continue;
        for (const m of attr.value.matchAll(/url\(\s*['"]?#([^'")\s]+)['"]?\s*\)/g)) {
          copyTarget(m[1], depth);
        }
      }
    }
  };
  resolveIn(clone, 0);
}

/** Standalone SVG text for an inline <svg>, sized to its CSS box. */
function serializeInlineSvg(el, doc, win) {
  const box = el.getBoundingClientRect();
  const w = Math.max(1, Math.round(box.width * 100) / 100);
  const h = Math.max(1, Math.round(box.height * 100) / 100);
  const clone = el.cloneNode(true);
  bakeSvgStyles(el, clone, win);
  resolveSvgRefs(clone, doc, win);
  clone.setAttribute("xmlns", SVG_NS);
  clone.setAttribute("xmlns:xlink", XLINK_NS);
  if (!clone.hasAttribute("viewBox")) clone.setAttribute("viewBox", `0 0 ${w} ${h}`);
  clone.setAttribute("width", String(w));
  clone.setAttribute("height", String(h));
  // A page rule like `svg { width: 100% }` written inline must not fight the
  // box size that was just set as attributes.
  if (clone.hasAttribute("style")) {
    clone.style.removeProperty("width");
    clone.style.removeProperty("height");
    clone.style.removeProperty("transform");
    if (clone.getAttribute("style") === "") clone.removeAttribute("style");
  }
  let text = new XMLSerializer().serializeToString(clone);
  if (!/^<svg[^>]*\sxmlns=/.test(text)) {
    text = text.replace(/^<svg/, `<svg xmlns="${SVG_NS}"`);
  }
  return { text, width: w, height: h };
}

function rasterizeSvgText(svgText, cssW, cssH) {
  const target = rasterSize(cssW, cssH, 4);
  const url = URL.createObjectURL(new Blob([svgText], { type: "image/svg+xml;charset=utf-8" }));
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = target.width;
        canvas.height = target.height;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        URL.revokeObjectURL(url);
        canvas.toBlob(async (blob) => {
          if (!blob) return resolve(null);
          resolve({ bytes: new Uint8Array(await blob.arrayBuffer()), width: canvas.width, height: canvas.height });
        }, "image/png");
      } catch {
        URL.revokeObjectURL(url);
        resolve(null);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    img.src = url;
  });
}

/**
 * Rasterise `elements` (from collectInlineSvgs) into `bank`:
 * bank.byEl gets Element -> { hash, width, height }, bytes are merged into
 * bank.data under their SHA-1 and share the image byte budget. Identical
 * icon markup at the same size is rasterised once.
 */
async function loadInlineSvgs(elements, bank) {
  if (!bank || !elements || elements.length === 0) return;
  const doc = elements[0].ownerDocument;
  const win = doc.defaultView;
  if (!bank.byEl) bank.byEl = new Map();
  if (!bank.vecByEl) bank.vecByEl = new Map();
  const cache = new Map();
  let total = bank.bytes || 0;
  const limit = Math.min(elements.length, MAX_INLINE_SVG_COUNT);
  for (let i = 0; i < limit; i++) {
    const el = elements[i];
    try {
      const { text, width: cssW, height: cssH } = serializeInlineSvg(el, doc, win);
      // Simple icons become vector layers (no bitmap at all).
      const vec = svgVectorLayers(el, win, cssW, cssH);
      if (vec && vec.length > 0) {
        bank.vecByEl.set(el, vec);
        continue;
      }
      const key = `${cssW}x${cssH}|${text}`;
      let entry = cache.get(key);
      if (entry === undefined) {
        const raster = await rasterizeSvgText(text, cssW, cssH);
        if (!raster) {
          cache.set(key, null);
          continue;
        }
        const hash = sha1Hex(raster.bytes);
        if (!bank.data[hash]) {
          if (raster.bytes.length > MAX_IMAGE_BYTES || total + raster.bytes.length > MAX_TOTAL_IMAGE_BYTES) {
            cache.set(key, null);
            continue;
          }
          total += raster.bytes.length;
          bank.bytes = total;
          bank.data[hash] = bytesToBase64(raster.bytes);
        }
        entry = { hash, width: raster.width, height: raster.height };
        cache.set(key, entry);
      }
      if (entry) bank.byEl.set(el, entry);
    } catch {
      // Unserialisable or undecodable SVG: this icon is skipped, the rest works.
    }
  }
}

// --- Inline <svg> as a Figma vector network --------------------------------
//
// A simple inline icon (styling by the svg root, no <defs>, no <use>, solid
// fill/stroke) becomes one `vector` layer per painted shape instead of a
// PNG. Anything harder (gradients, <use>, <text>, masks, filters, <image>,
// non-uniform transforms) returns null from svgVectorLayers and the raster
// path above still handles it.

const SVG_VECTOR_SHAPES = new Set(["path", "rect", "circle", "ellipse", "line", "polygon", "polyline"]);
const SVG_VECTOR_SKIP = new Set([
  "title", "desc", "metadata", "defs", "symbol", "clipPath", "mask", "pattern",
  "marker", "linearGradient", "radialGradient", "filter", "style", "script",
  "text", "tspan", "textPath", "image", "use", "foreignObject", "animate",
  "animateTransform", "animateMotion", "set", "view", "switch", "a",
]);

const SVG_NUM_RE = /[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/y;

/** SVG arc flags may be written without spaces ("a1 1 0 011 1"). */
function readSvgFlag(d, i) {
  while (i < d.length && /\s/.test(d[i])) i++;
  if (d[i] !== "0" && d[i] !== "1") return null;
  return { v: d[i] === "1" ? 1 : 0, i: i + 1 };
}

function readSvgNumber(d, i) {
  while (i < d.length && /\s/.test(d[i])) i++;
  SVG_NUM_RE.lastIndex = i;
  const m = SVG_NUM_RE.exec(d);
  if (!m) return null;
  return { v: Number(m[0]), i: SVG_NUM_RE.lastIndex };
}

function readSvgPair(d, i) {
  let r = readSvgNumber(d, i);
  if (!r) return null;
  const x = r.v;
  i = r.i;
  while (i < d.length && /\s/.test(d[i])) i++;
  if (d[i] === ",") i++;
  r = readSvgNumber(d, i);
  if (!r) return null;
  return { x, y: r.v, i: r.i };
}

/**
 * Endpoint parameterisation of an SVG arc -> cu01 [x1 y1 x2 y2] (cu before
 * cu+1, all in absolute coordinates). Split at the horizontal/vertical
 * extrema, then each piece becomes one cubic.
 */
function arcToCubics(x1, y1, rxIn, ryIn, phiDeg, large, sweep, x2, y2) {
  let rx = Math.abs(rxIn), ry = Math.abs(ryIn);
  if (rx < 1e-9 || ry < 1e-9 || (Math.abs(x1 - x2) < 1e-9 && Math.abs(y1 - y2) < 1e-9)) return null;
  const phi = (phiDeg * Math.PI) / 180;
  const cos = Math.cos(phi), sin = Math.sin(phi);
  const dx = (x1 - x2) / 2, dy = (y1 - y2) / 2;
  const x1p = cos * dx + sin * dy, y1p = -sin * dx + cos * dy;
  const lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lam > 1) { const s = Math.sqrt(lam); rx *= s; ry *= s; }
  const rx2 = rx * rx, ry2 = ry * ry;
  const num = rx2 * ry2 - rx2 * y1p * y1p - ry2 * x1p * x1p;
  const den = rx2 * y1p * y1p + ry2 * x1p * x1p;
  const coef = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, num / den));
  const cxp = (coef * rx * y1p) / ry, cyp = (-coef * ry * x1p) / rx;
  const cx = cos * cxp - sin * cyp + (x1 + x2) / 2;
  const cy = sin * cxp + cos * cyp + (y1 + y2) / 2;
  const ang = (ux, uy, vx, vy) => {
    const dot = ux * vx + uy * vy;
    const len = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    const a = Math.acos(Math.max(-1, Math.min(1, dot / len)));
    return ux * vy - uy * vx < 0 ? -a : a;
  };
  const t1 = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let dt = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (!sweep && dt > 0) dt -= 2 * Math.PI;
  if (sweep && dt < 0) dt += 2 * Math.PI;
  if (Math.abs(dt) < 1e-9) return null;
  // Split points at the ellipse's axis-aligned extrema (where atan2 of the
  // tangent rotates by 90 degrees).
  const n = Math.max(1, Math.ceil(Math.abs(dt) / (Math.PI / 2) - 1e-9));
  const step = dt / n;
  const pt = (t) => [cx + rx * Math.cos(t) * cos - ry * Math.sin(t) * sin, cy + rx * Math.cos(t) * sin + ry * Math.sin(t) * cos];
  const tan = (t) => [-rx * Math.sin(t) * cos - ry * Math.cos(t) * sin, -rx * Math.sin(t) * sin + ry * Math.cos(t) * cos];
  const k = (4 / 3) * Math.tan(step / 4);
  const out = [];
  for (let i = 0; i < n; i++) {
    const t0 = t1 + i * step, t1b = t0 + step;
    const p0 = pt(t0), p3 = pt(t1b), d0 = tan(t0), d1 = tan(t1b);
    out.push([p0[0] + k * d0[0], p0[1] + k * d0[1], p3[0] - k * d1[0], p3[1] - k * d1[1], p3[0], p3[1]]);
  }
  return out;
}

/**
 * SVG path `d` -> moveTo/lineTo/curveTo/close/arcTo ops (absolute). Returns
 * null when the data cannot be parsed (the caller falls back to a PNG).
 */
function parseSvgPathOps(d) {
  if (typeof d !== "string") return null;
  const ops = [];
  let i = 0, cmd = null;
  let cx = 0, cy = 0, sx = 0, sy = 0, lcx = 0, lcy = 0, lqx = 0, lqy = 0;
  let prevCurve = false, prevQuad = false;
  const skip = () => { while (i < d.length && /[\s,]/.test(d[i])) i++; };
  const atEnd = () => { skip(); return i >= d.length; };
  const num = () => { const r = readSvgNumber(d, i); if (!r) return null; i = r.i; return r.v; };
  while (true) {
    skip();
    if (i >= d.length) break;
    if (/[a-zA-Z]/.test(d[i])) {
      cmd = d[i];
      i++;
    } else if (cmd === null) return null;
    else if (cmd === "M") cmd = "L";
    else if (cmd === "m") cmd = "l";
    const rel = cmd === cmd.toLowerCase();
    const C = cmd.toUpperCase();
    const pair = () => { const x = num(); if (x === null) return null; skip(); if (d[i] === ",") i++; const y = num(); if (y === null) return null; return [x, y]; };
    if (C === "Z") {
      ops.push({ t: "Z" });
      cx = sx; cy = sy;
      prevCurve = prevQuad = false;
      if (!atEnd() && !/[a-zA-Z]/.test(d[i])) return null;
      continue;
    }
    if (C === "M") {
      const p = pair(); if (!p) return null;
      const x = rel ? cx + p[0] : p[0], y = rel ? cy + p[1] : p[1];
      ops.push({ t: "M", x, y });
      cx = sx = x; cy = sy = y;
      prevCurve = prevQuad = false;
      continue;
    }
    if (C === "L") {
      const p = pair(); if (!p) return null;
      const x = rel ? cx + p[0] : p[0], y = rel ? cy + p[1] : p[1];
      ops.push({ t: "L", x, y });
      cx = x; cy = y; prevCurve = prevQuad = false;
      continue;
    }
    if (C === "H") {
      const xr = num(); if (xr === null) return null;
      const x = rel ? cx + xr : xr;
      ops.push({ t: "L", x, y: cy });
      cx = x; prevCurve = prevQuad = false;
      continue;
    }
    if (C === "V") {
      const yr = num(); if (yr === null) return null;
      const y = rel ? cy + yr : yr;
      ops.push({ t: "L", x: cx, y });
      cy = y; prevCurve = prevQuad = false;
      continue;
    }
    if (C === "C" || C === "S") {
      let x1, y1, x2, y2, e;
      if (C === "C") {
        const a = pair(), b = pair(), c = pair();
        if (!a || !b || !c) return null;
        x1 = rel ? cx + a[0] : a[0]; y1 = rel ? cy + a[1] : a[1];
        x2 = rel ? cx + b[0] : b[0]; y2 = rel ? cy + b[1] : b[1];
        e = c;
      } else {
        const b = pair(), c = pair();
        if (!b || !c) return null;
        x1 = prevCurve ? 2 * cx - lcx : cx;
        y1 = prevCurve ? 2 * cy - lcy : cy;
        x2 = rel ? cx + b[0] : b[0]; y2 = rel ? cy + b[1] : b[1];
        e = c;
      }
      const x = rel ? cx + e[0] : e[0], y = rel ? cy + e[1] : e[1];
      ops.push({ t: "C", x1, y1, x2, y2, x, y });
      lcx = x2; lcy = y2; cx = x; cy = y; prevCurve = true; prevQuad = false;
      continue;
    }
    if (C === "Q" || C === "T") {
      let qx, qy;
      if (C === "Q") {
        const a = pair(); if (!a) return null;
        qx = rel ? cx + a[0] : a[0]; qy = rel ? cy + a[1] : a[1];
      } else {
        qx = prevQuad ? 2 * cx - lqx : cx;
        qy = prevQuad ? 2 * cy - lqy : cy;
      }
      const e = pair(); if (!e) return null;
      const x = rel ? cx + e[0] : e[0], y = rel ? cy + e[1] : e[1];
      ops.push({
        t: "C",
        x1: cx + (2 / 3) * (qx - cx), y1: cy + (2 / 3) * (qy - cy),
        x2: x + (2 / 3) * (qx - x), y2: y + (2 / 3) * (qy - y),
        x, y,
      });
      lqx = qx; lqy = qy; cx = x; cy = y; prevQuad = true; prevCurve = false;
      continue;
    }
    if (C === "A") {
      const rx = num(), ry = num(), rot = num();
      if (rx === null || ry === null || rot === null) return null;
      const f1 = readSvgFlag(d, i); if (!f1) return null;
      const f2 = readSvgFlag(d, f1.i); if (!f2) return null;
      i = f2.i;
      const e = pair(); if (!e) return null;
      const x = rel ? cx + e[0] : e[0], y = rel ? cy + e[1] : e[1];
      const cubics = arcToCubics(cx, cy, rx, ry, rot, f1.v, f2.v, x, y);
      if (cubics) for (const c of cubics) ops.push({ t: "C", x1: c[0], y1: c[1], x2: c[2], y2: c[3], x: c[4], y: c[5] });
      else ops.push({ t: "L", x, y });
      cx = x; cy = y; prevCurve = prevQuad = false;
      continue;
    }
    return null;
  }
  return ops;
}

/** SVG basic shape -> path ops (in the shape's own user units). */
function svgShapeOps(shape) {
  const n = (name, def = 0) => {
    const v = parseFloat(shape.getAttribute(name));
    return Number.isFinite(v) ? v : def;
  };
  switch (shape.localName) {
    case "path":
      return parseSvgPathOps(shape.getAttribute("d"));
    case "rect": {
      const x = n("x"), y = n("y"), w = n("width"), h = n("height");
      if (!(w > 0 && h > 0)) return [];
      let rx = n("rx", NaN), ry = n("ry", NaN);
      if (Number.isNaN(rx) && Number.isNaN(ry)) rx = ry = 0;
      else if (Number.isNaN(rx)) rx = ry;
      else if (Number.isNaN(ry)) ry = rx;
      rx = Math.min(Math.max(rx, 0), w / 2); ry = Math.min(Math.max(ry, 0), h / 2);
      if (rx === 0 || ry === 0) {
        return [
          { t: "M", x, y }, { t: "L", x: x + w, y },
          { t: "L", x: x + w, y: y + h }, { t: "L", x, y: y + h }, { t: "Z" },
        ];
      }
      const k = 0.5522847498307936;
      return [
        { t: "M", x: x + rx, y },
        { t: "L", x: x + w - rx, y },
        { t: "C", x1: x + w - rx + k * rx, y1: y, x2: x + w, y2: y + ry - k * ry, x: x + w, y: y + ry },
        { t: "L", x: x + w, y: y + h - ry },
        { t: "C", x1: x + w, y1: y + h - ry + k * ry, x2: x + w - rx + k * rx, y2: y + h, x: x + w - rx, y: y + h },
        { t: "L", x: x + rx, y: y + h },
        { t: "C", x1: x + rx - k * rx, y1: y + h, x2: x, y2: y + h - ry + k * ry, x, y: y + h - ry },
        { t: "L", x, y: y + ry },
        { t: "C", x1: x, y1: y + ry - k * ry, x2: x + rx - k * rx, y2: y, x: x + rx, y },
        { t: "Z" },
      ];
    }
    case "circle":
    case "ellipse": {
      const cx = n("cx"), cy = n("cy");
      const rx = shape.localName === "circle" ? n("r") : n("rx");
      const ry = shape.localName === "circle" ? n("r") : n("ry");
      if (!(rx > 0 && ry > 0)) return [];
      const k = 0.5522847498307936;
      return [
        { t: "M", x: cx + rx, y: cy },
        { t: "C", x1: cx + rx, y1: cy + k * ry, x2: cx + k * rx, y2: cy + ry, x: cx, y: cy + ry },
        { t: "C", x1: cx - k * rx, y1: cy + ry, x2: cx - rx, y2: cy + k * ry, x: cx - rx, y: cy },
        { t: "C", x1: cx - rx, y1: cy - k * ry, x2: cx - k * rx, y2: cy - ry, x: cx, y: cy - ry },
        { t: "C", x1: cx + k * rx, y1: cy - ry, x2: cx + rx, y2: cy - k * ry, x: cx + rx, y: cy },
        { t: "Z" },
      ];
    }
    case "line": {
      const x1 = n("x1"), y1 = n("y1"), x2 = n("x2"), y2 = n("y2");
      return [{ t: "M", x: x1, y: y1 }, { t: "L", x: x2, y: y2 }];
    }
    case "polygon":
    case "polyline": {
      const nums = (shape.getAttribute("points") || "").match(/[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g) || [];
      if (nums.length < 4) return [];
      const ops = [];
      for (let i = 0; i + 1 < nums.length; i += 2) {
        ops.push({ t: i === 0 ? "M" : "L", x: Number(nums[i]), y: Number(nums[i + 1]) });
      }
      if (shape.localName === "polygon") ops.push({ t: "Z" });
      return ops;
    }
    default:
      return null;
  }
}

/** Parse an SVG `transform` attribute into a 2x3 matrix [a b c d e f]. */
function svgTransformMatrix(attr) {
  let m = [1, 0, 0, 1, 0, 0];
  if (!attr) return m;
  const mul = (p, q) => [
    p[0] * q[0] + p[2] * q[1], p[1] * q[0] + p[3] * q[1],
    p[0] * q[2] + p[2] * q[3], p[1] * q[2] + p[3] * q[3],
    p[0] * q[4] + p[2] * q[5] + p[4], p[1] * q[4] + p[3] * q[5] + p[5],
  ];
  const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g;
  let mm;
  while ((mm = re.exec(attr)) !== null) {
    const a = (mm[2].match(/[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g) || []).map(Number);
    const rad = (d) => (d * Math.PI) / 180;
    let n = [1, 0, 0, 1, 0, 0];
    switch (mm[1]) {
      case "matrix": if (a.length === 6) n = a; break;
      case "translate": n = [1, 0, 0, 1, a[0] || 0, a[1] || 0]; break;
      case "scale": n = [a[0] ?? 1, 0, 0, a[1] ?? a[0] ?? 1, 0, 0]; break;
      case "rotate": {
        const r = rad(a[0] || 0), c = Math.cos(r), s = Math.sin(r);
        if (a.length >= 3) {
          n = [c, s, -s, c, a[1] - c * a[1] + s * a[2], a[2] - s * a[1] - c * a[2]];
        } else {
          n = [c, s, -s, c, 0, 0];
        }
        break;
      }
      case "skewX": n = [1, 0, Math.tan(rad(a[0] || 0)), 1, 0, 0]; break;
      case "skewY": n = [1, Math.tan(rad(a[0] || 0)), 0, 1, 0, 0]; break;
    }
    m = mul(m, n);
  }
  return m;
}

/**
 * Resolve the viewBox mapping: SVG user units -> CSS px of the element box
 * (xMidYMid meet, the default). Returns [sx, sy, tx, ty] or null.
 */
function svgViewBoxTransform(el, cssW, cssH) {
  const vb = (el.getAttribute("viewBox") || "").trim().split(/[\s,]+/).map(Number);
  if (vb.length === 4 && vb.every(Number.isFinite) && vb[2] > 0 && vb[3] > 0) {
    const [vx, vy, vw, vh] = vb;
    const par = (el.getAttribute("preserveAspectRatio") || "xMidYMid meet").trim();
    const s = par.startsWith("none") ? null : Math.min(cssW / vw, cssH / vh);
    if (s !== null) {
      let ax = 0.5, ay = 0.5;
      if (/^xMin/.test(par)) ax = 0; else if (/^xMax/.test(par)) ax = 1;
      if (/YMin/.test(par)) ay = 0; else if (/YMax/.test(par)) ay = 1;
      const tx = (cssW - vw * s) * ax - vx * s;
      const ty = (cssH - vh * s) * ay - vy * s;
      return [s, s, tx, ty];
    }
    return [cssW / vw, cssH / vh, -vx * (cssW / vw), -vy * (cssH / vh)];
  }
  // No viewBox: user unit = CSS px, scaled by width/height attributes if any.
  const wa = parseFloat(el.getAttribute("width")), ha = parseFloat(el.getAttribute("height"));
  const sx = wa > 0 ? cssW / wa : 1, sy = ha > 0 ? cssH / ha : 1;
  if (Math.abs(sx - sy) > 1e-6) return null;
  return [sx, sy, 0, 0];
}

const _vecMat = {
  identity: () => [1, 0, 0, 1, 0, 0],
  mul: (p, q) => [
    p[0] * q[0] + p[2] * q[1], p[1] * q[0] + p[3] * q[1],
    p[0] * q[2] + p[2] * q[3], p[1] * q[2] + p[3] * q[3],
    p[0] * q[4] + p[2] * q[5] + p[4], p[1] * q[4] + p[3] * q[5] + p[5],
  ],
  apply: (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]],
};

/**
 * Ops -> Figma vector network. `m` maps local coordinates to CSS px. Each
 * subpath becomes its own vertex/segment run; closed subpaths (even a fill
 * with no `Z`, as SVG fills do) get the closing segment and a region loop.
 */
/**
 * SVG path ops -> Figma vector network (see docs/VECTOR-NODES.md). Every
 * subpath becomes a chain of segments. A closed subpath also gets ONE vertex
 * duplicating its first point: the chain's last segment ends on that duplicate
 * (the fixture sample closes loop 0..15 with segment 15 -> 16, vertex 16 ==
 * vertex 0). A path that already ends on its first point uses that last vertex
 * as the duplicate. A region loop lists SEGMENT indices in traversal order
 * (the wire format indexes segments, not vertices). All loops of the shape
 * form one region; open subpaths keep segments only (stroke), and
 * `out.openRuns` counts open subpaths with area so the caller can fall back
 * when such a shape is filled.
 */
function opsToNetwork(ops, m, out) {
  const tr = (x, y) => _vecMat.apply(m, x, y);
  const addVertex = (x, y) => { out.vertices.push([x, y]); return out.vertices.length - 1; };
  const addSeg = (a, t0, b, t1) => {
    const t0z = Math.abs(t0[0]) < 1e-6 && Math.abs(t0[1]) < 1e-6;
    const t1z = Math.abs(t1[0]) < 1e-6 && Math.abs(t1[1]) < 1e-6;
    out.segments.push({ start: a, t0: t0z ? [0, 0] : t0, end: b, t1: t1z ? [0, 0] : t1 });
    return out.segments.length - 1;
  };
  let run = null;
  let cur = null, curPt = null;
  const loops = [];
  const finishRun = (isClosed) => {
    if (run && run.length >= 2) {
      if (isClosed) {
        const last = run[run.length - 1];
        const first = run[0];
        const atStart = Math.hypot(last.x - first.x, last.y - first.y) < 1e-6;
        let closing = -1;
        if (!atStart) {
          const idx = addVertex(first.x, first.y);
          closing = addSeg(last.idx, [0, 0], idx, [0, 0]);
        } else if (last.idx !== first.idx) {
          // The path came back to its start within tolerance: snap the last
          // vertex onto the first so the loop closes on identical rounded
          // coordinates. Two points <1e-6 apart can still round differently
          // when they sit on a 0.005 boundary (octicon-link: 7.775 -> 7.78 vs
          // 7.77), which the engine's closure check rejects.
          out.vertices[last.idx] = [first.x, first.y];
        }
        // run[0] has no incoming segment; every later point carries the
        // segment that arrived at it. When the path returned to its start that
        // last segment is the closing one; otherwise `closing` closes the loop.
        const loop = run.slice(1).map((p) => p.segIn);
        if (!atStart) loop.push(closing);
        if (loop.length >= 2) loops.push(loop);
      } else if (run.length >= 3) {
        out.openRuns = (out.openRuns || 0) + 1;
      }
    }
    run = null;
  };
  const newRun = (x, y) => {
    const p = tr(x, y);
    curPt = p;
    run = [{ idx: addVertex(p[0], p[1]), x: p[0], y: p[1], segIn: -1 }];
    cur = run[0];
  };

  for (const op of ops) {
    if (op.t === "M") {
      finishRun(false);
      newRun(op.x, op.y);
    } else if (op.t === "L") {
      if (!run) continue;
      const p = tr(op.x, op.y);
      if (Math.hypot(p[0] - curPt[0], p[1] - curPt[1]) < 1e-6) continue;
      const idx = addVertex(p[0], p[1]);
      const segIn = addSeg(cur.idx, [0, 0], idx, [0, 0]);
      cur = { idx, x: p[0], y: p[1], segIn };
      run.push(cur);
      curPt = p;
    } else if (op.t === "C") {
      if (!run) continue;
      const p = tr(op.x, op.y);
      if (Math.hypot(p[0] - curPt[0], p[1] - curPt[1]) < 1e-6) continue;
      const c1 = tr(op.x1, op.y1), c2 = tr(op.x2, op.y2);
      const idx = addVertex(p[0], p[1]);
      const segIn = addSeg(cur.idx, [c1[0] - cur.x, c1[1] - cur.y], idx, [c2[0] - p[0], c2[1] - p[1]]);
      cur = { idx, x: p[0], y: p[1], segIn };
      run.push(cur);
      curPt = p;
    } else if (op.t === "Z") {
      finishRun(true);
    }
  }
  finishRun(false);
  if (loops.length > 0) out.regions.push({ windingRule: out._winding, loops });
}

function svgPaintOf(el, win) {
  const cs = win.getComputedStyle(el);
  if (!cs) return null;
  if (cs.display === "none" || cs.visibility === "hidden" || cs.visibility === "collapse") return null;
  const fillRaw = (cs.fill || "").trim();
  const strokeRaw = (cs.stroke || "").trim();
  // url(...) paints are gradients/patterns: they cannot be baked as a solid
  // colour, so the caller must fall back to the raster path.
  const fillUrl = /^url\(/i.test(fillRaw);
  const strokeUrl = /^url\(/i.test(strokeRaw);
  const fill = fillRaw && fillRaw !== "none" ? parseColor(fillRaw) : null;
  const fo = Number(cs.fillOpacity);
  const stroke = strokeRaw && strokeRaw !== "none" ? parseColor(strokeRaw) : null;
  const so = Number(cs.strokeOpacity);
  const sw = px(cs.strokeWidth);
  const opacity = cs.opacity !== "" ? Number(cs.opacity) : 1;
  return {
    fillUrl,
    strokeUrl,
    fill: fill ? hexWithAlpha({ hex: fill.hex, alpha: fill.alpha * (Number.isFinite(fo) ? fo : 1) }) : null,
    stroke: stroke && sw > 0 ? hexWithAlpha({ hex: stroke.hex, alpha: stroke.alpha * (Number.isFinite(so) ? so : 1) }) : null,
    strokeWidth: sw,
    fillRule: cs.fillRule === "evenodd" ? 1 : 0,
    strokeCap: cs.strokeLinecap === "round" ? "round" : cs.strokeLinecap === "square" ? "square" : "none",
    strokeJoin: cs.strokeLinejoin === "round" ? "round" : cs.strokeLinejoin === "bevel" ? "bevel" : "miter",
    miterLimit: px(cs.strokeMiterlimit) || 4,
    dashPattern: (cs.strokeDasharray && cs.strokeDasharray !== "none"
      ? cs.strokeDasharray.split(/[ ,]+/).map(Number).filter((v) => Number.isFinite(v) && v >= 0)
      : []),
    opacity: Number.isFinite(opacity) ? opacity : 1,
    paintOrder: cs.paintOrder || "normal",
  };
}

function hexToRgb(hex) {
  const h = hex.replace("#", "");
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

/**
 * Mirror of `VectorNetwork::validate` (crates/core/src/scene/vector.rs):
 * indices in range and every region loop a closed chain of segments, joints
 * compared by rounded vertex position. The engine rejects an invalid network,
 * which would fail the whole capture, so a shape that fails here falls back to
 * the raster instead.
 */
function vectorLayerValid(layer) {
  const nv = layer.vertices.length;
  for (const s of layer.segments) {
    if (s.start < 0 || s.start >= nv || s.end < 0 || s.end >= nv) return false;
  }
  for (const rg of layer.regions) {
    if (!rg.loops || rg.loops.length === 0) return false;
    for (const lp of rg.loops) {
      if (!lp || lp.length === 0) return false;
      for (const i of lp) if (i < 0 || i >= layer.segments.length) return false;
      for (let k = 0; k < lp.length; k++) {
        const a = layer.segments[lp[k]];
        const b = layer.segments[lp[(k + 1) % lp.length]];
        const va = layer.vertices[a.end];
        const vb = layer.vertices[b.start];
        if (va[0] !== vb[0] || va[1] !== vb[1]) return false;
      }
    }
  }
  return true;
}

/**
 * Inline <svg> -> vector layers, or null when the icon is too complex and
 * must stay a raster. Shapes are walked in paint order; each painted shape is
 * one `kind: "vector"` layer. Coordinates are CSS px inside the element box.
 */
function svgVectorLayers(el, win, cssW, cssH) {
  const vb = svgViewBoxTransform(el, cssW, cssH);
  if (!vb) return null;
  const rootM = [vb[0], 0, 0, vb[1], vb[2], vb[3]];
  const layers = [];
  // The root must be visible and painted at full opacity (it is not a shape).
  const rootPaint = svgPaintOf(el, win);
  if (!rootPaint || rootPaint.opacity < 0.999) return null;
  // Clips, masks and filters change what is painted and have no cheap vector
  // equivalent, so such an icon stays a raster.
  const clipped = (node) => {
    const cs = win.getComputedStyle(node);
    if (!cs) return true;
    return (cs.clipPath && cs.clipPath !== "none") ||
      (cs.mask && cs.mask !== "none") ||
      (cs.maskImage && cs.maskImage !== "none") ||
      (cs.filter && cs.filter !== "none");
  };
  if (clipped(el)) return null;
  // Visit shapes in paint order. Fill and stroke of each shape come from its
  // computed style (the browser has already resolved inheritance and
  // currentColor). Unsupported constructs fall back to the raster path.
  const visit = (parent, matrix) => {
    for (const node of parent.children) {
      if (node.nodeType !== 1) continue;
      if (node.namespaceURI !== SVG_NS) return null;
      const name = node.localName;
      if (SVG_VECTOR_SKIP.has(name)) {
        if (name === "defs") continue;
        return null;
      }
      if (clipped(node)) return null;
      const own = svgPaintOf(node, win);
      if (own === null) continue;
      if (own.fillUrl || own.strokeUrl) return null;
      // Figma keeps opacity per node only, so a shape or group with opacity
      // stays a raster.
      if (own.opacity < 0.999) return null;
      const tf = node.getAttribute("transform");
      let m = matrix;
      if (tf) {
        const tm = svgTransformMatrix(tf);
        if (Math.abs(tm[1]) > 1e-6 || Math.abs(tm[2]) > 1e-6) return null; // rotated/skewed
        if (Math.abs(tm[0] - tm[3]) > 1e-6) return null; // non-uniform scale
        m = _vecMat.mul(matrix, tm);
      }
      if (node.children && node.children.length > 0) {
        if (name !== "g") return null;
        if (visit(node, m) === null) return null;
        continue;
      }
      if (!SVG_VECTOR_SHAPES.has(name)) return null;
      if (!own.fill && !own.stroke) continue;
      const ops = svgShapeOps(node);
      if (ops === null) return null;
      if (ops.length === 0) continue;
      const net = { vertices: [], segments: [], regions: [], _winding: own.fillRule };
      opsToNetwork(ops, m, net);
      // SVG fills an open subpath as if closed but strokes it open; the
      // network cannot express both, so a filled open shape stays a raster.
      if (own.fill && net.openRuns) return null;
      if (net.segments.length === 0) continue;
      const layer = {
        kind: "vector",
        fill: own.fill,
        ...(own.stroke ? {
          stroke: own.stroke,
          strokeWidth: own.strokeWidth,
          strokeCap: own.strokeCap,
          strokeJoin: own.strokeJoin,
          miterLimit: own.miterLimit,
          ...(own.dashPattern.length > 0 ? { dashPattern: own.dashPattern } : {}),
        } : {}),
        vertices: net.vertices.map((p) => [round2(p[0]), round2(p[1])]),
        segments: net.segments.map((s) => ({
          start: s.start,
          end: s.end,
          ...((s.t0[0] || s.t0[1]) ? { tStart: [round2(s.t0[0]), round2(s.t0[1])] } : {}),
          ...((s.t1[0] || s.t1[1]) ? { tEnd: [round2(s.t1[0]), round2(s.t1[1])] } : {}),
        })),
        regions: net.regions.map((r) => ({ windingRule: r.windingRule, loops: r.loops })),
      };
      if (!vectorLayerValid(layer)) return null;
      layers.push(layer);
      if (layers.length > 24) return null;
    }
    return true;
  };
  if (visit(el, rootM) !== true || layers.length === 0) return null;
  return layers;
}

// ---------------------------------------------------------------------------
// Pseudo-elements
// ---------------------------------------------------------------------------

/**
 * Computed `content` -> { text, url } for ::before/::after. Quoted strings are
 * concatenated (CSS `content: "a" "b"`), common CSS escapes are decoded, and
 * a single `url(...)` becomes an image layer. Other tokens (counters, attr())
 * contribute nothing.
 */
function parsePseudoContent(content, el) {
  if (!content || content === "none" || content === "normal") return { text: "", url: null };
  let t = content.trim();
  // `content: attr(data-label)` (tooltips, badges): read the attribute from the
  // host element and treat it as a quoted string.
  if (el && t.includes("attr(")) {
    t = t.replace(/attr\(\s*([-\w]+)\s*(?:,[^)]*)?\)/g, (_, name) => {
      const v = el.getAttribute ? el.getAttribute(name) : null;
      return v == null ? '""' : JSON.stringify(String(v));
    });
  }
  const urlMatch = /^url\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^)\s]*))\s*\)$/i.exec(t);
  if (urlMatch) {
    const raw = urlMatch[1] ?? urlMatch[2] ?? urlMatch[3] ?? "";
    return { text: "", url: raw.replace(/\\(.)/g, "$1") };
  }
  let text = "";
  const re = /"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'/g;
  let m;
  while ((m = re.exec(t)) !== null) {
    const raw = m[1] ?? m[2] ?? "";
    text += raw.replace(/\\([0-9a-fA-F]{1,6})\s?|\\(.)/g, (_, hex, ch) => {
      if (hex) {
        try {
          return String.fromCodePoint(parseInt(hex, 16));
        } catch {
          return "";
        }
      }
      if (ch === "A" || ch === "a") return "\n";
      return ch ?? "";
    });
  }
  return { text, url: null };
}

// ---------------------------------------------------------------------------
// Page fonts
//
// A page's text is drawn with whatever `@font-face` rules its stylesheets
// declare. The engine can read WOFF2/WOFF/TTF/OTF (static or variable), so the
// extension sends the files the text actually asks for: match the computed
// font-family stack, weight and style against the document's `@font-face`
// rules, fetch the winning files (same-origin or CORS-enabled, as gstatic is),
// and hand them to the scene once in a top-level `fonts` bank. Each text node
// carries `fontRefs` in family preference order; the engine picks the first
// file whose cmap covers the characters and falls back to bundled Inter.
// ---------------------------------------------------------------------------

const MAX_FONT_BYTES = 2_500_000;
const MAX_TOTAL_FONT_BYTES = 8_000_000;
const MAX_FONT_COUNT = 40;
const MAX_FONT_CANDIDATES = 4;

// Cross-origin stylesheets cannot be read through CSSOM; their text is fetched
// once and parsed here. Cached for the lifetime of the content script.
const cssTextCache = new Map();
// URL -> { key, data, size } | null (null = tried and unusable).
const fontUrlCache = new Map();

function stripCssQuotes(s) {
  const t = String(s || "").trim();
  if (t.length >= 2 && (t[0] === '"' || t[0] === "'") && t[t.length - 1] === t[0]) {
    return t.slice(1, -1).trim();
  }
  return t;
}

/** `font-weight` descriptor -> [min, max], or null when unusable. */
function parseFontWeightRange(raw) {
  const t = String(raw || "").trim().toLowerCase();
  if (!t) return [400, 400];
  if (t === "normal") return [400, 400];
  if (t === "bold") return [700, 700];
  const parts = t.split(/\s+/).map(Number);
  if (parts.length === 0 || parts.some((n) => !Number.isFinite(n))) return null;
  if (parts.length === 1) return [parts[0], parts[0]];
  if (parts.length === 2) {
    return [Math.min(parts[0], parts[1]), Math.max(parts[0], parts[1])];
  }
  return null;
}

/** `unicode-range` descriptor -> [[lo, hi], ...], or null when absent. */
function parseUnicodeRanges(raw) {
  const t = String(raw || "").trim();
  if (!t) return null;
  const ranges = [];
  for (const part of t.split(",")) {
    const m = /^u\+([0-9a-f?]{1,6})(?:-([0-9a-f]{1,6}))?$/i.exec(part.trim());
    if (!m) continue;
    if (m[1].includes("?")) {
      ranges.push([
        parseInt(m[1].replace(/\?/g, "0"), 16),
        parseInt(m[1].replace(/\?/g, "f"), 16),
      ]);
    } else {
      const lo = parseInt(m[1], 16);
      const hi = m[2] ? parseInt(m[2], 16) : lo;
      ranges.push([Math.min(lo, hi), Math.max(lo, hi)]);
    }
  }
  return ranges.length > 0 ? ranges : null;
}

/**
 * URLs of one `src` descriptor, best format first (woff2, woff, then raw
 * sfnt). `local()` and legacy EOT/SVG sources are skipped: the engine cannot
 * read them, and a browser that would use them here falls back to Inter.
 */
function parseFontSrcUrls(src, baseUrl) {
  const out = [];
  for (const item of splitTopLevel(String(src || ""), ",")) {
    const s = item.trim();
    if (!s) continue;
    const m = /^url\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^)]*))\s*\)/i.exec(s);
    if (!m) continue;
    let raw = (m[1] ?? m[2] ?? m[3] ?? "").trim().replace(/\\(.)/g, "$1");
    if (!raw) continue;
    const rest = s.slice(m[0].length).toLowerCase();
    if (/format\(\s*["']?(embedded-opentype|svg)["']?\s*\)/.test(rest)) continue;
    let url;
    try {
      url = new URL(raw, baseUrl).href;
    } catch {
      continue;
    }
    if (!/^(https?:|data:)/i.test(url)) continue;
    let rank = 2;
    if (/woff2/.test(rest) || /\.woff2(\?|#|$)/i.test(url) || /^data:font\/woff2/i.test(url)) {
      rank = 0;
    } else if (/woff/.test(rest) || /\.woff(\?|#|$)/i.test(url) || /^data:(font|application)\/woff\b/i.test(url)) {
      rank = 1;
    }
    out.push({ url, rank, order: out.length });
  }
  out.sort((a, b) => a.rank - b.rank || a.order - b.order);
  return out.map((x) => x.url);
}

function makeFontFace(decl, baseUrl, order) {
  const family = stripCssQuotes(decl.family);
  if (!family) return null;
  const weight = parseFontWeightRange(decl.weight);
  if (!weight) return null;
  let style = String(decl.style || "normal").trim().toLowerCase().split(/\s+/)[0];
  if (style !== "italic" && style !== "oblique") style = "normal";
  const urls = parseFontSrcUrls(decl.src, baseUrl);
  if (urls.length === 0) return null;
  return {
    family,
    weightMin: weight[0],
    weightMax: weight[1],
    style,
    ranges: parseUnicodeRanges(decl.unicodeRange),
    urls,
    order,
  };
}

/** Split declarations on `;` outside strings and parentheses. */
function splitCssDecls(body) {
  const out = [];
  let cur = "";
  let quote = "";
  let depth = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (quote) {
      cur += ch;
      if (ch === "\\" && i + 1 < body.length) {
        cur += body[++i];
      } else if (ch === quote) {
        quote = "";
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    if (ch === ";" && depth === 0) {
      out.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

/** `@font-face` blocks in CSS text (a cross-origin sheet fetched with CORS). */
function cssTextFontFaces(css, baseUrl, startOrder = 0) {
  const text = String(css || "").replace(/\/\*[\s\S]*?\*\//g, "");
  const out = [];
  const re = /@font-face\b/gi;
  let m;
  while ((m = re.exec(text))) {
    let i = m.index + m[0].length;
    while (i < text.length && /\s/.test(text[i])) i++;
    if (text[i] !== "{") continue;
    let depth = 0;
    let quote = "";
    let j = i;
    for (; j < text.length; j++) {
      const ch = text[j];
      if (quote) {
        if (ch === "\\") {
          j++;
        } else if (ch === quote) {
          quote = "";
        }
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        continue;
      }
      if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) break;
      }
    }
    if (depth !== 0) break;
    const decl = {};
    for (const part of splitCssDecls(text.slice(i + 1, j))) {
      const k = part.indexOf(":");
      if (k < 0) continue;
      const name = part.slice(0, k).trim().toLowerCase();
      const value = part.slice(k + 1).trim();
      if (name === "font-family") decl.family = value;
      else if (name === "font-weight") decl.weight = value;
      else if (name === "font-style") decl.style = value;
      else if (name === "src") decl.src = value;
      else if (name === "unicode-range") decl.unicodeRange = value;
    }
    const face = makeFontFace(decl, baseUrl, startOrder + out.length);
    if (face) out.push(face);
    re.lastIndex = j;
  }
  return out;
}

async function facesFromRules(rules, baseUrl, out, ctx, depth) {
  if (!rules || depth > 8) return;
  for (const rule of rules) {
    const ctor = rule && rule.constructor ? rule.constructor.name : "";
    if (rule.type === 5 || ctor === "CSSFontFaceRule") {
      const s = rule.style;
      const face = makeFontFace(
        {
          family: s.getPropertyValue("font-family"),
          weight: s.getPropertyValue("font-weight"),
          style: s.getPropertyValue("font-style"),
          src: s.getPropertyValue("src"),
          unicodeRange: s.getPropertyValue("unicode-range"),
        },
        baseUrl,
        out.length
      );
      if (face) out.push(face);
    } else if (rule.styleSheet) {
      // @import of a readable or cross-origin sheet.
      await facesFromSheet(rule.styleSheet, out, ctx, depth + 1);
    } else if (rule.cssRules) {
      // @media / @supports / @layer / @container groups.
      if (rule.type === 4 && rule.conditionText && ctx.win) {
        try {
          if (!ctx.win.matchMedia(rule.conditionText).matches) continue;
        } catch {}
      }
      await facesFromRules(rule.cssRules, baseUrl, out, ctx, depth + 1);
    }
  }
}

async function facesFromSheet(sheet, out, ctx, depth) {
  if (!sheet || sheet.disabled || depth > 8) return;
  try {
    const media = sheet.media && sheet.media.media ? String(sheet.media.media).trim() : "";
    if (media && media !== "all" && ctx.win && !ctx.win.matchMedia(media).matches) return;
  } catch {}
  const base = sheet.href || ctx.doc.baseURI;
  let rules = null;
  try {
    rules = sheet.cssRules;
  } catch {
    // Cross-origin stylesheet: CSSOM is closed, fetch the text instead.
  }
  if (rules) {
    await facesFromRules(rules, base, out, ctx, 0);
    return;
  }
  if (!sheet.href) return;
  try {
    let css = cssTextCache.get(sheet.href);
    if (css === undefined) {
      const res = await fetch(sheet.href, { credentials: "omit" });
      css = res.ok ? await res.text() : null;
      cssTextCache.set(sheet.href, css);
    }
    if (css) out.push(...cssTextFontFaces(css, sheet.href, out.length));
  } catch {}
}

/** All usable `@font-face` rules of the document, in declaration order. */
async function collectFontFaces(doc) {
  const ctx = { doc, win: doc.defaultView };
  const out = [];
  for (const sheet of Array.from(doc.styleSheets || [])) {
    await facesFromSheet(sheet, out, ctx, 0);
  }
  const seen = new Set();
  return out.filter((f) => {
    const key = [
      f.family.toLowerCase(),
      f.weightMin,
      f.weightMax,
      f.style,
      JSON.stringify(f.ranges),
      f.urls.join("|"),
    ].join(";");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function cssFamilyList(cssFamily) {
  return splitTopLevel(String(cssFamily || ""), ",")
    .map((f) => stripCssQuotes(f))
    .filter(Boolean);
}

function isItalicStyle(style) {
  const s = String(style || "").toLowerCase();
  return s.startsWith("italic") || s.startsWith("oblique");
}

function computedWeight(style) {
  const w = parseFloat(style.fontWeight);
  return Number.isFinite(w) ? w : 400;
}

/**
 * Candidate faces for one text run, in CSS family order. Within a family,
 * rules that cover every non-space character come first, then the nearest
 * weight range, then declaration order. Italic text only matches italic
 * faces: browsers synthesise a slant when none exists, our engine does not,
 * so those runs fall back to Inter rather than rendering upright glyphs.
 */
function matchFaces(faces, cssFamily, weight, italic, characters) {
  const cps = Array.from(
    new Set(
      Array.from(String(characters || ""))
        .filter((c) => !/\s/.test(c))
        .map((c) => c.codePointAt(0))
    )
  );
  const out = [];
  const seen = new Set();
  for (const fam of cssFamilyList(cssFamily)) {
    if (out.length >= MAX_FONT_CANDIDATES) break;
    const key = fam.toLowerCase();
    const same = [];
    for (const f of faces) {
      if (f.family.toLowerCase() !== key) continue;
      if ((f.style !== "normal") !== italic) continue;
      let have = 0;
      if (!f.ranges) {
        have = cps.length;
      } else {
        for (const cp of cps) {
          if (f.ranges.some(([a, b]) => cp >= a && cp <= b)) have++;
        }
      }
      const dist = weight < f.weightMin ? f.weightMin - weight : weight > f.weightMax ? weight - f.weightMax : 0;
      same.push({ f, have, full: have === cps.length, dist });
    }
    if (same.length === 0) continue;
    same.sort(
      (a, b) =>
        Number(b.full) - Number(a.full) ||
        a.dist - b.dist ||
        b.have - a.have ||
        a.f.order - b.f.order
    );
    let added = 0;
    for (const s of same) {
      if (added >= 2 || out.length >= MAX_FONT_CANDIDATES) break;
      if (seen.has(s.f.order)) continue;
      seen.add(s.f.order);
      out.push(s.f);
      added++;
    }
  }
  return out;
}

/** WOFF2/WOFF/sfnt/TTC magic; anything else is an error page, not a font. */
function looksLikeFont(bytes) {
  if (bytes.length < 4) return false;
  const tag = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (tag === "wOF2" || tag === "wOFF" || tag === "OTTO" || tag === "ttcf" || tag === "true") {
    return true;
  }
  return bytes[0] === 0 && bytes[1] === 1 && bytes[2] === 0 && bytes[3] === 0;
}

async function fetchFontUrl(url, family) {
  let entry = fontUrlCache.get(url);
  if (entry === undefined) {
    entry = null;
    try {
      const res = await fetch(url, { credentials: "omit" });
      if (res.ok) {
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (bytes.length > 0 && bytes.length <= MAX_FONT_BYTES && looksLikeFont(bytes)) {
          entry = { key: sha1Hex(bytes), data: bytesToBase64(bytes), size: bytes.length };
        }
      }
    } catch {
      // Network error or CORS refusal: the run falls back to the next face.
    }
    if (fontUrlCache.size > 80) fontUrlCache.clear();
    fontUrlCache.set(url, entry);
  }
  return entry ? { ...entry, family } : null;
}

/**
 * Load the page fonts needed by the text under `root`.
 *
 * Returns a bank:
 *   { faces, loaded: Map<face.order, { key, family }>, data: { key: { family, data } } }
 * `data` keeps only files that were loaded; sceneFromElement copies the ones
 * its text nodes actually reference into the scene's top-level `fonts`.
 */
async function loadPageFonts(root) {
  const doc = root.ownerDocument;
  const win = doc.defaultView;
  const faces = await collectFontFaces(doc);
  const bank = { faces, loaded: new Map(), data: {}, keys: new Set() };
  if (faces.length === 0) return bank;

  let total = 0;
  const loadFace = async (face) => {
    if (bank.loaded.has(face.order)) return bank.loaded.get(face.order);
    let result = null;
    for (const url of face.urls) {
      if (bank.keys.size >= MAX_FONT_COUNT) break;
      const got = await fetchFontUrl(url, face.family);
      if (!got) continue;
      if (!bank.data[got.key] && total + got.size > MAX_TOTAL_FONT_BYTES) continue;
      result = { key: got.key, family: face.family };
      if (!bank.data[got.key]) {
        total += got.size;
        bank.data[got.key] = { family: face.family, data: got.data };
        bank.keys.add(got.key);
      }
      break;
    }
    bank.loaded.set(face.order, result);
    return result;
  };

  const wanted = new Set();
  const visit = (el) => {
    if (!el || el.nodeType !== 1) return;
    if (SKIP_TAGS.has(el.tagName)) return;
    const style = win.getComputedStyle(el);
    if (!isVisible(el, style)) return;
    const text = ownText(el, win);
    if (text) {
      for (const f of matchFaces(faces, style.fontFamily, computedWeight(style), isItalicStyle(style.fontStyle), text)) {
        wanted.add(f);
      }
    }
    // Pseudo-elements draw their own text; its font files must travel too.
    for (const pseudo of ["::before", "::after"]) {
      const ps = win.getComputedStyle(el, pseudo);
      if (!ps || !ps.content || ps.content === "none" || ps.content === "normal") continue;
      if (ps.display === "none" || ps.visibility === "hidden" || ps.visibility === "collapse") continue;
      if (ps.opacity !== "" && Number(ps.opacity) === 0) continue;
      const ptext = parsePseudoContent(ps.content).text;
      if (!ptext.trim()) continue;
      for (const f of matchFaces(faces, ps.fontFamily, computedWeight(ps), isItalicStyle(ps.fontStyle), ptext)) {
        wanted.add(f);
      }
    }
    for (const c of el.children) visit(c);
  };
  visit(root);

  // Insertion order = first text that needs each face, so the primary font of
  // the page is loaded before fallbacks when caps are tight.
  for (const face of wanted) await loadFace(face);
  return bank;
}

/** `fontRefs` for one text run; also records the keys used by the scene. */
function fontRefsFor(bank, style, text, usedKeys) {
  if (!bank || !bank.faces || bank.faces.length === 0) return [];
  const faces = matchFaces(bank.faces, style.fontFamily, computedWeight(style), isItalicStyle(style.fontStyle), text);
  const refs = [];
  for (const f of faces) {
    const e = bank.loaded.get(f.order);
    if (e && bank.data[e.key] && !refs.includes(e.key)) {
      refs.push(e.key);
      usedKeys.add(e.key);
    }
  }
  return refs;
}

function toHex(r, g, b) {
  const clamp = (n) => Math.max(0, Math.min(255, Math.round(n)));
  return (
    "#" +
    [clamp(r), clamp(g), clamp(b)]
      .map((n) => n.toString(16).padStart(2, "0"))
      .join("")
  );
}

/** Elemen yang tidak menghasilkan apa pun di Figma. */
const SKIP_TAGS = new Set([
  "SCRIPT",
  "STYLE",
  "NOSCRIPT",
  "LINK",
  "META",
  "HEAD",
  "TITLE",
  "TEMPLATE",
  "BR",
  "HR",
]);

/** Elemen yang isinya teks, bukan kotak. */
const TEXT_TAGS = new Set([
  "P",
  "SPAN",
  "A",
  "B",
  "I",
  "EM",
  "STRONG",
  "SMALL",
  "CODE",
  "PRE",
  "LABEL",
  "BUTTON",
  "LI",
  "TD",
  "TH",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "FIGCAPTION",
  "BLOCKQUOTE",
  "SUMMARY",
  "LEGEND",
]);

/**
 * True when an element does not render at all (display:none, visibility:hidden,
 * opacity:0, or an empty 0x0 leaf box). Its subtree must not contribute text:
 * `display:none` on a wrapper used to be treated like "inline" and folded the
 * hidden words of GitHub's session flash / `<script type="application/json">`
 * payloads into the parent's text run.
 */
function isRendered(el, win) {
  const style = win.getComputedStyle(el);
  if (!style) return false;
  if (style.display === "none") return false;
  if (style.visibility === "hidden" || style.visibility === "collapse") return false;
  if (style.opacity !== "" && Number(style.opacity) === 0) return false;
  if (style.contentVisibility === "hidden") return false;
  return true;
}

/**
 * Visually hidden "sr-only" / clip-rect / clip-path:inset(50%) pattern: a tiny
 * 1x1 box with overflow hidden (or a 50% clip) holding helper text such as
 * GitHub's "Skip to content", "Navigation Menu" or "Folders and files" labels.
 * Those words are for screen readers, not for the page being copied.
 */
function isSrOnly(el, style) {
  const rect = el.getBoundingClientRect();
  const tiny = rect.width <= 2 && rect.height <= 2;
  if (!tiny) return false;
  const overflow = style.overflow || style.overflowX || style.overflowY;
  const clip = (style.clip || "").replace(/\s+/g, "");
  const clipRect = clip.startsWith("rect(");
  const clipPath = style.clipPath && style.clipPath !== "none";
  const clipped = overflow === "hidden" || overflow === "clip";
  // Any clip-path on a 1x1 box (inset(50%), circle(0), ...) hides the paint.
  if (clipPath) return true;
  if (clipRect) return true;
  return clipped;
}

function isVisible(el, style) {
  if (style.display === "none") return false;
  if (style.visibility === "hidden" || style.visibility === "collapse") return false;
  if (style.opacity !== "" && Number(style.opacity) === 0) return false;
  if (style.contentVisibility === "hidden") return false;
  // A 0-size box with no children carries nothing.
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 && rect.height <= 0 && el.children.length === 0) return false;
  if (isSrOnly(el, style)) return false;
  return true;
}

/**
 * True when a child element only renders inline text inside its parent's flow
 * (a <b>, <em>, <a> without background, etc.), so its text belongs to the same
 * text run. Elements with their own background/radius (badges, highlighted
 * labels) and block children are NOT inline-text-like: they get their own node.
 *
 * Anything that is not rendered (display:none, visibility:hidden, sr-only,
 * <script>/<style>...) is also "folded" here, but with no text: returning true
 * makes collectText descend into it, so the skip has to happen there. Only
 * <br> and empty inline wrappers contribute words.
 */
function isInlineTextLike(el, win) {
  if (el.tagName === "BR") return true;
  if (SKIP_TAGS.has(el.tagName)) return true;
  // A replaced element (an <img> is display:inline by default) is its own box,
  // never text to fold into the parent run.
  if (el.tagName === "IMG") return false;
  // Form controls are replaced boxes too: an <input> has no DOM text but the
  // browser paints its value / placeholder / type=image bitmap inside its box.
  if (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT") return false;
  // Inline <svg> is a leaf image node, not a wrapper around HTML text.
  if (el.namespaceURI === SVG_NS) return false;
  const style = win.getComputedStyle(el);
  if (!isRendered(el, win)) return true;
  if (isSrOnly(el, style)) return true;
  if (!style.display.startsWith("inline")) return false;
  if (parseColor(style.backgroundColor) || px(style.borderTopLeftRadius) > 0) return false;
  if (style.backgroundImage && style.backgroundImage !== "none") return false;
  // An inline wrapper can only be folded when everything inside it can be
  // gathered as text. A box child (img, svg, badge, block, or an inline-flex
  // whose children are blockified) would be dropped if the wrapper were
  // folded, so the wrapper has to become a frame of its own instead.
  for (const child of el.children) {
    if (SKIP_TAGS.has(child.tagName)) continue;
    if (!isRendered(child, win) || isSrOnly(child, win.getComputedStyle(child))) continue;
    if (!isInlineTextLike(child, win)) return false;
  }
  return true;
}

/**
 * Text drawn by inline ::before/::after pseudo-elements of `el`. Those are
 * glyphs in the same line as the element's text (quotes, bullets, arrows,
 * badge words), so they are folded into the text run in reading order instead
 * of becoming separate positioned nodes. Positioned/block pseudo text is
 * handled by pseudoNode().
 */
function inlinePseudoText(el, win) {
  let before = "";
  let after = "";
  for (const pseudo of ["::before", "::after"]) {
    const ps = win.getComputedStyle(el, pseudo);
    if (!ps || !ps.content || ps.content === "none" || ps.content === "normal") continue;
    if (!(ps.display || "").startsWith("inline")) continue;
    if (ps.visibility === "hidden" || ps.visibility === "collapse") continue;
    if (ps.opacity !== "" && Number(ps.opacity) === 0) continue;
    const parsed = parsePseudoContent(ps.content, el);
    if (!parsed.text || parsed.url) continue;
    if (pseudo === "::before") before += parsed.text;
    else after += parsed.text;
  }
  return { before, after };
}

function collectText(node, win) {
  let out = "";
  for (const child of node.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) {
      out += child.textContent;
    } else if (child.nodeType === Node.ELEMENT_NODE) {
      if (child.tagName === "BR") {
        // A line-break marker, turned back into "\n" after whitespace collapsing
        // (a real newline inside a text node is just a space under normal
        // white-space, while a <br> always breaks the line).
        out += "\u0000";
      } else if (SKIP_TAGS.has(child.tagName) || !isRendered(child, win) || isSrOnly(child, win.getComputedStyle(child))) {
        // Script payloads, display:none flashes, visually-hidden labels: their
        // text is never painted, so it must not be folded into a parent run.
        continue;
      } else if (isInlineTextLike(child, win)) {
        const folded = inlinePseudoText(child, win);
        out += folded.before + collectText(child, win) + folded.after;
      }
    }
  }
  return out;
}

/**
 * Text that belongs in this element's own TEXT node, including the words of
 * inline children like <b> or <a>.
 *
 * Before this, ownText only read direct TEXT_NODE children. For
 * `<p>Click <a>here</a> to go</p>` it produced "Click to go", and because a <p>
 * without background returns early as one text node, the word "here" vanished
 * from the paste entirely. Inline formatting differences are flattened to one
 * weight; keeping every word once beats losing half the sentence.
 */
function ownText(el, win) {
  const folded = inlinePseudoText(el, win);
  const raw = folded.before + collectText(el, win) + folded.after;
  if (!raw) return "";
  const ws = (win.getComputedStyle(el).whiteSpace || "").toLowerCase();
  let out;
  if (ws === "pre" || ws === "pre-wrap" || ws === "break-spaces") {
    // Source whitespace and newlines are content. <br> is a newline too.
    out = raw
      .replace(/\u0000/g, "\n")
      .replace(/[ \t]+(?=\n)/g, "")
      .replace(/\n+$/, "");
  } else if (ws === "pre-line") {
    out = raw
      .replace(/[ \t\f\r\n]+/g, " ")
      .replace(/ *\u0000 */g, "\u0000")
      .replace(/\u0000+/g, (m) => "\n".repeat(Math.min(m.length, 2)))
      .replace(/\u0000/g, "\n")
      .replace(/^[ \n]+|[ \n]+$/g, "");
  } else {
    // Normal / nowrap: collapse runs of white space to one space, but keep
    // each <br> as a line break (two consecutive breaks make a blank line).
    out = raw
      .replace(/[ \t\f\r\n]+/g, " ")
      .replace(/ *\u0000 */g, "\u0000")
      .replace(/\u0000+/g, (m) => "\n".repeat(Math.min(m.length, 2)))
      .replace(/\u0000/g, "\n")
      .replace(/^[ \n]+|[ \n]+$/g, "");
  }
  return out.trim() ? out : "";
}

/**
 * Find where the text inside `el` actually starts, in page coordinates.
 *
 * Using the element box puts text at the padding edge, which slowly drifts away
 * from what the browser shows. A Range measures the first line box instead.
 */
function textOrigin(el, win) {
  // Measure only the text nodes that ownText() actually folds into the run.
  // A Range over the whole element also returns the boxes of inline-block
  // children (counters, dots) and of visually-hidden spans, which can sit
  // higher or further right than the words themselves.
  const doc = el.ownerDocument;
  const rects = [];
  const addTextRects = (node) => {
    const range = doc.createRange();
    range.selectNodeContents(node);
    for (const r of range.getClientRects()) {
      if (r.width > 0 && r.height > 0) rects.push(r);
    }
  };
  const walk = (node) => {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        if (child.textContent.trim()) addTextRects(child);
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        if (child.tagName === "BR" || SKIP_TAGS.has(child.tagName)) continue;
        if (!isRendered(child, win) || isSrOnly(child, win.getComputedStyle(child))) continue;
        if (isInlineTextLike(child, win)) walk(child);
      }
    }
  };
  walk(el);
  if (rects.length > 0) {
    // Topmost rect is the first line (leftmost on ties); min-left alone could
    // pick a lower, more indented line.
    let first = rects[0];
    for (const r of rects) {
      if (
        r.top < first.top - 1 ||
        (Math.abs(r.top - first.top) <= 1 && r.left < first.left)
      ) {
        first = r;
      }
    }
    return {
      x: first.left + win.scrollX,
      y: first.top + win.scrollY,
      width: first.width,
      height: first.height,
    };
  }
  const box = el.getBoundingClientRect();
  return {
    x: box.left + px(win.getComputedStyle(el).paddingLeft) + win.scrollX,
    y: box.top + win.scrollY,
    width: box.width,
    height: box.height,
  };
}

/**
 * Build a scene from the root element.
 *
 * @param {Element} root
 * @param {{ name?: string }} [options]
 * @returns {{ scene: object, stats: object }}
 */
function sceneFromElement(root, options = {}) {
  const doc = root.ownerDocument;
  const win = doc.defaultView;
  const rootRect = root.getBoundingClientRect();
  // Whole-page captures (the popup/shortcut path) are framed at the browser
  // viewport, with the page's overflow left as children a Figma prototype can
  // scroll inside that frame. Captures of a single element keep the element's
  // own box as the root frame.
  const viewportMode =
    (root === doc.body || root === doc.documentElement) && options.viewport !== false;
  // In viewport mode the frame is the viewport, so its origin is the top-left
  // of the page (document 0,0) rather than the body's margin box.
  const originX = viewportMode ? 0 : rootRect.left + win.scrollX;
  const originY = viewportMode ? 0 : rootRect.top + win.scrollY;

  let viewport = null;
  if (viewportMode) {
    const de = doc.documentElement;
    const body = doc.body;
    const width = de.clientWidth || win.innerWidth;
    const height = de.clientHeight || win.innerHeight;
    const contentW = Math.max(de.scrollWidth || 0, body ? body.scrollWidth || 0 : 0);
    const contentH = Math.max(de.scrollHeight || 0, body ? body.scrollHeight || 0 : 0);
    const overflowX = contentW > width;
    const overflowY = contentH > height;
    viewport = {
      width,
      height,
      scroll: overflowX && overflowY ? "both" : overflowY ? "vertical" : overflowX ? "horizontal" : null,
    };
  }

  const stats = {
    elements: 0,
    text: 0,
    rects: 0,
    skipped: 0,
    images: 0,
    imagesSkipped: 0,
    vectors: 0,
    fonts: 0,
    truncated: false,
  };
  // Images loaded ahead of time (see loadImages): byUrl maps a URL to its
  // hash + intrinsic size, data maps a hash to the base64 file bytes. Without
  // a bank, image layers are dropped (and counted in stats.imagesSkipped).
  const bank = options.images || null;
  const usedHashes = new Set();
  // Page fonts loaded ahead of time (see loadPageFonts). Without a bank, text
  // is laid out with bundled Inter.
  const fontBank = options.fonts || null;
  const usedFonts = new Set();

  /** `fontRefs` + `italic` fields for a text run drawn with `style`. */
  function fontFields(style, text) {
    const refs = fontRefsFor(fontBank, style, text, usedFonts);
    return {
      ...(refs.length > 0 ? { fontRefs: refs } : {}),
      ...(isItalicStyle(style.fontStyle) ? { italic: true } : {}),
    };
  }

  /**
   * Raw background layers -> what the element paints.
   *   fills: gradient/image layers that become the node's own fillPaints
   *   rects: positioned child rects for sprites and pinned repeat strips
   * `rects` are bottom-most first, ready to prepend to the children list.
   */
  function resolveBackground(rawLayers, boxW, boxH) {
    const fills = [];
    const rects = [];
    for (const layer of rawLayers) {
      if (layer.kind !== "url") {
        fills.push(layer);
        continue;
      }
      const img = bank && bank.byUrl ? bank.byUrl.get(layer.url) : null;
      if (!img) {
        stats.imagesSkipped++;
        continue;
      }
      const plan = planUrlLayer(layer, img.width, img.height, boxW, boxH);
      if (!plan) continue;
      if (plan.type === "fill") {
        usedHashes.add(img.hash);
        stats.images++;
        fills.push({ kind: "image", hash: img.hash, width: img.width, height: img.height, mode: plan.mode });
        continue;
      }
      const crop = plan.crop && bank.crops ? bank.crops.get(cropKey(layer.url, plan.crop)) : null;
      if (plan.crop && !crop) {
        // The cut-out bitmap was not prepared (direct sceneFromElement call):
        // fall back to the old box-filling approximation.
        usedHashes.add(img.hash);
        stats.images++;
        fills.push({
          kind: "image",
          hash: img.hash,
          width: img.width,
          height: img.height,
          mode: imageModeFor(layer.size, layer.repeat, boxW, boxH),
        });
        continue;
      }
      const src = crop || img;
      usedHashes.add(src.hash);
      stats.images++;
      rects.unshift({
        x: round2(plan.x),
        y: round2(plan.y),
        width: round2(plan.w),
        height: round2(plan.h),
        layers: [
          {
            kind: "image",
            hash: src.hash,
            width: src.width,
            height: src.height,
            mode: plan.type === "tile" ? plan.mode || "TILE" : "FILL",
          },
        ],
      });
    }
    return { fills, rects };
  }

  /** Child rects for `rects` from resolveBackground, in page coordinates. */
  function backgroundChildren(el, bgRects, pos, suffix) {
    return bgRects.map((r, i) => ({
      rect: {
        name: `${labelFor(el)}${suffix || "-bg"}${bgRects.length > 1 ? i + 1 : ""}`,
        x: round2(pos.x + r.x),
        y: round2(pos.y + r.y),
        width: r.width,
        height: r.height,
        layers: r.layers,
      },
    }));
  }

  // -------------------------------------------------------------------------
  // Pseudo-elements (::before / ::after)
  //
  // Generated boxes are not in the DOM, so they are measured from their
  // computed style: absolutely positioned ones against the padding box of the
  // nearest positioned ancestor, flow ones at the host's content box. Their
  // background, radius, border (stroke or bars), shadow, text and image layers
  // become ordinary child nodes of the host, painted before its children
  // (::before) or after its own text (::after).
  // -------------------------------------------------------------------------

  // The generated box is a child of the host, so a positioned host is its own
  // containing block; only when the host is static does the search move up.
  function positionedAncestor(el) {
    let p = el;
    while (p) {
      const cs = win.getComputedStyle(p);
      if (cs.position !== "static") return { el: p, style: cs };
      p = p.parentElement;
    }
    return null;
  }

  /**
   * Border-box size of a generated box. Chrome resolves width/height of an
   * absolutely positioned pseudo to the used *content-box* size, while an
   * explicit width on a flow pseudo is the specified content width; either
   * way content-box sizing has to add padding and border.
   */
  function pseudoBoxSize(ps) {
    let w = px(ps.width);
    let h = px(ps.height);
    if (ps.boxSizing !== "border-box") {
      if (w > 0) {
        w += px(ps.paddingLeft) + px(ps.paddingRight) + px(ps.borderLeftWidth) + px(ps.borderRightWidth);
      }
      if (h > 0) {
        h += px(ps.paddingTop) + px(ps.paddingBottom) + px(ps.borderTopWidth) + px(ps.borderBottomWidth);
      }
    }
    return { w, h };
  }

  /** Page coordinates { x, y, w, h } of a generated box. */
  function pseudoRect(el, hostStyle, ps, hostBox) {
    const { w, h } = pseudoBoxSize(ps);
    const pos = ps.position;
    const leftAuto = ps.left === "auto";
    const topAuto = ps.top === "auto";
    const rightAuto = ps.right === "auto";
    const bottomAuto = ps.bottom === "auto";
    const mL = px(ps.marginLeft);
    const mR = px(ps.marginRight);
    const mT = px(ps.marginTop);
    if (pos === "absolute" || pos === "fixed") {
      let cb;
      if (pos === "absolute") {
        const anc = positionedAncestor(el);
        if (anc) {
          const r = anc.el.getBoundingClientRect();
          const s = anc.style;
          cb = {
            left: r.left + px(s.borderLeftWidth) + win.scrollX,
            top: r.top + px(s.borderTopWidth) + win.scrollY,
            right: r.right - px(s.borderRightWidth) + win.scrollX,
            bottom: r.bottom - px(s.borderBottomWidth) + win.scrollY,
          };
        } else {
          const de = doc.documentElement;
          cb = {
            left: 0,
            top: 0,
            right: de.clientWidth,
            bottom: Math.max(de.scrollHeight, win.innerHeight),
          };
        }
      } else {
        cb = {
          left: win.scrollX,
          top: win.scrollY,
          right: win.scrollX + win.innerWidth,
          bottom: win.scrollY + win.innerHeight,
        };
      }
      const x = !leftAuto
        ? cb.left + px(ps.left) + mL
        : !rightAuto
          ? cb.right - px(ps.right) - mR - w
          : cb.left + mL;
      const y = !topAuto
        ? cb.top + px(ps.top) + mT
        : !bottomAuto
          ? cb.bottom - px(ps.bottom) - px(ps.marginBottom) - h
          : cb.top + mT;
      return { x, y, w, h };
    }
    // static / relative / sticky: flow position at the host's content box.
    let x =
      hostBox.left + win.scrollX + px(hostStyle.borderLeftWidth) + px(hostStyle.paddingLeft) + mL;
    let y =
      hostBox.top + win.scrollY + px(hostStyle.borderTopWidth) + px(hostStyle.paddingTop) + mT;
    if (pos === "relative" || pos === "sticky") {
      if (!leftAuto) x += px(ps.left);
      else if (!rightAuto) x -= px(ps.right);
      if (!topAuto) y += px(ps.top);
      else if (!bottomAuto) y -= px(ps.bottom);
    }
    return { x, y, w, h };
  }

  /** Baseline distance from the content-box top for a generated text box. */
  function pseudoBaseline(ps, size) {
    try {
      if (!measureCtx) measureCtx = document.createElement("canvas").getContext("2d");
      if (measureCtx) {
        measureCtx.font =
          ps.fontStyle + " " + ps.fontWeight + " " + ps.fontSize + " " + ps.fontFamily;
        const m = measureCtx.measureText("Mg");
        const asc = m.fontBoundingBoxAscent || 0;
        const desc = m.fontBoundingBoxDescent || 0;
        if (asc > 0) {
          let lh = size * 1.2;
          if (ps.lineHeight && ps.lineHeight !== "normal") {
            const lhv = px(ps.lineHeight);
            if (lhv > 0) lh = lhv;
          }
          return round2(asc + Math.max(0, (lh - (asc + desc)) / 2));
        }
      }
    } catch {}
    return round2(size * 0.9);
  }

  function pseudoTextNode(ps, characters, pos, width, height) {
    const size = px(ps.fontSize) || 16;
    let lineHeight = 1.2;
    if (ps.lineHeight && ps.lineHeight !== "normal") {
      const lh = px(ps.lineHeight);
      if (lh > 0) lineHeight = Math.round((lh / size) * 1000) / 1000;
    }
    const bL = px(ps.borderLeftWidth);
    const bT = px(ps.borderTopWidth);
    const padL = px(ps.paddingLeft);
    const padT = px(ps.paddingTop);
    const contentW = Math.max(
      0,
      width - bL - px(ps.borderRightWidth) - padL - px(ps.paddingRight)
    );
    const align = ["center", "right"].includes(ps.textAlign) ? ps.textAlign : "left";
    const out = {
      characters,
      x: round2(pos.x + bL + padL),
      y: round2(pos.y + bT + padT),
      baseline: pseudoBaseline(ps, size),
      size,
      weight: Math.round(px(ps.fontWeight)) || 400,
      lineHeight,
      fill: hexWithAlpha(parseColor(ps.color)) ?? "#000000",
      ...fontFields(ps, characters),
      ...textExtraFields(ps),
    };
    const ws = (ps.whiteSpace || "").toLowerCase();
    const nowrap = ws === "pre" || ws === "nowrap";
    if (align !== "left" && contentW > 0 && !nowrap) {
      out.align = align;
      out.width = round2(contentW);
    }
    return out;
  }

  /** Scene node for one pseudo-element, or null when it paints nothing. */
  function pseudoNode(el, hostStyle, hostBox, pseudo) {
    const ps = win.getComputedStyle(el, pseudo);
    if (!ps || !ps.content || ps.content === "none" || ps.content === "normal") return null;
    if (ps.display === "none" || ps.visibility === "hidden" || ps.visibility === "collapse") return null;
    if (ps.contentVisibility === "hidden") return null;
    const opacity = ps.opacity !== "" ? Number(ps.opacity) : 1;
    if (!(opacity > 0)) return null;
    const parsed = parsePseudoContent(ps.content, el);
    // Inline pseudos that only draw text are folded into the host's own text
    // run by ownText() so the words sit in reading order at the right glyphs.
    if ((ps.display || "").startsWith("inline") && parsed.text && !parsed.url) return null;

    const rect = pseudoRect(el, hostStyle, ps, hostBox);
    let width = Math.round(rect.w * 100) / 100;
    let height = Math.round(rect.h * 100) / 100;
    const text = parsed.text;
    if (!(width > 0 && height > 0)) {
      if (!text) return null;
      // Auto-sized generated text box: measure it with the font it uses.
      const size = px(ps.fontSize) || 16;
      const lh = ps.lineHeight && ps.lineHeight !== "normal" ? px(ps.lineHeight) || size * 1.2 : size * 1.2;
      let tw = 0;
      try {
        if (!measureCtx) measureCtx = document.createElement("canvas").getContext("2d");
        if (measureCtx) {
          measureCtx.font = ps.fontStyle + " " + ps.fontWeight + " " + ps.fontSize + " " + ps.fontFamily;
          tw = Math.max(...text.split("\n").map((line) => measureCtx.measureText(line).width));
        }
      } catch {}
      if (!(tw > 0)) tw = text.length * size * 0.6;
      width = round2(
        tw + px(ps.paddingLeft) + px(ps.paddingRight) + px(ps.borderLeftWidth) + px(ps.borderRightWidth)
      );
      height = round2(
        lh * text.split("\n").length + px(ps.paddingTop) + px(ps.paddingBottom) + px(ps.borderTopWidth) + px(ps.borderBottomWidth)
      );
    }
    if (!(width > 0) || !(height > 0)) return null;

    const bg = parseColor(ps.backgroundColor);
    const radius = Math.round(
      Math.min(px(ps.borderTopLeftRadius), width / 2, height / 2)
    );
    const rawLayers = parseBackgroundLayers(ps, width, height);
    if (parsed.url) {
      rawLayers.unshift({
        kind: "url",
        url: parsed.url,
        size: "cover",
        repeat: "no-repeat",
        posX: { pct: 50 },
        posY: { pct: 50 },
      });
    }
    const bgRes = resolveBackground(rawLayers, width, height);
    const layers = bgRes.fills;
    const border = borderPlan(ps, width, height);
    const shadows = parseShadows(ps.boxShadow);
    const hasBox =
      bg ||
      radius > 0 ||
      border ||
      shadows.length > 0 ||
      layers.length > 0 ||
      bgRes.rects.length > 0 ||
      (ps.backgroundImage && ps.backgroundImage !== "none");
    if (!hasBox && !text) return null;
    if (stats.elements + 1 >= MAX_NODES) {
      stats.truncated = true;
      return null;
    }

    const pos = at(rect.x, rect.y);
    const children = [];
    for (const bgChild of backgroundChildren(el, bgRes.rects, pos, `${pseudo}-bg`)) children.push(bgChild);
    const barSpecs = [];
    if (border && border.kind === "bars") barSpecs.push(...border.bars);
    barSpecs.push(...outlineBars(ps, width, height));
    for (const bar of barSpecs) {
      children.push({
        rect: {
          name: `${pseudo}-${bar.name}`,
          x: round2(pos.x + bar.x),
          y: round2(pos.y + bar.y),
          width: bar.width,
          height: bar.height,
          fill: bar.fill,
        },
      });
    }
    if (text) children.push({ text: pseudoTextNode(ps, text, pos, width, height) });
    stats.elements++;
    const base = {
      name: labelFor(el) + pseudo,
      width,
      height,
      x: pos.x,
      y: pos.y,
      fill: hexWithAlpha(bg),
      radius,
      ...borderFields(border),
      ...(layers.length > 0 ? { layers } : {}),
      ...(shadows.length > 0 ? { shadows } : {}),
      ...(opacity < 1 ? { opacity } : {}),
    };
    if (children.length === 0) {
      stats.rects++;
      return { rect: base };
    }
    return { frame: { ...base, children } };
  }

  const at = (pageX, pageY) => ({
    x: Math.round((pageX - originX) * 100) / 100,
    y: Math.round((pageY - originY) * 100) / 100,
  });

  /** Fixed children lifted out of the DOM; appended to the root frame last. */
  const hoistedFixed = [];

  /** Add a dx/dy to a converted node and all of its descendants (in place). */
  function translateTree(node, dx, dy) {
    if (!dx && !dy) return;
    const entry = Object.entries(node)[0];
    if (!entry) return;
    const [kind, value] = entry;
    if (typeof value.x === "number") value.x = round2(value.x + dx);
    if (typeof value.y === "number") value.y = round2(value.y + dy);
    if (kind === "frame" && Array.isArray(value.children)) {
      for (const c of value.children) translateTree(c, dx, dy);
    }
  }

  function setScrollBehavior(node, behavior) {
    const entry = Object.entries(node)[0];
    if (entry) entry[1].scrollBehavior = behavior;
  }

  /**
   * `position: fixed` stays on screen only when the viewport is its containing
   * block. A transformed / filtered / contained ancestor becomes the containing
   * block instead (CSS), and then the element scrolls with the page.
   */
  function isViewportFixed(el, style) {
    if (!viewportMode || !viewport || !viewport.scroll || style.position !== "fixed") return false;
    let p = el.parentElement;
    while (p && p !== doc.documentElement) {
      const s = win.getComputedStyle(p);
      if (
        s.transform !== "none" ||
        s.perspective !== "none" ||
        s.filter !== "none" ||
        (s.backdropFilter && s.backdropFilter !== "none") ||
        /paint|layout|strict|content/.test(s.contain || "") ||
        (s.containerType && s.containerType !== "normal") ||
        /transform|perspective|filter/.test(s.willChange || "")
      ) {
        return false;
      }
      p = p.parentElement;
    }
    return true;
  }

  /**
   * CSS sticky is relative to the nearest scroll container. Figma's sticky only
   * sticks inside the scrolling frame, so only elements whose nearest scroll
   * container is the page itself are marked sticky.
   */
  function stickyRelativeToPage(el) {
    if (
      !viewportMode ||
      !viewport ||
      (viewport.scroll !== "vertical" && viewport.scroll !== "both")
    ) {
      return false;
    }
    let p = el.parentElement;
    while (p && p !== doc.body && p !== doc.documentElement) {
      const s = win.getComputedStyle(p);
      const scrolls = (v) => v === "auto" || v === "scroll" || v === "hidden" || v === "overlay";
      if (scrolls(s.overflowX) || scrolls(s.overflowY)) return false;
      p = p.parentElement;
    }
    return true;
  }

  /**
   * Convert one element. A viewport-fixed element is lifted out of its DOM
   * nesting and returned to the root frame as a fixed child (Figma keeps fixed
   * children as the last children of the scrolling frame); a sticky element
   * stays in place and is flagged sticky.
   */
  function convert(el, depth) {
    const node = convertElement(el, depth);
    if (!node || !viewportMode) return node;
    const style = win.getComputedStyle(el);
    if (isViewportFixed(el, style)) {
      // Fixed boxes are measured against the viewport; document coordinates
      // minus the current scroll give the position in the frame at scroll 0.
      translateTree(node, -win.scrollX, -win.scrollY);
      setScrollBehavior(node, "fixed");
      hoistedFixed.push(node);
      return null;
    }
    if (style.position === "sticky" && stickyRelativeToPage(el)) {
      setScrollBehavior(node, "sticky");
    }
    return node;
  }

  /**
   * @param {Element} el
   * @param {number} depth
   * @returns {object|null} an element for the scene
   */
  function convertElement(el, depth) {
    if (depth > MAX_DEPTH) return null;
    if (stats.elements >= MAX_NODES) {
      stats.truncated = true;
      return null;
    }
    if (el.nodeType !== Node.ELEMENT_NODE) return null;
    if (SKIP_TAGS.has(el.tagName)) return null;

    const style = win.getComputedStyle(el);
    if (!isVisible(el, style)) {
      stats.skipped++;
      return null;
    }

    const box = el.getBoundingClientRect();
    const pos = at(box.left + win.scrollX, box.top + win.scrollY);
    const width = Math.round(box.width * 100) / 100;
    const height = Math.round(box.height * 100) / 100;
    const bg = parseColor(style.backgroundColor);
    const radius = Math.round(
      Math.min(px(style.borderTopLeftRadius), width / 2, height / 2)
    );

    const border = borderPlan(style, width, height);
    const opacity = style.opacity !== "" ? Number(style.opacity) : 1;
    const bgRes = resolveBackground(parseBackgroundLayers(style, width, height), width, height);
    let layers = bgRes.fills;
    const shadows = parseShadows(style.boxShadow);

    // Inline <svg>: a leaf. A simple icon becomes editable `vector` children
    // (computed styles, viewBox and transforms resolved to CSS px); anything
    // more complex keeps the 4x PNG fill from loadInlineSvgs. Its DOM children
    // are SVG shapes, never HTML boxes, so they must not be walked.
    if (isSvgRoot(el)) {
      const vecLayers = bank && bank.vecByEl ? bank.vecByEl.get(el) : null;
      const base = {
        name: labelFor(el),
        width,
        height,
        x: pos.x,
        y: pos.y,
        fill: hexWithAlpha(bg),
        radius,
        ...borderFields(border),
        ...(shadows.length > 0 ? { shadows } : {}),
        ...(opacity < 1 ? { opacity } : {}),
      };
      const barSpecs = [];
      if (border && border.kind === "bars") barSpecs.push(...border.bars);
      barSpecs.push(...outlineBars(style, width, height));
      const barChildren = barSpecs.map((bar) => ({
        rect: {
          name: bar.name,
          x: round2(pos.x + bar.x),
          y: round2(pos.y + bar.y),
          width: bar.width,
          height: bar.height,
          fill: bar.fill,
        },
      }));
      if (vecLayers && vecLayers.length > 0) {
        // Vector children live in the svg box: origin at the element's top-left.
        const vecChildren = vecLayers.map((vec) => {
          const { kind: _kind, ...spec } = vec;
          return {
            vector: {
              ...spec,
              name: vec.name || labelFor(el),
              width,
              height,
              x: pos.x,
              y: pos.y,
            },
          };
        });
        stats.vectors = (stats.vectors || 0) + vecChildren.length;
        stats.elements += vecChildren.length;
        return {
          frame: {
            ...base,
            ...(layers.length > 0 ? { layers } : {}),
            children: [...vecChildren, ...barChildren].map((c) =>
              shiftInto(c, pos, originX, originY)
            ),
          },
        };
      }
      const img = bank && bank.byEl ? bank.byEl.get(el) : null;
      if (!img) {
        stats.skipped++;
        return null;
      }
      usedHashes.add(img.hash);
      stats.images++;
      stats.elements++;
      const svgLayers = [{ kind: "image", hash: img.hash, width: img.width, height: img.height, mode: "FILL" }, ...layers];
      const imageBase = { ...base, layers: svgLayers };
      if (barChildren.length === 0) {
        stats.rects++;
        return { rect: imageBase };
      }
      return {
        frame: {
          ...imageBase,
          children: barChildren.map((c) => shiftInto(c, pos, originX, originY)),
        },
      };
    }

    const text = ownText(el, win);
    const pseudoBefore = pseudoNode(el, style, box, "::before");
    const pseudoAfter = pseudoNode(el, style, box, "::after");

    // <img>: the element's own bitmap is its paint. Figma needs the bytes; an
    // image that could not be loaded (CORS, 404, not decoded yet) is skipped
    // rather than replaced by a grey box, unless the element has its own
    // visible box styling.
    if (el.tagName === "IMG") {
      const url = el.currentSrc || el.src;
      const img = url && bank && bank.byUrl ? bank.byUrl.get(url) : null;
      if (img) {
        usedHashes.add(img.hash);
        layers = [{
          kind: "image",
          hash: img.hash,
          width: img.width,
          height: img.height,
          mode: objectFitMode(style.objectFit),
        }];
        stats.images++;
      } else {
        stats.imagesSkipped++;
        if (!bg && !radius && !border && shadows.length === 0 && style.backgroundImage === "none") {
          stats.skipped++;
          return null;
        }
      }
    }

    // <input>: type=image paints its src bitmap like an <img>; text-like inputs
    // show their value, or the placeholder when empty (the browser paints the
    // placeholder text even though it is not a DOM text node).
    let inputText = null;
    if (el.tagName === "INPUT") {
      const type = (el.getAttribute("type") || "text").toLowerCase();
      if (type === "image") {
        const url = el.getAttribute("src") ? el.src : "";
        const img = url && bank && bank.byUrl ? bank.byUrl.get(url) : null;
        if (img) {
          usedHashes.add(img.hash);
          layers = [{
            kind: "image",
            hash: img.hash,
            width: img.width,
            height: img.height,
            mode: objectFitMode(style.objectFit),
          }];
          stats.images++;
        } else {
          stats.imagesSkipped++;
        }
      } else if (
        ["text", "search", "email", "url", "tel", "password", "number"].includes(type)
      ) {
        const value = el.value || "";
        if (value) {
          // Passwords are painted as bullets and must never enter the payload.
          inputText = {
            characters: type === "password" ? "\u2022".repeat(value.length) : value,
            placeholder: false,
          };
        } else {
          const placeholder = el.getAttribute("placeholder") || "";
          if (placeholder) inputText = { characters: placeholder, placeholder: true };
        }
      }
    }

    const hasBox =
      bg ||
      radius > 0 ||
      border ||
      shadows.length > 0 ||
      layers.length > 0 ||
      bgRes.rects.length > 0 ||
      style.backgroundImage !== "none";
    // Inline children are folded into `text` above, so they must not also be
    // converted separately (that would emit the same words twice).
    const nonInlineChildren = Array.from(el.children).filter(
      (c) => !isInlineTextLike(c, win)
    );

    // A text-only element with no box becomes a TEXT node at the first line box,
    // unless it holds block children (e.g. a <li> containing a nested list):
    // then it becomes a container so those children are not lost.
    if (
      text &&
      !hasBox &&
      TEXT_TAGS.has(el.tagName) &&
      nonInlineChildren.length === 0 &&
      !pseudoBefore &&
      !pseudoAfter
    ) {
      stats.text++;
      stats.elements++;
      return { text: textNode(el, style, text, win) };
    }

    // Everything else with a box becomes a FRAME (so children can nest into it)
    // or a RECT when it has no children worth keeping.
    const children = [];

    // Positioned background cut-outs (sprites, pinned repeat strips) are
    // painted above the element's fill and below borders and content.
    for (const bgChild of backgroundChildren(el, bgRes.rects, pos)) children.push(bgChild);

    // Borders drawn as bars (mixed colours/styles, double) and outlines sit
    // above the element's background and below its content.
    const barSpecs = [];
    if (border && border.kind === "bars") barSpecs.push(...border.bars);
    barSpecs.push(...outlineBars(style, width, height));
    for (const bar of barSpecs) {
      children.push({
        rect: {
          name: bar.name,
          x: round2(pos.x + bar.x),
          y: round2(pos.y + bar.y),
          width: bar.width,
          height: bar.height,
          fill: bar.fill,
        },
      });
    }

    if (pseudoBefore) children.push(pseudoBefore);
    for (const child of nonInlineChildren) {
      const converted = convert(child, depth + 1);
      if (converted) children.push(converted);
    }

    // Own text is placed too, so it is not lost. This used to be limited to
    // non-TEXT_TAGS, which silently dropped the label of any <span>, <button>
    // or <a> that had a background: the element took the box path and its text
    // never became a child. A badge came out as an empty pill.
    if (text) {
      children.push({ text: textNode(el, style, text, win) });
      stats.text++;
    }
    if (inputText) {
      children.push({
        text: inputTextNode(el, style, inputText.characters, inputText.placeholder, win),
      });
      stats.text++;
    }
    if (pseudoAfter) children.push(pseudoAfter);

    if (children.length === 0 && !bg && !hasBox) {
      // An empty wrapper: nothing to draw.
      return null;
    }

    stats.elements++;
    if (children.length === 0) {
      stats.rects++;
      return {
        rect: {
          name: labelFor(el),
          width,
          height,
          x: pos.x,
          y: pos.y,
          // No background means no fill (transparent), not a white box.
          fill: hexWithAlpha(bg),
          radius,
          ...borderFields(border),
          ...(layers.length > 0 ? { layers } : {}),
          ...(shadows.length > 0 ? { shadows } : {}),
          ...(opacity < 1 ? { opacity } : {}),
        },
      };
    }

    return {
      frame: {
        name: labelFor(el),
        width,
        height,
        x: pos.x,
        y: pos.y,
        fill: hexWithAlpha(bg),
        radius,
        ...borderFields(border),
        ...(layers.length > 0 ? { layers } : {}),
        ...(shadows.length > 0 ? { shadows } : {}),
        ...(opacity < 1 ? { opacity } : {}),
        children: children.map((c) => shiftInto(c, pos, originX, originY)),
      },
    };
  }

  /**
   * Measure how many visual lines the element's own text occupies.
   *
   * Counting client rects is not enough: a single line's range can split into
   * several rects. Grouping by `top` gives the real line count.
   */
  function lineBoxes(el) {
    const range = el.ownerDocument.createRange();
    range.selectNodeContents(el);
    const rects = [];
    for (const r of range.getClientRects()) {
      if (r.height <= 0 || r.width <= 0) continue;
      if (!rects.some((o) => Math.abs(o.top - r.top) < 2)) rects.push(r);
    }
    if (rects.length === 0) return null;
    const top = Math.min(...rects.map((r) => r.top));
    const bottom = Math.max(...rects.map((r) => r.bottom));
    return { count: rects.length, top, height: bottom - top };
  }

  /**
   * One TEXT node, measured from the element's first line box.
   *
   * Weight is the computed CSS weight; the engine maps it to one of the bundled
   * Inter faces. Before this was sent, every text came out Regular.
   *
   * Width is sent only when the browser actually wrapped the text into more
   * than one line. A single line stays unbounded, so font differences between
   * the page and bundled Inter never force a wrap the page does not have.
   */
  let measureCtx = null;
  /** CSS tracking / decoration flags that every TEXT builder forwards. */
  function textExtraFields(style) {
    const out = {};
    const ls = style.letterSpacing;
    if (ls && ls !== "normal") {
      const n = parseFloat(ls);
      if (Number.isFinite(n) && Math.abs(n) > 0.001) out.letterSpacing = round2(n);
    }
    const td = String(style.textDecorationLine || style.textDecoration || "").toLowerCase();
    if (td.includes("underline")) out.underline = true;
    if (td.includes("line-through")) out.strike = true;
    return out;
  }
  /** Ascent above baseline of the element's font, from canvas metrics. */
  function fontAscent(style, sample) {
    try {
      if (!measureCtx) {
        measureCtx = document.createElement("canvas").getContext("2d");
      }
      if (measureCtx) {
        measureCtx.font =
          style.fontStyle + " " + style.fontWeight + " " + style.fontSize + " " + style.fontFamily;
        const a = measureCtx.measureText(sample || "Mg").fontBoundingBoxAscent;
        if (a > 0) return a;
      }
    } catch {}
    return px(style.fontSize) * 0.9;
  }

  /**
   * TEXT node for an <input>/<textarea> value or placeholder. Inputs have no
   * DOM text to measure, so the box, padding and computed font metrics place
   * the single line; it is vertically centred inside the content box, which is
   * what browsers do for single-line fields.
   */
  function inputTextNode(el, style, characters, placeholder, win) {
    const box = el.getBoundingClientRect();
    const size = px(style.fontSize) || 16;
    let lineHeight = 1.2;
    if (style.lineHeight && style.lineHeight !== "normal") {
      const lh = px(style.lineHeight);
      if (lh > 0) lineHeight = Math.round((lh / size) * 1000) / 1000;
    }
    let color = parseColor(style.color);
    let textOpacity = 1;
    if (placeholder) {
      try {
        const ps = win.getComputedStyle(el, "::placeholder");
        if (ps) {
          const pc = parseColor(ps.color);
          if (pc) color = pc;
          if (ps.opacity !== "" && Number(ps.opacity) < 1) textOpacity = Number(ps.opacity);
        }
      } catch {}
    }
    const padL = px(style.paddingLeft) + px(style.borderLeftWidth);
    const padR = px(style.paddingRight) + px(style.borderRightWidth);
    const padT = px(style.paddingTop) + px(style.borderTopWidth);
    const padB = px(style.paddingBottom) + px(style.borderBottomWidth);
    const contentH = Math.max(0, box.height - padT - padB);
    const lhPx = size * lineHeight;
    const lines = characters.split("\n").length;
    const y = box.top + win.scrollY + padT + Math.max(0, (contentH - lhPx * lines) / 2);
    const x = box.left + win.scrollX + padL;
    const out = {
      characters,
      x: round2(x - originX),
      y: round2(y - originY),
      baseline: Math.round(fontAscent(style) * 100) / 100,
      size,
      weight: Math.round(px(style.fontWeight)) || 400,
      lineHeight,
      fill: hexWithAlpha(color) ?? "#000000",
      ...(textOpacity < 1 ? { opacity: textOpacity } : {}),
      ...fontFields(style, characters),
      ...textExtraFields(style),
    };
    const align = ["center", "right"].includes(style.textAlign) ? style.textAlign : "left";
    if (align !== "left" && box.width - padL - padR > 0) {
      out.align = align;
      out.width = round2(box.width - padL - padR);
      out.x = round2(box.left + win.scrollX + padL - originX);
    }
    return out;
  }

  function textNode(el, style, characters, win) {
    const origin = textOrigin(el, win);
    const p = at(origin.x, origin.y);
    const size = px(style.fontSize) || 16;
    const box = el.getBoundingClientRect();
    const contentWidth =
      box.width - px(style.paddingLeft) - px(style.paddingRight);

    let lineHeight = 1.2;
    if (style.lineHeight && style.lineHeight !== "normal") {
      const lh = px(style.lineHeight);
      if (lh > 0) lineHeight = Math.round((lh / size) * 1000) / 1000;
    }

    const align = ["center", "right"].includes(style.textAlign)
      ? style.textAlign
      : "left";

    // A Range rect is the font's content area, so its top is NOT the line box
    // top: it already includes half-leading. Anchoring the node at that top and
    // telling the engine the exact baseline distance from it puts Figma's first
    // baseline at origin.top + ascent â€” verified against glyph ink positions.
    const ascent = Math.round(fontAscent(style) * 100) / 100;

    const out = {
      characters,
      x: p.x,
      y: p.y,
      baseline: ascent,
      size,
      weight: Math.round(px(style.fontWeight)) || 400,
      lineHeight,
      fill: hexWithAlpha(parseColor(style.color)) ?? "#000000",
      ...(style.opacity !== "" && Number(style.opacity) < 1
        ? { opacity: Number(style.opacity) }
        : {}),
      ...fontFields(style, characters),
      ...textExtraFields(style),
    };

    // `pre` and `nowrap` never wrap: no width is sent, so the engine only breaks
    // the lines that are explicit "\n" characters.
    const ws = (style.whiteSpace || "").toLowerCase();
    const noWrap = ws === "pre" || ws === "nowrap";
    const lines = contentWidth > 0 ? lineBoxes(el) : null;
    if (lines && lines.count > 1) {
      out.height = Math.round(lines.height * 100) / 100;
      if (!noWrap) {
        out.width = Math.round(contentWidth * 100) / 100;
        out.align = align;
      }
      const contentLeft = box.left + px(style.paddingLeft) + win.scrollX;
      out.x = round2(contentLeft - originX);
      out.y = round2(lines.top + win.scrollY - originY);
    } else {
      // A box that hugs its text (badge, pill) was sized by the page's font.
      // Inter has different advance widths, so anchoring at the left padding
      // leaves the label visibly off-center inside the pill. When the content
      // box snugly fits one line and side paddings match, center it.
      const padL = px(style.paddingLeft);
      const padR = px(style.paddingRight);
      if (
        !noWrap &&
        contentWidth > 0 &&
        origin.width > 0 &&
        Math.abs(padL - padR) < 1 &&
        Math.abs(contentWidth - origin.width) < 6
      ) {
        out.align = "center";
        out.width = round2(contentWidth);
        out.x = round2(box.left + padL + win.scrollX - originX);
      }
    }
    return out;
  }

  /**
   * Children were measured in page coordinates. Inside a frame they must be
   * relative to the frame origin, which is what Figma expects.
   */
  function shiftInto(child, parentPos, pageOriginX, pageOriginY) {
    const entry = Object.entries(child)[0];
    if (!entry) return child;
    const [kind, value] = entry;
    return {
      [kind]: { ...value, x: round2(value.x - parentPos.x), y: round2(value.y - parentPos.y) },
    };
  }

  const rootChildren = [];
  for (const child of root.children) {
    // Same rule as inside frames: inline text-like children are folded into
    // rootText below, so converting them again would duplicate their words.
    if (isInlineTextLike(child, win)) continue;
    const converted = convert(child, 1);
    if (converted) rootChildren.push(converted);
  }
  // Text directly inside the root.
  const rootText = ownText(root, win);
  if (rootText) {
    const origin = textOrigin(root, win);
    const p = at(origin.x, origin.y);
    const rootComputed = win.getComputedStyle(root);
    rootChildren.push({
      text: {
        characters: rootText,
        x: p.x,
        y: p.y,
        baseline: Math.round(fontAscent(rootComputed) * 100) / 100,
        size: px(rootComputed.fontSize) || 16,
        weight: Math.round(px(rootComputed.fontWeight)) || 400,
        fill: hexWithAlpha(parseColor(rootComputed.color)) ?? "#000000",
        ...fontFields(rootComputed, rootText),
        ...textExtraFields(rootComputed),
      },
    });
  }
  // Fixed children come last: Figma keeps a scrolling frame's fixed children
  // in a trailing section (the last N children) of the frame.
  for (const fixed of hoistedFixed) rootChildren.push(fixed);

  const rootStyle = win.getComputedStyle(root);
  const rootWidth = round2(rootRect.width) || 1;
  const rootHeight = round2(rootRect.height) || 1;
  const rootBg = resolveBackground(parseBackgroundLayers(rootStyle, rootWidth, rootHeight), rootWidth, rootHeight);
  const rootLayers = rootBg.fills;
  const rootShadows = parseShadows(rootStyle.boxShadow);
  // Root background cut-outs sit under every other child.
  if (rootBg.rects.length > 0) {
    const rootPageX = viewportMode ? rootRect.left + win.scrollX : 0;
    const rootPageY = viewportMode ? rootRect.top + win.scrollY : 0;
    const bgNodes = rootBg.rects.map((r, i) => ({
      rect: {
        name: `${name}-bg${rootBg.rects.length > 1 ? i + 1 : ""}`,
        x: round2(rootPageX + r.x),
        y: round2(rootPageY + r.y),
        width: r.width,
        height: r.height,
        layers: r.layers,
      },
    }));
    rootChildren.unshift(...bgNodes);
  }
  // The root is the surface being captured; keep white only when it has none.
  const rootFill = hexWithAlpha(parseColor(rootStyle.backgroundColor)) ?? "#ffffff";
  const name = options.name || root.getAttribute?.("data-name") || labelFor(root);

  // In viewport mode the root frame is the browser viewport (a desktop-sized
  // frame the user can prototype in). Children keep their document
  // coordinates, so a page taller or wider than the viewport simply overflows
  // the frame; `scroll` tells Figma to make that overflow scroll in Present
  // (the frame clips content, exactly like Figma's own "Overflow: Vertical
  // scrolling" setting).
  let rootFrame;
  if (viewportMode && viewport) {
    const pageFill =
      rootFill !== "#ffffff"
        ? rootFill
        : hexWithAlpha(parseColor(win.getComputedStyle(doc.documentElement).backgroundColor)) ?? "#ffffff";
    rootFrame = {
      name,
      width: viewport.width,
      height: viewport.height,
      x: 0,
      y: 0,
      fill: pageFill,
      ...(viewport.scroll ? { clip: true, scroll: viewport.scroll } : {}),
      ...(rootLayers.length > 0 ? { layers: rootLayers } : {}),
      ...(rootShadows.length > 0 ? { shadows: rootShadows } : {}),
      children: rootChildren,
    };
  } else {
    rootFrame = {
      name,
      width: rootWidth,
      height: rootHeight,
      x: 0,
      y: 0,
      fill: rootFill,
      ...(rootLayers.length > 0 ? { layers: rootLayers } : {}),
      ...(rootShadows.length > 0 ? { shadows: rootShadows } : {}),
      children: rootChildren,
    };
  }

  // Only the images the scene actually references travel with it.
  const images = {};
  if (bank && bank.data) {
    for (const hash of usedHashes) {
      if (bank.data[hash]) images[hash] = bank.data[hash];
    }
  }
  // Same for page fonts: a file no text node references is left out.
  const fonts = {};
  if (fontBank && fontBank.data) {
    for (const key of usedFonts) {
      if (fontBank.data[key]) fonts[key] = fontBank.data[key];
    }
  }
  stats.fonts = Object.keys(fonts).length;

  const scene = {
    name,
    ...(Object.keys(images).length > 0 ? { images } : {}),
    ...(Object.keys(fonts).length > 0 ? { fonts } : {}),
    elements: [{ frame: rootFrame }],
  };

  return { scene, stats };
  }

  /**
   * Full capture pipeline: collect image URLs under `root`, load their bytes,
   * then build the scene. Async because image bytes have to be fetched.
   */
  async function captureScene(root, options = {}) {
    const urls = options.images ? [] : collectImageUrls(root);
    const svgs = options.images ? [] : collectInlineSvgs(root);
    const [bank, fonts] = await Promise.all([
      (async () => {
        const b = options.images || (await loadImages(urls));
        if (svgs.length > 0) await loadInlineSvgs(svgs, b);
        await prepareBackgroundCrops(root, b);
        return b;
      })(),
      options.fonts || loadPageFonts(root),
    ]);
    return sceneFromElement(root, { ...options, images: bank, fonts });
  }

  NS.sceneFromElement = sceneFromElement;
  NS.captureScene = captureScene;
  NS.collectImageUrls = collectImageUrls;
  NS.collectInlineSvgs = collectInlineSvgs;
  NS.loadImages = loadImages;
  NS.loadInlineSvgs = loadInlineSvgs;
  NS.collectFontFaces = collectFontFaces;
  NS.loadPageFonts = loadPageFonts;
  NS.matchFaces = matchFaces;
  NS.parseFontSrcUrls = parseFontSrcUrls;
  NS.cssTextFontFaces = cssTextFontFaces;
  NS.sha1Hex = sha1Hex;
  NS.parseColor = parseColor;
  NS.parseSvgPathOps = parseSvgPathOps;
  NS.svgVectorLayers = svgVectorLayers;
})();

function round2(n) {
  return Math.round(n * 100) / 100;
}

function labelFor(el) {
  const id = el.getAttribute?.("id");
  const cls = el.getAttribute?.("class");
  const dataName = el.getAttribute?.("data-name");
  if (dataName) return dataName;
  const base = el.tagName.toLowerCase();
  if (id) return `${base}#${id}`;
  if (cls) {
    const first = cls.trim().split(/\s+/)[0];
    if (first) return `${base}.${first}`;
  }
  return base;
}
