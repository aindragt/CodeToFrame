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

/** "rgb(1, 2, 3)" / "rgba(1, 2, 3, 0.5)" / "#fff" -> { hex, alpha } */
function parseColor(value) {
  if (!value) return null;
  const v = value.trim().toLowerCase();

  if (v === "transparent") return null;

  const rgb = /^rgba?\(([^)]+)\)$/.exec(v);
  if (rgb) {
    const parts = rgb[1].split(/[,\s/]+/).filter(Boolean);
    const r = Number(parts[0]);
    const g = Number(parts[1]);
    const b = Number(parts[2]);
    const a = parts.length > 3 ? Number(parts[3]) : 1;
    if (![r, g, b, a].every(Number.isFinite)) return null;
    if (a === 0) return null;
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
 * Uniform solid border -> { color, width } or null.
 *
 * Only all-four-sides solid borders are emitted. Mixed per-side widths or
 * dashed/dotted styles are skipped rather than faked with the wrong shape;
 * Figma's strokePaints is a single paint per side with a shared strokeWeight
 * here, and a wrong border is worse than a missing one.
 */
function uniformBorder(style) {
  const sides = [
    ["borderTopWidth", "borderTopStyle", "borderTopColor"],
    ["borderRightWidth", "borderRightStyle", "borderRightColor"],
    ["borderBottomWidth", "borderBottomStyle", "borderBottomColor"],
    ["borderLeftWidth", "borderLeftStyle", "borderLeftColor"],
  ];
  const w0 = px(style[sides[0][0]]);
  if (w0 <= 0) return null;
  let hex = null;
  for (const [wk, sk, ck] of sides) {
    if (Math.abs(px(style[wk]) - w0) > 0.01) return null;
    if (style[sk] !== "solid") return null;
    const h = hexWithAlpha(parseColor(style[ck]));
    if (!h) return null;
    if (hex === null) hex = h;
    else if (hex !== h) return null;
  }
  return { color: hex, width: Math.round(w0 * 100) / 100 };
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

  const stats = { elements: 0, text: 0, rects: 0, skipped: 0, truncated: false };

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
    const border = uniformBorder(style);
    const opacity = style.opacity !== "" ? Number(style.opacity) : 1;
    const hasBox =
      bg || radius > 0 || border || style.backgroundImage !== "none";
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
          ...(border ? { stroke: border.color, strokeWidth: border.width } : {}),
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
        ...(border ? { stroke: border.color, strokeWidth: border.width } : {}),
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
  // The root is the surface being captured; keep white only when it has none.
  const rootFill = hexWithAlpha(parseColor(rootStyle.backgroundColor)) ?? "#ffffff";
  const name = options.name || root.getAttribute?.("data-name") || labelFor(root);

  const scene = {
    name,
    elements: [
      {
        frame: {
          name,
          width: round2(rootRect.width) || 1,
          height: round2(rootRect.height) || 1,
          x: 0,
          y: 0,
          fill: rootFill,
          children: rootChildren,
        },
      },
    ],
  };

  return { scene, stats };
  }

  NS.sceneFromElement = sceneFromElement;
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
