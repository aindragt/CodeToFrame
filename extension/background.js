// Service worker: jembatan antara popup/shortcut dan content script.

/** Kirim perintah capture ke tab aktif. */
async function captureActiveTab(options = {}) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) {
    throw new Error("tidak ada tab aktif");
  }
  if (isRestricted(tab.url)) {
    throw new Error("halaman ini tidak bisa diakses extension (chrome:// atau Web Store)");
  }

  const response = await chrome.tabs.sendMessage(tab.id, {
    type: "capture",
    ...options,
  });

  return { tab, response };
}

function isRestricted(url) {
  if (!url) return true;
  return (
    url.startsWith("chrome://") ||
    url.startsWith("chrome-extension://") ||
    url.startsWith("edge://") ||
    url.startsWith("about:") ||
    url.startsWith("https://chrome.google.com/webstore") ||
    url.startsWith("https://chromewebstore.google.com")
  );
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  // Test hook: lets the e2e harness drive a capture for a specific tab, which is
  // the same code path the popup takes for the active tab.
  if (message?.type === "capture-tab-for-test") {
    (async () => {
      try {
        const response = await chrome.tabs.sendMessage(message.tabId, {
          type: "capture",
          name: message.name,
        });
        sendResponse(response ?? { ok: false, error: "no response from page" });
      } catch (e) {
        sendResponse({ ok: false, error: String(e.message ?? e) });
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
  chrome.contextMenus.create({
    id: "codetoframe-page",
    title: "CodeToFrame: capture this page",
    contexts: ["page"],
  });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== "codetoframe-page" || !tab?.id) return;
  try {
    await chrome.tabs.sendMessage(tab.id, { type: "capture" });
  } catch (e) {
    console.error("[CodeToFrame]", e);
  }
});
