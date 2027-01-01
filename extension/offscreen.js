// Offscreen document: writes the Figma clipboard payload with
// document.execCommand("copy").
//
// navigator.clipboard.write in the page's content script needs the page
// document to be focused, and the action popup takes that focus away. This
// document has the extension's clipboardWrite permission and writes through a
// copy event, which needs neither focus nor a user gesture. The service worker
// cannot do it itself: its navigator.clipboard.write does not accept text/html.

let pending = null;

document.addEventListener("copy", (event) => {
  if (!pending) return;
  event.clipboardData.setData("text/html", pending.html);
  event.clipboardData.setData("text/plain", pending.plainText);
  event.preventDefault();
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.target !== "offscreen" || message.type !== "copy-html") return;
  try {
    pending = { html: message.html, plainText: message.plainText };
    const ok = document.execCommand("copy");
    sendResponse(ok ? { ok: true } : { ok: false, error: "document.execCommand('copy') returned false" });
  } catch (e) {
    sendResponse({ ok: false, error: String(e?.message ?? e) });
  } finally {
    pending = null;
  }
});
