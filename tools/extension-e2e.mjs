// Uji pipeline extension CodeToFrame di Chrome sungguhan, lalu paste ke Figma.
//
// Apa yang diuji (dan apa yang tidak), supaya hasilnya tidak menyesatkan:
//
// DIUJI
//   - dom-to-scene.js mengubah DOM + computed style jadi scene JSON
//   - wasm.js memanggil codeframe_core.wasm dan menghasilkan payload
//   - content.js merakit fragment dan menulisnya lewat navigator.clipboard
//   - Figma menerima hasilnya sebagai layer sungguhan
//
// TIDAK DIUJI di sini
//   - injeksi on-demand manifest (activeTab + chrome.scripting) lewat shortcut
//     Ctrl+Shift+E atau tombol popup. Skrip ini menginjeksi content script secara
//     manual dengan shim chrome.runtime agar fokus pada pipeline DOM -> WASM ->
//     clipboard -> paste Figma. Jalur extension asli (manifest, izin, popup,
//     shortcut, tanpa auto-inject) diuji oleh tools/extension-manifest-e2e.mjs.
//
// Semua file diambil dari folder extension/ apa adanya, bukan salinan.
//
// Pakai: node tools/extension-e2e.mjs [--paste]

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";

const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const CDP_PORT = 9334;
const HTTP_PORT = 8792;
const EXT_DIR = path.resolve("extension");

const args = process.argv.slice(2);
const wantPaste = args.includes("--paste");

const SCRIPTS = ["wasm.js", "dom-to-scene.js", "content.js"];
const WASM = "codeframe_core.wasm";

for (const required of [...SCRIPTS, WASM]) {
  if (!fs.existsSync(path.join(EXT_DIR, required))) {
    console.error("missing extension/" + required + " — run tools/build-extension.mjs");
    process.exit(1);
  }
}

// --- halaman uji -------------------------------------------------------------
//
// Ini halaman yang "di-copy": struktur nyata dengan kartu, judul, paragraf, dan
// badge. Bukan fixture sintetis, supaya hasilnya mencerminkan pemakaian asli.

const PAGE = `<!doctype html>
<html><head><meta charset="utf-8"><title>CodeToFrame test page</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; font: 16px/1.5 system-ui, sans-serif; background: #f4f4f7; }
  .card {
    width: 420px; margin: 32px; padding: 24px; background: #ffffff;
    border-radius: 16px;
  }
  .title { font-size: 28px; font-weight: 700; color: #14161a; margin: 0 0 8px; }
  .body { font-size: 15px; color: #4a4d55; margin: 0 0 16px; }
  .badge {
    display: inline-block; padding: 8px 14px; background: #1e6f50;
    border-radius: 999px; color: #ffffff; font-size: 13px; font-weight: 600;
  }
</style></head>
<body>
  <div class="card" id="card" data-name="Test Card">
    <h1 class="title">CodeToFrame</h1>
    <p class="body">Paste this card into Figma as real layers, then move every word and shape around the canvas yourself.</p>
    <span class="badge">Extension</span>
  </div>
</body></html>`;

const server = http.createServer((req, res) => {
  const url = (req.url ?? "/").split("?")[0];

  if (url === "/") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(PAGE);
    return;
  }

  const name = url.replace(/^\//, "");
  if (SCRIPTS.includes(name)) {
    res.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
    res.end(fs.readFileSync(path.join(EXT_DIR, name)));
    return;
  }
  if (name === WASM) {
    res.writeHead(200, { "content-type": "application/wasm" });
    res.end(fs.readFileSync(path.join(EXT_DIR, WASM)));
    return;
  }

  res.writeHead(404);
  res.end("not found");
});

const userDataDir = fs.mkdtempSync(
  "C:\\Users\\Indra Galih\\AppData\\Local\\Temp\\opencode\\ext-"
);

let chrome = null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function cleanup(code) {
  if (chrome?.pid) {
    try {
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

async function waitFor(fn, label, tries = 80, gap = 250) {
  for (let i = 0; i < tries; i++) {
    const value = await fn().catch(() => null);
    if (value) return value;
    await sleep(gap);
  }
  throw new Error("timed out waiting for " + label);
}

class Cdp {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.ready = new Promise((res, rej) => {
      this.ws.onopen = res;
      this.ws.onerror = rej;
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
          reject(new Error("timeout: " + method));
        }
      }, 40000);
    });
  }
  async eval(expression) {
    const result = await this.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails) {
      throw new Error(
        result.exceptionDetails.exception?.description ??
          JSON.stringify(result.exceptionDetails)
      );
    }
    return result.result.value;
  }
  close() {
    try {
      this.ws.close();
    } catch {}
  }
}

async function main() {
  await new Promise((r) => server.listen(HTTP_PORT, "127.0.0.1", r));
  const pageUrl = `http://127.0.0.1:${HTTP_PORT}/`;
  console.log("test page      :", pageUrl);
  console.log("scripts        :", SCRIPTS.join(", "), "+", WASM, "(from extension/)");

  chrome = spawn(
    CHROME,
    [
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${userDataDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      pageUrl,
    ],
    { stdio: "ignore" }
  );

  const version = await waitFor(async () => {
    const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`);
    return res.ok ? res.json() : null;
  }, "CDP");
  console.log("browser        :", version.Browser);

  const pageTarget = await waitFor(async () => {
    const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
    return list.find((t) => t.type === "page");
  }, "page target");

  const cdp = new Cdp(pageTarget.webSocketDebuggerUrl);
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Page.navigate", { url: pageUrl });
  await sleep(1200);
  await cdp.send("Page.bringToFront");
  await sleep(400);

  // A content script runs in an isolated world where chrome.runtime exists. The
  // shim supplies only that surface, then the real files are installed verbatim.
  await cdp.eval(`(() => {
    window.chrome = window.chrome || {};
    window.chrome.runtime = window.chrome.runtime || {
      getURL: (p) => new URL(p, ${JSON.stringify(pageUrl)}).href,
      onMessage: { addListener() {} },
    };
    return 'ok';
  })()`);

  for (const name of SCRIPTS) {
    const source = fs.readFileSync(path.join(EXT_DIR, name), "utf8");
    await cdp.eval(`(() => { ${source}\n; return ${JSON.stringify(name)}; })()`);
  }

  const installed = JSON.parse(
    await cdp.eval(`JSON.stringify({
      capture: typeof window.CodeToFrame?.capture,
      scene: typeof window.CodeToFrame?.sceneFromElement,
      engine: typeof window.CodeToFrame?.loadEngine,
    })`)
  );
  console.log("installed      :", JSON.stringify(installed));
  if (installed.capture !== "function") {
    throw new Error("content script did not install");
  }

  // What the scene looks like. Saved so the conversion can be reviewed without
  // re-running the browser.
  const sceneJson = await cdp.eval(`(() => {
    const { scene, stats } = window.CodeToFrame.sceneFromElement(
      document.getElementById('card'), { name: 'Test Card' }
    );
    return JSON.stringify({ scene, stats });
  })()`);
  const { scene, stats } = JSON.parse(sceneJson);
  fs.writeFileSync(
    "spikes/clipboard-dump/rust/extension-scene.json",
    JSON.stringify(scene, null, 2)
  );
  console.log("scene stats    :", JSON.stringify(stats));
  console.log("scene saved    : spikes/clipboard-dump/rust/extension-scene.json");

  // The real capture path.
  const captured = JSON.parse(
    await cdp.eval(`(async () => {
      const res = await window.CodeToFrame.capture(
        document.getElementById('card'), 'Test Card'
      );
      return JSON.stringify(res);
    })()`)
  );
  console.log("capture        :", JSON.stringify(captured));
  if (!captured.elements) throw new Error("capture produced no elements");

  // Ground truth: what actually landed on the Windows clipboard.
  const clipOut = execFileSync(
    "powershell",
    [
      "-STA",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      "tools\\read-clipboard.ps1",
      "-Out",
      "spikes\\clipboard-dump\\rust\\extension-clipboard.html",
    ],
    { encoding: "utf8" }
  );
  console.log();
  console.log(clipOut.trim());

  const saved = fs.readFileSync(
    "spikes/clipboard-dump/rust/extension-clipboard.html",
    "utf8"
  );
  const rawMarker = saved.includes("<!--(figma)");
  const escapedMarker = saved.includes("&lt;!--(figma");
  console.log();
  console.log(
    "clipboard      :",
    rawMarker
      ? "raw marker"
      : escapedMarker
      ? "escaped marker (Figma parses it back)"
      : "MARKER ABSENT"
  );
  if (!rawMarker && !escapedMarker) {
    throw new Error("payload marker missing from the clipboard entirely");
  }

  if (wantPaste) {
    cdp.close();
    console.log();
    console.log("paste ke Figma (clipboard dari Chrome, tidak disentuh)…");
    let ok = false;
    try {
      const out = execFileSync(
        "powershell",
        [
          "-STA",
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          "tools\\figma-paste-only.ps1",
          "-Tag",
          "extension",
        ],
        { encoding: "utf8" }
      );
      console.log(out);
      ok = /PASS=True/.test(out);
    } catch (e) {
      console.log("paste trial error:", e.message);
    }
    console.log("VERDICT        :", ok ? "PASS" : "FAIL");
    cleanup(ok ? 0 : 1);
  }

  console.log();
  console.log("clipboard siap. Paste manual dengan:");
  console.log(
    "  powershell -STA -ExecutionPolicy Bypass -File tools\\figma-paste-only.ps1 -Tag extension"
  );
  cdp.close();
  cleanup(0);
}

main().catch((e) => {
  console.error("FAILED:", e.message);
  cleanup(1);
});
