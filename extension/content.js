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
   * navigator.clipboard.write butuh dokumen yang sedang fokus. Kalau gagal karena
   * itu, laporkan pesan yang bisa ditindaklanjuti, bukan error mentah.
   */
  async function copyHtml(html, plainText) {
    const item = new ClipboardItem({
      "text/html": new Blob([html], { type: "text/html" }),
      "text/plain": new Blob([plainText], { type: "text/plain" }),
    });

    try {
      await navigator.clipboard.write([item]);
    } catch (e) {
      if (e && e.name === "NotAllowedError") {
        throw new Error(
          "clipboard ditolak: klik halaman ini dulu, lalu tekan shortcut lagi"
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

  /** Overlay singkat: di halaman ini, pengguna tidak melihat popup. */
  function toast(message, kind = "ok") {
    const host = document.createElement("div");
    host.style.cssText = `
      position: fixed; z-index: 2147483647; left: 50%; bottom: 28px;
      transform: translateX(-50%); pointer-events: none;
      font: 500 13px/1.4 system-ui, -apple-system, Segoe UI, sans-serif;
      color: #fff; background: ${kind === "error" ? "#b3261e" : "#1e6f50"};
      padding: 10px 16px; border-radius: 10px; box-shadow: 0 6px 20px rgba(0,0,0,.28);
      opacity: 0; transition: opacity .16s ease; max-width: 70vw;
    `;
    host.textContent = message;
    document.documentElement.appendChild(host);
    requestAnimationFrame(() => {
      host.style.opacity = "1";
    });
    setTimeout(() => {
      host.style.opacity = "0";
      setTimeout(() => host.remove(), 220);
    }, kind === "error" ? 4200 : 1700);
  }

  function report(result) {
    const skipped =
      result.imagesSkipped > 0 ? ` (${result.imagesSkipped} gambar dilewati)` : "";
    const fonts = result.fonts > 0 ? `, ${result.fonts} font halaman` : "";
    toast(`CodeToFrame: ${result.elements} elemen${fonts} siap${skipped} - tekan Ctrl+V di Figma`);
  }

  function reportError(e) {
    console.error("[CodeToFrame]", e);
    toast(String(e?.message ?? e), "error");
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
