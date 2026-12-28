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

/**
 * One `linear-gradient(...)` layer -> `{ kind: "linear", angle, stops }` or null.
 *
 * Only plain linear gradients are converted; radial/conic/repeating gradients
 * and gradients with non-colour tokens are skipped rather than approximated.
 * Stop colours keep their alpha in an 8-digit hex (`#rrggbbaa`), which is how
 * Figma gradient stops carry transparency.
 */
function parseLinearLayer(layer, width, height) {
  if (!/^linear-gradient\(/i.test(layer)) return null;
  const open = layer.indexOf("(");
  if (!layer.endsWith(")")) return null;
  const inner = layer.slice(open + 1, -1);
  const parts = splitTopLevel(inner, ",");
  if (parts.length < 2) return null;

  let angle = 180;
  let stopParts = parts;
  const first = parts[0].trim().toLowerCase();
  if (first.startsWith("to ") || first.endsWith("deg")) {
    const a = gradientAngle(first, width, height);
    if (a === null) return null;
    angle = a;
    stopParts = parts.slice(1);
  }

  // CSS gradient line length for this box; px stop positions are measured from
  // its start (before the centre projection).
  const rad = (angle * Math.PI) / 180;
  const lineLen = Math.max(
    Math.abs(width * Math.sin(rad)) + Math.abs(height * Math.cos(rad)),
    1e-3
  );

  const raw = [];
  for (const part of stopParts) {
    const toks = words(part);
    if (toks.length === 0) continue;
    const c = parseColor(toks[0], true);
    if (!c) return null; // colour hint or unsupported colour syntax: skip layer
    const positions = [];
    for (const tok of toks.slice(1)) {
      if (tok.endsWith("%")) {
        const n = parseFloat(tok);
        if (Number.isFinite(n)) positions.push(n / 100);
      } else if (tok.endsWith("px")) {
        const n = parseFloat(tok);
        if (Number.isFinite(n)) positions.push(n / lineLen);
      } else {
        return null;
      }
    }
    const color = hexWithAlpha(c);
    if (positions.length === 0) raw.push({ color, position: null });
    else for (const p of positions) raw.push({ color, position: p });
  }
  if (raw.length < 2) return null;

  // Fill omitted positions the CSS way: first -> 0, last -> 1, gaps evenly.
  if (raw[0].position === null) raw[0].position = 0;
  if (raw[raw.length - 1].position === null) raw[raw.length - 1].position = 1;
  let i = 0;
  while (i < raw.length) {
    if (raw[i].position !== null) {
      i++;
      continue;
    }
    let j = i;
    while (j < raw.length && raw[j].position === null) j++;
    const start = raw[i - 1].position;
    const end = raw[j].position;
    const n = j - i + 1;
    for (let k = i; k < j; k++) {
      raw[k].position = start + ((end - start) * (k - i + 1)) / n;
    }
    i = j;
  }
  let prev = 0;
  const stops = raw.map((s) => {
    const p = Math.max(prev, Math.min(1, s.position));
    prev = p;
    return { color: s.color, position: Math.round(p * 10000) / 10000 };
  });
  return { kind: "linear", angle: round2(angle), stops };
}

/** First `linear-gradient(...)` layer of computed `background-image`, or null. */
function parseLinearGradient(value, width, height) {
  if (!value || value === "none") return null;
  const layer = splitTopLevel(value, ",").find((l) => /^linear-gradient\(/i.test(l));
  return layer ? parseLinearLayer(layer, width, height) : null;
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
 *   { kind: "url", url, mode }
 * Unsupported layers (radial/conic/repeating gradients, image-set()) are
 * skipped rather than approximated.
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
    // Colour hints inside a gradient are skipped by the linear parser; other
    // gradient kinds are not represented yet.
    const lin = parseLinearLayer(text, width, height);
    if (lin) {
      out.push(lin);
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

function isVisible(el, style) {
  if (style.display === "none") return false;
  if (style.visibility === "hidden" || style.visibility === "collapse") return false;
  if (style.opacity !== "" && Number(style.opacity) === 0) return false;
  // A 0-size box with no children carries nothing.
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 && rect.height <= 0 && el.children.length === 0) return false;
  return true;
}

/**
 * True when a child element only renders inline text inside its parent's flow
 * (a <b>, <em>, <a> without background, etc.), so its text belongs to the same
 * text run. Elements with their own background/radius (badges, highlighted
 * labels) and block children are NOT inline-text-like: they get their own node.
 */
function isInlineTextLike(el, win) {
  if (el.tagName === "BR" || SKIP_TAGS.has(el.tagName)) return true;
  // A replaced element (an <img> is display:inline by default) is its own box,
  // never text to fold into the parent run.
  if (el.tagName === "IMG") return false;
  const style = win.getComputedStyle(el);
  if (style.display === "none") return true;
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
    truncated: false,
  };
  // Images loaded ahead of time (see loadImages): byUrl maps a URL to its
  // hash + intrinsic size, data maps a hash to the base64 file bytes. Without
  // a bank, image layers are dropped (and counted in stats.imagesSkipped).
  const bank = options.images || null;
  const usedHashes = new Set();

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
    // baseline at origin.top + ascent — verified against glyph ink positions.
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

  const scene = {
    name,
    ...(Object.keys(images).length > 0 ? { images } : {}),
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
    const bank = options.images || (await loadImages(urls));
    return sceneFromElement(root, { ...options, images: bank });
  }

  NS.sceneFromElement = sceneFromElement;
  NS.captureScene = captureScene;
  NS.collectImageUrls = collectImageUrls;
  NS.loadImages = loadImages;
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
