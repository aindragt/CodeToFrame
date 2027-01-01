// Content script: ambil elemen yang dipilih (atau seluruh halaman), ubah jadi
// scene, minta WASM membuat payload Figma, lalu taruh di clipboard.
//
// Classic script (bukan ES module) supaya bisa dimuat lewat manifest maupun
// chrome.scripting. wasm.js dan dom-to-scene.js dieksekusi lebih dulu dan
// mengisi globalThis.CodeToFrame.
//
// Kenapa fragment, bukan dokumen CF_HTML lengkap: Chrome selalu menulis header
// CF_HTML-nya sendiri untuk isi clipboard. Kalau kita menyerahkan dokumen
// lengkap, Chrome membungkusnya jadi halaman di dalam halaman. Yang dikirim ke
// clipboard harus fragment-nya saja; Chrome menambahkan header, dan Figma membaca
// atribut data-buffer setelah parsing HTML (di mana entitas escape dibuka lagi).
//
// Sudah diuji ke Figma Desktop: hasil jalur ini menempel sebagai layer asli.

(() => {
  const NS = globalThis.CodeToFrame;
  if (!NS) {
    console.error("[CodeToFrame] wasm.js and dom-to-scene.js must load first");
    return;
  }

  if (NS.installed) return; // chrome.scripting may inject twice
  NS.installed = true;

  const wasmUrl = chrome.runtime.getURL("codeframe_core.wasm");

  /** Ambil fragment dari dokumen CF_HTML yang dibuat WASM. */
  function extractFragment(html) {
    const startTag = "<!--StartFragment-->";
    const endTag = "<!--EndFragment-->";
    const start = html.indexOf(startTag);
    const end = html.indexOf(endTag);
    if (start < 0 || end < 0) {
      throw new Error("payload is missing fragment markers");
    }
    return html.slice(start + startTag.length, end);
  }

  /**
   * Tulis HTML ke clipboard sebagai text/html.
   *
   * Halaman tidak selalu sedang fokus — popup aksi merebut fokusnya — dan
   * navigator.clipboard.write di content script menolak saat itu. Jadi
   * background yang menulis lewat offscreen document (izin clipboardWrite
   * ekstensi, tanpa butuh fokus halaman). Kalau jalur itu gagal, tulis
   * langsung dari halaman sebagai cadangan; itu berhasil saat halaman fokus.
   */
  async function copyHtml(html, plainText) {
    let backgroundError = null;
    try {
      const res = await chrome.runtime.sendMessage({ type: "copy-html", html, plainText });
      if (res?.ok) return;
      backgroundError = res?.error ?? "no reply from the clipboard writer";
    } catch (e) {
      backgroundError = String(e?.message ?? e);
    }

    const item = new ClipboardItem({
      "text/html": new Blob([html], { type: "text/html" }),
      "text/plain": new Blob([plainText], { type: "text/plain" }),
    });

    try {
      await navigator.clipboard.write([item]);
    } catch (e) {
      if (e && e.name === "NotAllowedError") {
        console.warn("[CodeToFrame] extension clipboard writer failed:", backgroundError);
        throw new Error(
          "Clipboard was blocked: click the page once, then run the capture again"
        );
      }
      throw e;
    }
  }

  /** Teks polos untuk fallback clipboard. */
  function plainTextFor(scene) {
    const lines = [scene.name];
    const walk = (el) => {
      if (el.frame) {
        lines.push(el.frame.name);
        (el.frame.children ?? []).forEach(walk);
      } else if (el.rect) {
        lines.push(el.rect.name);
      } else if (el.text) {
        lines.push(el.text.characters);
      }
    };
    (scene.elements ?? []).forEach(walk);
    return lines.join("\n");
  }

  /** Elemen yang paling masuk akal untuk diambil dari sebuah klik. */
  function pickTarget(element) {
    if (!element) return document.body;
    // Prefer a container that is a sensible design unit rather than an inline
    // span buried inside text.
    let node = element;
    while (node && node !== document.body) {
      const tag = node.tagName?.toLowerCase();
      if (
        [
          "body",
          "html",
          "main",
          "section",
          "article",
          "header",
          "footer",
          "nav",
          "form",
        ].includes(tag)
      ) {
        return node;
      }
      if (node.clientWidth >= 200 && node.clientHeight >= 80) break;
      node = node.parentElement;
    }
    return node ?? document.body;
  }

  async function capture(target, name) {
    // Async: images are fetched, hashed (SHA-1) and attached before the scene
    // is handed to WASM; images that cannot be read are skipped and counted.
    const { scene, stats } = await NS.captureScene(target, { name });

    if (stats.truncated) {
      console.warn(
        `[CodeToFrame] scene truncated at ${stats.elements} elements; the capture may be incomplete`
      );
    }

    const engine = await NS.loadEngine(wasmUrl);
    const html = engine.buildPaste(scene);
    const fragment = extractFragment(html);
    await copyHtml(fragment, plainTextFor(scene));

    return {
      name: scene.name,
      elements: stats.elements,
      text: stats.text,
      rects: stats.rects,
      skipped: stats.skipped,
      images: stats.images,
      imagesSkipped: stats.imagesSkipped,
      fonts: stats.fonts,
      truncated: stats.truncated,
    };
  }

  // ---------- Toast (Shadow DOM, theme-aware) ----------
  //
  // Host <codetoframe-toast> memasang shadow root terbuka supaya CSS halaman
  // tidak bocor ke kartu dan CSS kita tidak mengubah halaman. Properti di
  // :host memakai !important karena aturan dokumen mengalahkan :host biasa.
  // Teks dinamis selalu lewat textContent; innerHTML hanya template statis.

  const TOAST_STYLE = `
    :host {
      all: initial !important;
      position: fixed !important;
      left: 50% !important;
      bottom: 24px !important;
      z-index: 2147483647 !important;
      transform: translateX(-50%) !important;
      display: block !important;
      width: max-content !important;
      max-width: min(420px, calc(100vw - 24px)) !important;
      pointer-events: none !important;
      font-family: system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif !important;
      font-size: 13px !important;
      line-height: 1.4 !important;
    }
    *, *::before, *::after { box-sizing: border-box; }
    .card {
      position: relative;
      display: flex;
      align-items: flex-start;
      gap: 10px;
      padding: 12px 14px 13px 12px;
      border: 1px solid #d8d1c0;
      border-radius: 12px;
      background: #fbf8f1;
      color: #121812;
      box-shadow: 0 1px 2px rgba(15, 22, 17, 0.14), 0 12px 32px -6px rgba(15, 22, 17, 0.28);
      overflow: hidden;
      animation: cf-rise 0.24s cubic-bezier(0.2, 0.9, 0.3, 1.1) both;
    }
    .tile {
      display: inline-flex;
      flex: none;
      align-items: center;
      justify-content: center;
      width: 24px;
      height: 24px;
      margin-top: 1px;
      border-radius: 7px;
    }
    .tile svg { display: block; width: 15px; height: 15px; }
    .tile-ok { background: #1e6f50; color: #ffffff; }
    .tile-warn { background: #f0a63a; color: #1c1203; }
    .tile-error { background: #b3261e; color: #ffffff; }
    .body { min-width: 0; flex: 1 1 auto; }
    .top { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; }
    .title { flex: 1 1 auto; font-size: 13px; font-weight: 700; letter-spacing: -0.005em; line-height: 1.35; color: #121812; }
    .brand { flex: none; font-family: ui-monospace, "Cascadia Mono", "Segoe UI Mono", Consolas, monospace; font-size: 10px; font-weight: 600; letter-spacing: 0.01em; color: #59645b; }
    .detail { margin: 2px 0 0; font-size: 12px; line-height: 1.45; color: #59645b; }
    .next { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; margin: 6px 0 0; font-size: 12px; line-height: 1.4; color: #121812; }
    kbd { display: inline-block; padding: 1px 5px; border: 1px solid #8d8877; border-bottom-width: 2px; border-radius: 5px; background: #fbf8f1; color: #121812; font-family: ui-monospace, "Cascadia Mono", "Segoe UI Mono", Consolas, monospace; font-size: 10.5px; font-weight: 600; line-height: 15px; white-space: nowrap; }
    .plus { color: #59645b; font-size: 11px; }
    .bar { position: absolute; left: 0; bottom: 0; height: 3px; width: 100%; background: #1e6f50; transform-origin: left center; animation: cf-drain var(--cf-ms, 2600ms) linear forwards; }
    .card.is-warn .bar { background: #d9730d; }
    .card.is-error .bar { background: #b3261e; }
    @keyframes cf-rise { from { opacity: 0; transform: translateY(10px) scale(0.985); } }
    @keyframes cf-drain { to { transform: scaleX(0); } }
    :host(.leave) .card { opacity: 0; transform: translateY(6px); transition: opacity 0.16s ease, transform 0.16s ease; animation: none; }
    @media (prefers-color-scheme: dark) {
      .card { border-color: #22342b; background: #101a15; color: #edf2ea; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.45), 0 14px 36px -8px rgba(0, 0, 0, 0.65); }
      .tile-ok { background: #7fe3b8; color: #06150f; }
      .tile-warn { background: #f0a63a; color: #1c1203; }
      .tile-error { background: #ff9c91; color: #2a0805; }
      .title { color: #edf2ea; }
      .brand { color: #9aada0; }
      .detail { color: #9aada0; }
      .next { color: #edf2ea; }
      kbd { border-color: #4a5f52; background: #101a15; color: #edf2ea; }
      .plus { color: #9aada0; }
      .bar { background: #7fe3b8; }
      .card.is-warn .bar { background: #f0a63a; }
      .card.is-error .bar { background: #ff9c91; }
    }
    @media (prefers-reduced-motion: reduce) {
      .card { animation: none; }
      .bar { animation: none; display: none; }
      :host(.leave) .card { transition: opacity 0.12s ease; transform: none; }
    }
  `;

  const TOAST_ICONS = {
    ok:
      '<svg viewBox="0 0 16 16" aria-hidden="true">' +
      '<path d="M3.8 8.6l2.7 2.7 5.7-6.3" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>' +
      "</svg>",
    warn:
      '<svg viewBox="0 0 16 16" aria-hidden="true">' +
      '<path d="M8 3.8v4.8" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"/>' +
      '<circle cx="8" cy="11.8" r="1.15" fill="currentColor"/>' +
      "</svg>",
    error:
      '<svg viewBox="0 0 16 16" aria-hidden="true">' +
      '<path d="M8 3.8v4.8" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"/>' +
      '<circle cx="8" cy="11.8" r="1.15" fill="currentColor"/>' +
      "</svg>",
  };

  function plural(count, word) {
    return `${count} ${word}${count === 1 ? "" : "s"}`;
  }

  /** Overlay singkat: di halaman ini, pengguna tidak melihat popup. */
  function showToast({ kind = "ok", title, detail, shortcut = false, duration }) {
    // Satu kartu saja: suntikan berulang (shortcut/popup) menggantikan yang lama.
    document.querySelectorAll("codetoframe-toast").forEach((node) => node.remove());

    const ms = duration ?? (kind === "error" ? 4600 : 2600);
    const host = document.createElement("codetoframe-toast");
    host.setAttribute("role", kind === "error" ? "alert" : "status");
    host.setAttribute("aria-live", kind === "error" ? "assertive" : "polite");
    host.style.setProperty("--cf-ms", `${ms}ms`);

    const root = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = TOAST_STYLE;

    const card = document.createElement("div");
    card.className = `card is-${kind}`;

    const tile = document.createElement("span");
    tile.className = `tile tile-${kind}`;
    tile.innerHTML = TOAST_ICONS[kind];

    const body = document.createElement("div");
    body.className = "body";

    const top = document.createElement("div");
    top.className = "top";
    const titleEl = document.createElement("strong");
    titleEl.className = "title";
    titleEl.textContent = title;
    const brand = document.createElement("span");
    brand.className = "brand";
    brand.textContent = "CodeToFrame";
    top.append(titleEl, brand);
    body.append(top);

    if (detail) {
      const detailEl = document.createElement("p");
      detailEl.className = "detail";
      detailEl.textContent = detail;
      body.append(detailEl);
    }

    if (shortcut) {
      const next = document.createElement("p");
      next.className = "next";
      next.append("Press ");
      ["Ctrl", "V"].forEach((name, i) => {
        if (i > 0) {
          const plus = document.createElement("span");
          plus.className = "plus";
          plus.textContent = "+";
          next.append(plus);
        }
        const kbd = document.createElement("kbd");
        kbd.textContent = name;
        next.append(kbd);
      });
      next.append(" in Figma");
      body.append(next);
    }

    const bar = document.createElement("span");
    bar.className = "bar";
    bar.setAttribute("aria-hidden", "true");

    card.append(tile, body, bar);
    root.append(style, card);
    document.documentElement.appendChild(host);

    setTimeout(() => {
      host.classList.add("leave");
      setTimeout(() => host.remove(), 200);
    }, ms);
  }

  function report(result) {
    const parts = [plural(result.elements, "element")];
    if (result.fonts > 0) parts.push(plural(result.fonts, "page font"));
    if (result.imagesSkipped > 0) parts.push(`${plural(result.imagesSkipped, "image")} skipped`);

    if (result.truncated) {
      showToast({
        kind: "warn",
        title: "Page copied — capture truncated",
        detail: `${parts.join(" · ")} · the page exceeds 2000 elements or 48 levels`,
        shortcut: true,
        duration: 3600,
      });
      return;
    }
    showToast({
      kind: "ok",
      title: "Page copied to clipboard",
      detail: parts.join(" · "),
      shortcut: true,
    });
  }

  function reportError(e) {
    console.error("[CodeToFrame]", e);
    showToast({
      kind: "error",
      title: "Capture failed",
      detail: String(e?.message ?? e),
    });
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "codetoframe-ping") {
      sendResponse({ pong: true });
      return;
    }
    if (message?.type !== "capture") return;

    (async () => {
      try {
        const target = message.selectionOnly
          ? pickTarget(document.activeElement ?? document.body)
          : document.body;
        const result = await capture(target, message.name);
        report(result);
        sendResponse({ ok: true, ...result });
      } catch (e) {
        reportError(e);
        sendResponse({ ok: false, error: String(e?.message ?? e) });
      }
    })();

    // Keep the message channel open for the async reply.
    return true;
  });

  // Shortcut Ctrl+Shift+E ditangani satu pintu oleh chrome.commands di
  // background.js (yang juga menyuntikkan file ini). Tidak ada listener keydown
  // terpisah di sini supaya satu tombol tidak memicu dua capture berbarengan.

  NS.capture = capture;
  NS.pickTarget = pickTarget;
})();
