// Service worker: injeksi content script saat diminta, lalu minta capture.
//
// Ekstensi tidak memasang content script di <all_urls>. Skrip baru disuntik ke
// satu tab setelah pengguna memanggil capture lewat popup, shortcut Ctrl+Shift+E,
// atau menu konteks — memanfaatkan izin activeTab.

/** Apakah content script sudah aktif di tab ini? */
async function isInjected(tabId) {
  try {
    const res = await chrome.tabs.sendMessage(tabId, {
      type: "codetoframe-ping",
    });
    return res?.pong === true;
  } catch {
    return false;
  }
}

/** Suntikkan wasm.js, dom-to-scene.js, dan content.js kalau belum ada. */
async function ensureInjected(tabId) {
  if (await isInjected(tabId)) return;
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ["wasm.js", "dom-to-scene.js", "content.js"],
  });
}

/** Jalankan capture di tab tertentu (sudah dijamin terinjeksi). */
async function captureInTab(tabId, options = {}) {
  await ensureInjected(tabId);
  return chrome.tabs.sendMessage(tabId, { type: "capture", ...options });
}

/** Kirim perintah capture ke tab aktif. */
async function captureActiveTab(options = {}) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) {
    throw new Error("no active tab");
  }
  if (isRestricted(tab.url)) {
    throw new Error("this page can't be accessed by the extension (chrome:// or the Web Store)");
  }
  const response = await captureInTab(tab.id, options);
  return { tab, response };
}

function isRestricted(url) {
  // Kalau URL tidak terlihat (belum ada grant activeTab), biarkan chrome.scripting
  // yang menolak halaman terlarang dengan pesannya sendiri.
  if (!url) return false;
  return (
    url.startsWith("chrome://") ||
    url.startsWith("chrome-extension://") ||
    url.startsWith("devtools://") ||
    url.startsWith("edge://") ||
    url.startsWith("about:") ||
    url.startsWith("https://chrome.google.com/webstore") ||
    url.startsWith("https://chromewebstore.google.com")
  );
}

// ---------- Clipboard ----------
//
// Payload ditulis dari offscreen document, bukan dari content script:
// navigator.clipboard.write di content script butuh dokumen halaman sedang
// fokus, dan popup aksi merebut fokus itu (capture dari popup gagal dengan
// "Clipboard was blocked" sampai pengguna mengklik halamannya). Offscreen
// document memakai izin clipboardWrite ekstensi dan menulis lewat
// document.execCommand("copy"), yang tidak butuh fokus maupun gesture.

const OFFSCREEN_URL = "offscreen.html";
let creatingOffscreen = null;

async function ensureOffscreen() {
  if (!creatingOffscreen) {
    creatingOffscreen = chrome.offscreen
      .createDocument({
        url: OFFSCREEN_URL,
        reasons: ["CLIPBOARD"],
        justification: "Write the Figma clipboard payload while the page is not focused.",
      })
      .catch((e) => {
        // Satu ekstensi hanya boleh punya satu offscreen document; kalau sudah
        // terbuka, createDocument menolak dan dokumen lama yang dipakai.
        if (!/single offscreen document/i.test(String(e?.message ?? e))) throw e;
      })
      .finally(() => {
        creatingOffscreen = null;
      });
  }
  await creatingOffscreen;
}

async function writeClipboard(html, plainText) {
  await ensureOffscreen();
  const res = await chrome.runtime.sendMessage({
    target: "offscreen",
    type: "copy-html",
    html,
    plainText,
  });
  if (!res?.ok) {
    throw new Error(res?.error ?? "the offscreen clipboard writer did not reply");
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.target === "offscreen") return; // dijawab oleh offscreen.js
  if (message?.type === "copy-html") {
    (async () => {
      try {
        await writeClipboard(message.html, message.plainText);
        sendResponse({ ok: true });
      } catch (e) {
        sendResponse({ ok: false, error: String(e?.message ?? e) });
      }
    })();
    return true;
  }
  if (message?.type !== "capture-request") return;
  (async () => {
    try {
      const { response } = await captureActiveTab(message.options ?? {});
      sendResponse(response);
    } catch (e) {
      sendResponse({ ok: false, error: String(e.message ?? e) });
    }
  })();
  return true;
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== "capture-page") return;
  try {
    await captureActiveTab({});
  } catch (e) {
    console.error("[CodeToFrame]", e);
  }
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "codetoframe-page",
      title: "CodeToFrame: capture this page",
      contexts: ["page"],
    });
  });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== "codetoframe-page" || !tab?.id) return;
  try {
    await captureInTab(tab.id, {});
  } catch (e) {
    console.error("[CodeToFrame]", e);
  }
});
