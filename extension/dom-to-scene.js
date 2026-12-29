// Ubah elemen DOM (dengan computed style) menjadi deskripsi scene untuk WASM.
//
// Dimuat sebagai classic script; lihat catatan di wasm.js.
//
// Prinsipnya: ambil apa yang benar-benar terlihat, dalam koordinat halaman, lalu
// susun ulang sebagai kumpulan frame/rect/text. Yang tidak bisa direpresentasikan
// dengan jujur dilewati, bukan ditebak.

(() => {
  const NS = (globalThis.CodeToFrame = globalThis.CodeToFrame ?? {});

  const MAX_DEPTH = 24;
  const MAX_NODES = 400;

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
 * CSS border -> { color, widths: [top, right, bottom, left], style } or null.
 *
 * All visible sides must share one colour and one style, because Figma's
 * `strokePaints` is a single paint for the whole box. Widths may differ per
 * side: they become Figma's independent border weights. Sides with width 0
 * (or style `none`/`hidden`) are dropped. Styles other than
 * solid/dashed/dotted (double, groove, ridge, inset, outset) skip the whole
 * border rather than being approximated with a wrong shape.
 */
function borderInfo(style) {
  const sides = [
    ["borderTopWidth", "borderTopStyle", "borderTopColor"],
    ["borderRightWidth", "borderRightStyle", "borderRightColor"],
    ["borderBottomWidth", "borderBottomStyle", "borderBottomColor"],
    ["borderLeftWidth", "borderLeftStyle", "borderLeftColor"],
  ];
  const widths = [0, 0, 0, 0];
  let color = null;
  let kind = null;
  let any = false;
  for (let i = 0; i < 4; i++) {
    const [wk, sk, ck] = sides[i];
    const w = px(style[wk]);
    const s = style[sk];
    if (w <= 0 || s === "none" || s === "hidden") continue;
    if (s !== "solid" && s !== "dashed" && s !== "dotted") return null;
    const h = hexWithAlpha(parseColor(style[ck]));
    if (!h) return null;
    if (color === null) {
      color = h;
      kind = s;
    } else if (color !== h || kind !== s) {
      return null;
    }
    widths[i] = Math.round(w * 100) / 100;
    any = true;
  }
  if (!any) return null;
  return { color, widths, style: kind };
}

/** Flat JSON border fields shared by frame and rect. */
function borderFields(border) {
  if (!border) return {};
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

/**
 * Computed `background-image` (plus size/repeat lists) -> raw layers in CSS
 * order (first = topmost):
 *   { kind: "linear", angle, stops }
 *   { kind: "radial", cx, cy, rx, ry, stops }
 *   { kind: "conic", cx, cy, from, stops }
 *   { kind: "url", url, mode }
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
      const size = sizes[i] ?? sizes[sizes.length - 1] ?? "auto";
      const repeat = (repeats[i] ?? repeats[repeats.length - 1] ?? "repeat").toLowerCase();
      out.push({ kind: "url", url, mode: imageModeFor(size, repeat, width, height) });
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

function rasterizeSvg(src) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const width = img.naturalWidth || 300;
      const height = img.naturalHeight || 150;
      try {
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(width));
        canvas.height = Math.max(1, Math.round(height));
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

const MAX_IMAGE_BYTES = 2_500_000;
const MAX_TOTAL_IMAGE_BYTES = 8_000_000;
const MAX_IMAGE_COUNT = 60;

/**
 * URLs that would become image layers under `root`: every visible <img>
 * (currentSrc, the srcset pick the browser actually shows) and every
 * `url(...)` layer of computed background-image.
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
  const visit = (el) => {
    if (!el || el.nodeType !== 1) return;
    if (SKIP_TAGS.has(el.tagName)) return;
    if (el.tagName === "IMG") {
      const url = el.currentSrc || el.src;
      if (url && el.complete && el.naturalWidth > 0) add(url);
    }
    const cs = win.getComputedStyle(el);
    if (cs && cs.backgroundImage && cs.backgroundImage.includes("url(")) {
      for (const l of splitTopLevel(cs.backgroundImage, ",")) {
        const u = parseUrlLayer(l);
        if (u) add(u);
      }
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
          const raster = await rasterizeSvg(blobUrl);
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
  return { byUrl, data };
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
  const style = win.getComputedStyle(el);
  if (!isRendered(el, win)) return true;
  if (isSrOnly(el, style)) return true;
  if (!style.display.startsWith("inline")) return false;
  if (parseColor(style.backgroundColor) || px(style.borderTopLeftRadius) > 0) return false;
  if (style.backgroundImage && style.backgroundImage !== "none") return false;
  return true;
}

function collectText(node, win) {
  let out = "";
  for (const child of node.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) {
      out += child.textContent;
    } else if (child.nodeType === Node.ELEMENT_NODE) {
      if (child.tagName === "BR") {
        out += " ";
      } else if (SKIP_TAGS.has(child.tagName) || !isRendered(child, win) || isSrOnly(child, win.getComputedStyle(child))) {
        // Script payloads, display:none flashes, visually-hidden labels: their
        // text is never painted, so it must not be folded into a parent run.
        continue;
      } else if (isInlineTextLike(child, win)) {
        out += collectText(child, win);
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
  return collectText(el, win).replace(/\s+/g, " ").trim();
}

/**
 * Find where the text inside `el` actually starts, in page coordinates.
 *
 * Using the element box puts text at the padding edge, which slowly drifts away
 * from what the browser shows. A Range measures the first line box instead.
 */
function textOrigin(el, win) {
  const range = el.ownerDocument.createRange();
  range.selectNodeContents(el);
  const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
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
  const originX = rootRect.left + win.scrollX;
  const originY = rootRect.top + win.scrollY;

  const stats = {
    elements: 0,
    text: 0,
    rects: 0,
    skipped: 0,
    images: 0,
    imagesSkipped: 0,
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

  /** Raw background layers -> scene layers; url layers need loaded bytes. */
  function resolveLayers(rawLayers) {
    const out = [];
    for (const layer of rawLayers) {
      if (layer.kind === "url") {
        const img = bank && bank.byUrl ? bank.byUrl.get(layer.url) : null;
        if (!img) {
          stats.imagesSkipped++;
          continue;
        }
        usedHashes.add(img.hash);
        stats.images++;
        out.push({ kind: "image", hash: img.hash, width: img.width, height: img.height, mode: layer.mode });
      } else {
        out.push(layer);
      }
    }
    return out;
  }

  const at = (pageX, pageY) => ({
    x: Math.round((pageX - originX) * 100) / 100,
    y: Math.round((pageY - originY) * 100) / 100,
  });

  /**
   * @param {Element} el
   * @param {number} depth
   * @returns {object|null} an element for the scene
   */
  function convert(el, depth) {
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

    const text = ownText(el, win);
    const border = borderInfo(style);
    const opacity = style.opacity !== "" ? Number(style.opacity) : 1;
    let layers = resolveLayers(parseBackgroundLayers(style, width, height));
    const shadows = parseShadows(style.boxShadow);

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

    const hasBox =
      bg ||
      radius > 0 ||
      border ||
      shadows.length > 0 ||
      layers.length > 0 ||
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
      nonInlineChildren.length === 0
    ) {
      stats.text++;
      stats.elements++;
      return { text: textNode(el, style, text, win) };
    }

    // Everything else with a box becomes a FRAME (so children can nest into it)
    // or a RECT when it has no children worth keeping.
    const children = [];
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
  /** Ascent above baseline of the element's font, from canvas metrics. */
  function fontAscent(style) {
    try {
      if (!measureCtx) {
        measureCtx = document.createElement("canvas").getContext("2d");
      }
      if (measureCtx) {
        measureCtx.font =
          style.fontStyle + " " + style.fontWeight + " " + style.fontSize + " " + style.fontFamily;
        const a = measureCtx.measureText("Mg").fontBoundingBoxAscent;
        if (a > 0) return a;
      }
    } catch {}
    return px(style.fontSize) * 0.9;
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
    };

    const lines = contentWidth > 0 ? lineBoxes(el) : null;
    if (lines && lines.count > 1) {
      out.width = Math.round(contentWidth * 100) / 100;
      out.height = Math.round(lines.height * 100) / 100;
      out.align = align;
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
      },
    });
  }

  const rootStyle = win.getComputedStyle(root);
  const rootWidth = round2(rootRect.width) || 1;
  const rootHeight = round2(rootRect.height) || 1;
  const rootLayers = resolveLayers(parseBackgroundLayers(rootStyle, rootWidth, rootHeight));
  const rootShadows = parseShadows(rootStyle.boxShadow);
  // The root is the surface being captured; keep white only when it has none.
  const rootFill = hexWithAlpha(parseColor(rootStyle.backgroundColor)) ?? "#ffffff";
  const name = options.name || root.getAttribute?.("data-name") || labelFor(root);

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
    elements: [
      {
        frame: {
          name,
          width: rootWidth,
          height: rootHeight,
          x: 0,
          y: 0,
          fill: rootFill,
          ...(rootLayers.length > 0 ? { layers: rootLayers } : {}),
          ...(rootShadows.length > 0 ? { shadows: rootShadows } : {}),
          children: rootChildren,
        },
      },
    ],
  };

  return { scene, stats };
  }

  /**
   * Full capture pipeline: collect image URLs under `root`, load their bytes,
   * then build the scene. Async because image bytes have to be fetched.
   */
  async function captureScene(root, options = {}) {
    const urls = options.images ? [] : collectImageUrls(root);
    const [bank, fonts] = await Promise.all([
      options.images || loadImages(urls),
      options.fonts || loadPageFonts(root),
    ]);
    return sceneFromElement(root, { ...options, images: bank, fonts });
  }

  NS.sceneFromElement = sceneFromElement;
  NS.captureScene = captureScene;
  NS.collectImageUrls = collectImageUrls;
  NS.loadImages = loadImages;
  NS.collectFontFaces = collectFontFaces;
  NS.loadPageFonts = loadPageFonts;
  NS.matchFaces = matchFaces;
  NS.parseFontSrcUrls = parseFontSrcUrls;
  NS.cssTextFontFaces = cssTextFontFaces;
  NS.sha1Hex = sha1Hex;
  NS.parseColor = parseColor;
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
