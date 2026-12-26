// Uji jalur yang benar-benar dipakai extension: halaman web (secure context),
// navigator.clipboard.write dengan text/html, lalu paste ke Figma.
//
// about:blank tidak punya akses clipboard, dan execCommand('copy') kehilangan
// tipe text/html. Jalur yang dipakai extension adalah:
//
//   navigator.clipboard.write([new ClipboardItem({ 'text/html': blob })])
//
// dan itu butuh secure context, yaitu http://127.0.0.1 atau https.
//
// Pakai: node tools/chrome-clipboard-test.mjs <payload.html> [--paste]

import fs from "node:fs";
import http from "node:http";
import { spawn, execSync } from "node:child_process";

const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const CDP_PORT = 9333;
const HTTP_PORT = 8791;

const args = process.argv.slice(2);
const payloadPath = args[0];
if (!payloadPath) {
  console.error("usage: node tools/chrome-clipboard-test.mjs <payload.html> [--paste]");
  process.exit(1);
}
const wantPaste = args.includes("--paste");

const payload = fs.readFileSync(payloadPath, "utf8");
console.log("payload        :", payloadPath);
console.log("payload chars  :", payload.length);
console.log(
  "payload is     :",
  payload.trimStart().startsWith("Version:0.9")
    ? "full CF_HTML document"
    : "fragment (Chrome adds the CF_HTML header itself)"
);

// --- halaman uji -------------------------------------------------------------
//
// Payload dikirim ke halaman lewat fetch, bukan ditanam di HTML, supaya
// tidak ada escaping yang mengubah byte.

const PAGE = `<!doctype html>
<meta charset="utf-8">
<title>CodeToFrame clipboard test</title>
<pre id="log"></pre>
<script>
const log = (...a) => {
  document.getElementById('log').textContent += a.join(' ') + '\\n';
};
window.__result = null;
window.runCopy = async () => {
  try {
    const res = await fetch('/payload');
    const html = await res.text();
    log('payload fetched:', html.length, 'chars');

    const item = new ClipboardItem({
      'text/html': new Blob([html], { type: 'text/html' }),
      'text/plain': new Blob(['CodeToFrame'], { type: 'text/plain' }),
    });
    await navigator.clipboard.write([item]);
    log('clipboard.write: ok');

    // Baca ulang untuk melihat apa yang benar-benar tersimpan.
    const items = await navigator.clipboard.read();
    const types = [];
    let readBack = null;
    for (const it of items) {
      types.push(...it.types);
      if (it.types.includes('text/html')) {
        readBack = await (await it.getType('text/html')).text();
      }
    }
    window.__result = {
      ok: true,
      types,
      length: readBack ? readBack.length : 0,
      hasMarker: readBack ? readBack.includes('<!--(figma)') : false,
      identical: readBack === html,
      html: readBack,
    };
    log('types:', types.join(', '));
    log('read back:', window.__result.length, 'chars, marker:',
        window.__result.hasMarker, 'identical:', window.__result.identical);
    return JSON.stringify(window.__result);
  } catch (e) {
    window.__result = { ok: false, error: String(e) };
    log('ERROR:', String(e));
    return JSON.stringify(window.__result);
  }
};
</script>`;

const server = http.createServer((req, res) => {
  if (req.url === "/payload") {
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
    res.end(payload);
    return;
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(PAGE);
});

const userDataDir = fs.mkdtempSync(
  "C:\\Users\\Indra Galih\\AppData\\Local\\Temp\\opencode\\cdp-"
);

let chrome = null;

function cleanup(code) {
  if (chrome && chrome.pid) {
    try {
      // Only ever stop the browser we started, by PID.
      process.kill(chrome.pid);
    } catch {}
  }
  try {
    server.close();
  } catch {}
  try {
    fs.rmSync(userDataDir, { recursive: true, force: true });
  } catch {}
  process.exit(code);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForCdp() {
  for (let i = 0; i < 80; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`);
      if (res.ok) return await res.json();
    } catch {
      // not up yet
    }
    await sleep(250);
  }
  throw new Error("CDP did not come up");
}

class Cdp {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.onopen = resolve;
      this.ws.onerror = reject;
    });
    this.ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    };
  }
  async send(method, params = {}) {
    await this.ready;
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`timeout: ${method}`));
        }
      }, 30000);
    });
  }
  close() {
    try {
      this.ws.close();
    } catch {}
  }
}

async function main() {
  await new Promise((r) => server.listen(HTTP_PORT, "127.0.0.1", r));
  console.log("http server    : http://127.0.0.1:" + HTTP_PORT);

  chrome = spawn(
    CHROME,
    [
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${userDataDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      `http://127.0.0.1:${HTTP_PORT}/`,
    ],
    { stdio: "ignore" }
  );

  const version = await waitForCdp();
  console.log("browser        :", version.Browser);

  const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
  // Chrome may still be on about:blank when we look. Take any page target and
  // navigate it ourselves instead of waiting for the launch URL to land.
  const page = targets.find((t) => t.type === "page");
  if (!page) {
    console.log("targets:", JSON.stringify(targets.map((t) => t.type + " " + t.url)));
    throw new Error("no page target");
  }

  const cdp = new Cdp(page.webSocketDebuggerUrl);
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Page.navigate", { url: `http://127.0.0.1:${HTTP_PORT}/` });

  // Grant clipboard access for the test origin. An extension gets this from its
  // manifest instead; here we grant it explicitly so the test is honest about
  // what the extension's permission buys.
  await cdp.send("Browser.grantPermissions", {
    origin: `http://127.0.0.1:${HTTP_PORT}`,
    permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"],
  });

  await sleep(900);
  // clipboard.write only works while the document has focus. An extension gets
  // that for free: the user just pressed the shortcut in the page they are
  // looking at. Here we have to bring the window forward ourselves.
  await cdp.send("Page.bringToFront");
  await sleep(500);

  const run = await cdp.send("Runtime.evaluate", {
    expression: "window.runCopy()",
    returnByValue: true,
    awaitPromise: true,
  });

  let result;
  try {
    result = JSON.parse(run.result.value);
  } catch {
    result = { ok: false, error: "unparseable: " + run.result.value };
  }

  console.log();
  if (!result.ok) {
    console.log("RESULT         : FAILED");
    console.log("error          :", result.error);
    cdp.close();
    cleanup(1);
  }

  console.log("RESULT         : clipboard written");
  console.log("types          :", result.types.join(", "));
  console.log("read back      :", result.length, "chars");
  console.log("payload marker :", result.hasMarker ? "PRESENT" : "MISSING");
  console.log("byte identical :", result.identical);

  if (result.html) {
    fs.writeFileSync("spikes/clipboard-dump/rust/chrome-clipboard.html", result.html);
    console.log("saved          : spikes/clipboard-dump/rust/chrome-clipboard.html");
  }

  if (!result.hasMarker) {
    console.log();
    console.log(
      "Catatan: marker hilang dari READ-BACK Chrome (atribut di-escape). Itu"
    );
    console.log(
      "belum tentu berarti angka; yang menentukan adalah isi clipboard Windows"
    );
    console.log("dan apakah Figma menerimanya saat Ctrl+V.");
  }

  // Always try the paste when asked: the read-back view is sanitized by Chrome,
  // so it cannot decide the outcome. The paste test reads the clipboard back
  // through Win32 and pastes exactly what Figma would see.
  if (wantPaste) {
    cdp.close();
    console.log();
    console.log("paste ke Figma (clipboard dari Chrome, tidak disentuh)...");
    let pasteOk = false;
    try {
      const out = execSync(
        `powershell -STA -ExecutionPolicy Bypass -File tools\\figma-paste-only.ps1 -Tag chrome-cdp`,
        { encoding: "utf8" }
      );
      console.log(out);
      pasteOk = /PASS=True/.test(out);
    } catch (e) {
      console.log("paste trial error:", e.message);
    }
    console.log();
    console.log("VERDICT        :", pasteOk ? "PASS" : "FAIL");
    cleanup(pasteOk ? 0 : 1);
  }

  console.log();
  console.log("Chrome dibiarkan terbuka. Paste manual dengan:");
  console.log("  powershell -STA -ExecutionPolicy Bypass -File tools\\figma-paste-only.ps1 -Tag chrome");
  console.log("Ctrl+C untuk berhenti.");
  await new Promise(() => {});
}

main().catch((e) => {
  console.error("FAILED:", e.message);
  cleanup(1);
});
