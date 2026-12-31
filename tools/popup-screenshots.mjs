// Drives the real unpacked extension in Chrome to (re)build the popup proof
// images and measure the popup: docs/assets/popup.png (light success),
// docs/assets/popup-dark.png (dark success), docs/assets/popup-states.png
// (idle / capturing / success / truncated / error, light and dark),
// docs/assets/toast.png and docs/assets/toast-dark.png (in-page toast).
//
// States come from real captures of a local fixture (shortcut Ctrl+Shift+E and
// the popup button); the capturing state is held open with a pending
// chrome.runtime.sendMessage. Checks contrast (>= 4.5 : 1 for every visible
// text node) and horizontal overflow at 360 px; every state must also fit the
// 600 px height cap of a real Chrome action popup, which is opened through
// chrome.action.openPopup() and measured (it must be 360 px wide).
//
// Usage: node tools/popup-screenshots.mjs [--chromium <path>] [--out <dir>]

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import os from "node:os";
import { spawn, execFileSync } from "node:child_process";
import zlib from "node:zlib";

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const CHROME =
  arg("--chromium") ||
  process.env.CODEFRAME_CHROME ||
  process.env.CHROME_PATH ||
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const OUT_DIR = path.resolve(arg("--out", "docs/assets"));
const CDP_PORT = 9336;
const HTTP_PORT = 8795;

if (!fs.existsSync(CHROME)) {
  console.error("chrome not found:", CHROME);
  process.exit(1);
}
const EXT_DIR = path.resolve("extension");
for (const f of ["manifest.json", "content.js", "codeframe_core.wasm"]) {
  if (!fs.existsSync(path.join(EXT_DIR, f))) {
    console.error("missing extension/" + f + " - run node tools/build-extension.mjs first");
    process.exit(1);
  }
}

// ---------- fixture ----------

function crc32(buf) {
  let crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    let c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function makePng(w, h, pixel) {
  const stride = w * 3 + 1;
  const raw = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b] = pixel(x, y);
      const o = y * stride + 1 + x * 3;
      raw[o] = r;
      raw[o + 1] = g;
      raw[o + 2] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlib.deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}
const SWATCH_PNG = makePng(32, 20, (x, y) =>
  x < 16
    ? y < 10 ? [230, 60, 60] : [245, 200, 60]
    : y < 10 ? [40, 110, 220] : [40, 160, 90]
);
const BADGE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">' +
  '<rect width="24" height="24" fill="#1e6f50"/><rect x="5" y="5" width="14" height="14" fill="#f0a63a"/></svg>';

const PAGE = `<!doctype html>
<html><head><meta charset="utf-8"><title>CodeToFrame popup fixture</title>
<style>
  @font-face { font-family: "Fixture Sans"; src: url("/fonts/fixture-sans.woff2") format("woff2"); font-weight: 200 900; font-style: normal; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 32px; font-family: system-ui, sans-serif; background: #f4f4f7; color: #14161a; }
  .card { width: 440px; padding: 24px; background: #ffffff; border: 2px solid #d64545; border-radius: 14px; box-shadow: 0 10px 30px -5px rgba(20, 22, 26, 0.3); }
  h1 { margin: 0 0 8px; font-size: 28px; font-weight: 700; }
  p { margin: 0 0 14px; font-size: 15px; line-height: 1.5; color: #4a4d55; }
  .webfont { font-family: "Fixture Sans", sans-serif; font-weight: 700; font-size: 22px; margin: 0 0 14px; color: #14161a; }
  .badge { display: inline-block; padding: 6px 12px; border-radius: 999px; background: #1e6f50; color: #fff; font-size: 13px; font-weight: 600; }
  .bar { width: 100%; height: 36px; margin-top: 14px; border-radius: 8px; background-color: #102030; background-image: linear-gradient(135deg, #1e6f50 0%, #d9730d 100%); }
  img { display: block; width: 120px; height: auto; margin-top: 14px; border-radius: 6px; }
</style></head>
<body>
  <div class="card">
    <h1>Release fixture</h1>
    <p>Plain text with <b>bold words</b> and a <a href="/other">link</a> kept together.</p>
    <p class="webfont">AVToea.</p>
    <span class="badge">Beta</span>
    <div class="bar"></div>
    <img src="/swatch.png" alt="Swatch">
  </div>
</body></html>`;

const BIG_PAGE = `<!doctype html>
<html><head><meta charset="utf-8"><title>CodeToFrame big fixture</title>
<style> body { margin: 0; padding: 32px; font: 16px/1.5 system-ui, sans-serif; background: #fff; } .tiles { display: flex; flex-wrap: wrap; gap: 2px; width: 1200px; } .tiles div { width: 10px; height: 10px; background: #1e6f50; } </style></head>
<body><h1>Big fixture</h1><p>Over the element cap on purpose.</p><div class="tiles">${'<div></div>'.repeat(2150)}</div></body></html>`;

const sheetImages = new Map();
const server = http.createServer((req, res) => {
  const url = (req.url ?? "/").split("?")[0];
  if (url === "/") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(PAGE);
    return;
  }
  if (url === "/big") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(BIG_PAGE);
    return;
  }
  if (url === "/swatch.png") {
    res.writeHead(200, { "content-type": "image/png" });
    res.end(SWATCH_PNG);
    return;
  }
  if (url === "/badge.svg") {
    res.writeHead(200, { "content-type": "image/svg+xml" });
    res.end(BADGE_SVG);
    return;
  }
  if (url === "/fonts/fixture-sans.woff2") {
    res.writeHead(200, { "content-type": "font/woff2" });
    res.end(fs.readFileSync(path.resolve("crates/core/assets/fonts/SourceSans3-Variable-subset.woff2")));
    return;
  }
  if (url === "/sheet") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(sheetHtml());
    return;
  }
  res.writeHead(404);
  res.end("not found");
});

function sheetHtml() {
  const cols = [
    ["idle", "Idle"],
    ["busy", "Capturing"],
    ["success", "Copied"],
    ["truncated", "Truncated"],
    ["error", "Error"],
  ];
  const cell = (state, theme) => {
    const b64 = sheetImages.get(`${state}-${theme}`);
    return `<figure><img src="data:image/png;base64,${b64}" alt="${state} ${theme}"></figure>`;
  };
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    * { box-sizing: border-box; }
    body { margin: 0; padding: 30px 34px 36px; background: #e9e6dc; color: #121812; font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
    table { border-collapse: separate; border-spacing: 0; }
    th { padding: 0 0 12px; font-size: 13px; font-weight: 700; text-align: left; }
    th.row { width: 56px; vertical-align: middle; padding: 0 14px 24px 0; font-size: 12px; }
    td { padding: 0 22px 24px 0; vertical-align: top; }
    figure { margin: 0; width: 360px; border-radius: 10px; overflow: hidden; border: 1px solid #cdc6b4; box-shadow: 0 2px 4px rgba(15,22,17,.08), 0 14px 30px -10px rgba(15,22,17,.28); background: #fff; }
    figure img { display: block; width: 360px; height: auto; }
  </style></head><body><table>
    <tr><th></th>${cols.map(([, label]) => `<th>${label}</th>`).join("")}</tr>
    <tr><th class="row">Light</th>${cols.map(([s]) => `<td>${cell(s, "light")}</td>`).join("")}</tr>
    <tr><th class="row">Dark</th>${cols.map(([s]) => `<td>${cell(s, "dark")}</td>`).join("")}</tr>
  </table></body></html>`;
}

// ---------- chrome + CDP helpers ----------

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ctfc-popup-prof-"));
let chrome = null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function cleanup(code) {
  if (chrome?.pid) {
    try { execFileSync("taskkill", ["/PID", String(chrome.pid), "/T", "/F"], { stdio: "ignore" }); } catch {}
  }
  try { server.close(); } catch {}
  setTimeout(() => {
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
    process.exit(code);
  }, 800);
}

async function waitFor(fn, label, tries = 120, gap = 250) {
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
      }, 30000);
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
        result.exceptionDetails.exception?.description ?? JSON.stringify(result.exceptionDetails)
      );
    }
    return result.result.value;
  }
  close() {
    try { this.ws.close(); } catch {}
  }
}

function focusChromeWindowAndSendShortcut(chromePid, profileDir) {
  const ps1 = path.join(os.tmpdir(), `ctfc-popup-key-${Date.now()}.ps1`);
  const safeProfile = profileDir.replace(/'/g, "''");
  const script = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class WK {
    [DllImport("user32.dll", SetLastError=true)] public static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool attach);
    [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, IntPtr extra);
}
"@
$h = [IntPtr]::Zero
$procs = Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -like '*${safeProfile}*' }
foreach ($p in $procs) {
    $gp = Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue
    if ($gp -and $gp.MainWindowHandle -ne 0) { $h = $gp.MainWindowHandle }
}
if ($h -eq [IntPtr]::Zero) { throw "main Chrome window not found for test profile" }
$curTid = [WK]::GetCurrentThreadId()
$pidDummy = 0
$ok = $false
for ($attempt = 0; $attempt -lt 6 -and -not $ok; $attempt++) {
    $fg = [WK]::GetForegroundWindow()
    $fgTid = [WK]::GetWindowThreadProcessId($fg, [ref]$pidDummy)
    $tgTid = [WK]::GetWindowThreadProcessId($h, [ref]$pidDummy)
    [void][WK]::AttachThreadInput($curTid, $fgTid, $true)
    [void][WK]::AttachThreadInput($curTid, $tgTid, $true)
    [void][WK]::SetForegroundWindow($h)
    Start-Sleep -Milliseconds 450
    $ok = ([WK]::GetForegroundWindow() -eq $h)
    [void][WK]::AttachThreadInput($curTid, $fgTid, $false)
    [void][WK]::AttachThreadInput($curTid, $tgTid, $false)
    if (-not $ok) { Start-Sleep -Milliseconds 400 }
}
if (-not $ok) { throw "Chrome window still not foreground after retries" }
[WK]::keybd_event(0x11, 0x1D, 0, [IntPtr]::Zero)
Start-Sleep -Milliseconds 60
[WK]::keybd_event(0x10, 0x2A, 0, [IntPtr]::Zero)
Start-Sleep -Milliseconds 60
[WK]::keybd_event(0x45, 0x12, 0, [IntPtr]::Zero)
Start-Sleep -Milliseconds 80
[WK]::keybd_event(0x45, 0x12, 2, [IntPtr]::Zero)
[WK]::keybd_event(0x10, 0x2A, 2, [IntPtr]::Zero)
[WK]::keybd_event(0x11, 0x1D, 2, [IntPtr]::Zero)
`;
  fs.writeFileSync(ps1, script, "ascii");
  try {
    execFileSync("powershell", ["-ExecutionPolicy", "Bypass", "-File", ps1], { stdio: "pipe" });
  } finally {
    try { fs.rmSync(ps1, { force: true }); } catch {}
  }
}

async function setScheme(cdp, scheme) {
  await cdp.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-color-scheme", value: scheme }],
  });
}
async function setMetrics(cdp, width, height, scale) {
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: scale,
    mobile: false,
  });
}

async function shotPng(cdp, file, clip) {
  if (clip) await setMetrics(cdp, Math.ceil(clip.width), Math.ceil(clip.height), 2);
  const res = await cdp.send("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: true,
    ...(clip ? { clip: { ...clip, scale: 1 } } : {}),
  });
  fs.writeFileSync(file, Buffer.from(res.data, "base64"));
  return fs.statSync(file).size;
}

const tmp = path.join(os.tmpdir(), "ctfc-popup-shots");
fs.mkdirSync(tmp, { recursive: true });

async function main() {
  await new Promise((r) => server.listen(HTTP_PORT, "127.0.0.1", r));
  const pageUrl = `http://127.0.0.1:${HTTP_PORT}/`;

  chrome = spawn(
    CHROME,
    [
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${userDataDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-features=ChromeWhatsNewUI",
      pageUrl,
    ],
    { stdio: "ignore" }
  );

  const version = await waitFor(async () => {
    const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`);
    return res.ok ? res.json() : null;
  }, "CDP");
  console.log("browser:", version.Browser);

  const browser = new Cdp(version.webSocketDebuggerUrl);
  const loaded = await browser.send("Extensions.loadUnpacked", { path: EXT_DIR });
  const extId = loaded.id;
  console.log("extension:", extId);

  const listTargets = async () => (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
  await waitFor(async () => {
    const l = await listTargets();
    return l.find((t) => t.type === "service_worker" && t.url.includes(extId));
  }, "service worker");

  const pageTarget = await waitFor(async () => {
    const l = await listTargets();
    return l.find((t) => t.type === "page" && t.url.startsWith(pageUrl));
  }, "page target");
  const page = new Cdp(pageTarget.webSocketDebuggerUrl);
  await page.send("Page.enable");
  await page.send("Runtime.enable");
  await setMetrics(page, 960, 640, 1);
  await browser.send("Target.activateTarget", { targetId: pageTarget.id });
  await sleep(500);

  // The popup page opened as a normal tab (like the old verification).
  const popupTarget = await browser.send("Target.createTarget", {
    url: `chrome-extension://${extId}/popup.html`,
  });
  const popupInfo = await waitFor(async () => {
    const l = await listTargets();
    return l.find((t) => t.id === popupTarget.targetId);
  }, "popup target");
  const pop = new Cdp(popupInfo.webSocketDebuggerUrl);
  await pop.send("Page.enable");
  await pop.send("Runtime.enable");
  await pop.eval(`new Promise((r) => { if (document.readyState === "complete") r(); else addEventListener("load", r); })`);
  await pop.eval(`document.fonts.ready.then(() => true)`);
  const versionText = await pop.eval(`document.getElementById("version").textContent`);
  console.log("popup version:", versionText);

  const results = [];
  const measurePopup = async () => {
    // Let the button's background-color transition finish after a scheme switch.
    await sleep(260);
    // Headless-style frames can freeze CSS transitions, so pin final values
    // while reading computed styles.
    await pop.eval(`(() => { let s = document.getElementById("__cf-measure"); if (!s) { s = document.createElement("style"); s.id = "__cf-measure"; document.head.appendChild(s); } s.textContent = "*,*::before,*::after{transition:none!important;animation:none!important}"; return true; })()`);
    await sleep(60);
    const measured = JSON.parse(
      await pop.eval(`JSON.stringify((() => {
        const parse = (c) => {
          const m = /rgba?\\(([^)]+)\\)/.exec(c);
          if (!m) return null;
          const p = m[1].split(",").map((s) => parseFloat(s));
          return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
        };
        const lum = (c) => {
          const f = (x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
          return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
        };
        const ratio = (a, b) => { const la = lum(a), lb = lum(b); const hi = Math.max(la, lb), lo = Math.min(la, lb); return (hi + 0.05) / (lo + 0.05); };
        const bgOf = (el) => {
          let n = el;
          while (n) {
            const c = parse(getComputedStyle(n).backgroundColor);
            if (c && c.a > 0.99) return c;
            n = n.parentElement;
          }
          return parse(getComputedStyle(document.body).backgroundColor) || { r: 255, g: 255, b: 255, a: 1 };
        };
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        let count = 0, min = 99, worst = null;
        const seen = new Set();
        while (walker.nextNode()) {
          const node = walker.currentNode;
          const text = node.textContent.trim();
          if (!text) continue;
          const el = node.parentElement;
          if (!el || seen.has(el)) continue;
          seen.add(el);
          const s = getComputedStyle(el);
          if (s.visibility === "hidden" || s.display === "none") continue;
          const rect = el.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) continue;
          if (el.closest("[hidden]")) continue;
          const fg = parse(s.color);
          if (!fg) continue;
          const bg = bgOf(el);
          const r = ratio(fg, bg);
          count++;
          if (r < min) { min = r; worst = { text: text.slice(0, 40), color: s.color, bg: "rgb(" + [bg.r, bg.g, bg.b].join(",") + ")", ratio: Math.round(r * 100) / 100 }; }
        }
        const de = document.documentElement;
        return { count, min: Math.round(min * 100) / 100, worst, overflow: de.scrollWidth > innerWidth, scrollWidth: de.scrollWidth, innerWidth, height: Math.ceil(document.body.getBoundingClientRect().height) };
      })())`)
    );
    await pop.eval(`document.getElementById("__cf-measure")?.remove()`);
    return measured;
  };

  const popupShot = async (state, theme) => {
    await setScheme(pop, theme);
    await setMetrics(pop, 360, 700, 2);
    await sleep(120);
    const h = await pop.eval(`Math.ceil(document.body.getBoundingClientRect().height)`);
    await setMetrics(pop, 360, h, 2);
    const res = await pop.send("Page.captureScreenshot", { format: "png" });
    const buf = Buffer.from(res.data, "base64");
    fs.writeFileSync(path.join(tmp, `${state}-${theme}.png`), buf);
    sheetImages.set(`${state}-${theme}`, buf.toString("base64"));
    return buf.length;
  };

  const waitState = (state) =>
    waitFor(async () => {
      const s = await pop.eval(`document.getElementById("status").dataset.state || ""`);
      return s === state ? s : null;
    }, "popup state " + state, 160, 250);

  // 1. Idle (light + dark). The body is a fixed 360 px wide, like every action
  // popup; a narrower tab scrolls horizontally instead of reflowing, because a
  // viewport-relative width here makes Chrome size the real popup to its
  // content (246 px) and the masthead collides with itself.
  await browser.send("Target.activateTarget", { targetId: popupTarget.targetId });
  await sleep(300);
  await setScheme(pop, "light");
  await setMetrics(pop, 360, 700, 2);
  results.push(["idle light 360", await measurePopup()]);
  await popupShot("idle", "light");
  results.push(["idle dark 360", await (async () => { await setScheme(pop, "dark"); await setMetrics(pop, 360, 700, 2); return measurePopup(); })()]);
  await popupShot("idle", "dark");

  // 2. Error: the popup's own tab is the active tab (chrome-extension://).
  await setScheme(pop, "light");
  await setMetrics(pop, 360, 700, 2);
  await pop.eval(`document.getElementById("capture").click()`);
  await waitState("error");
  results.push(["error light 360", await measurePopup()]);
  await popupShot("error", "light");
  results.push(["error dark 360", await (async () => { await setScheme(pop, "dark"); return measurePopup(); })()]);
  await popupShot("error", "dark");

  // 3. Real capture on the fixture page through the OS shortcut -> page toast.
  await browser.send("Target.activateTarget", { targetId: pageTarget.id });
  await setMetrics(page, 960, 640, 2);
  await setScheme(page, "light");
  await sleep(500);

  const toastText = () =>
    page.eval(`(() => { const h = document.querySelector("codetoframe-toast"); const c = h && h.shadowRoot && h.shadowRoot.querySelector(".card"); return c ? c.textContent : ""; })()`);

  focusChromeWindowAndSendShortcut(chrome.pid, userDataDir);
  const toast1 = await waitFor(async () => {
    const t = await toastText();
    return t && /Page copied to clipboard/.test(t) ? t : null;
  }, "light toast", 80, 250);
  console.log("toast (shortcut):", toast1.replace(/\s+/g, " ").trim());
  if (!/page font/.test(toast1)) throw new Error("toast missing page font count: " + toast1);
  const toastRect = JSON.parse(
    await page.eval(`JSON.stringify((() => { const r = document.querySelector("codetoframe-toast").getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })())`)
  );
  await sleep(260);
  const toastClip = {
    x: Math.max(0, Math.floor(toastRect.x - 28)),
    y: Math.max(0, Math.floor(toastRect.y - 28)),
    width: Math.ceil(toastRect.w + 56),
    height: Math.ceil(toastRect.h + 56),
  };
  await setMetrics(page, 960, 640, 2);
  {
    const res = await page.send("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: true,
      clip: { ...toastClip, scale: 1 },
    });
    fs.writeFileSync(path.join(tmp, "toast-light.png"), Buffer.from(res.data, "base64"));
  }

  // Dark toast.
  await setScheme(page, "dark");
  await sleep(200);
  focusChromeWindowAndSendShortcut(chrome.pid, userDataDir);
  const toast2 = await waitFor(async () => {
    const t = await toastText();
    return t && /Page copied to clipboard/.test(t) ? t : null;
  }, "dark toast", 80, 250);
  const toastRect2 = JSON.parse(
    await page.eval(`JSON.stringify((() => { const r = document.querySelector("codetoframe-toast").getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })())`)
  );
  await sleep(260);
  {
    const clip = {
      x: Math.max(0, Math.floor(toastRect2.x - 28)),
      y: Math.max(0, Math.floor(toastRect2.y - 28)),
      width: Math.ceil(toastRect2.w + 56),
      height: Math.ceil(toastRect2.h + 56),
    };
    const res = await page.send("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: true,
      clip: { ...clip, scale: 1 },
    });
    fs.writeFileSync(path.join(tmp, "toast-dark.png"), Buffer.from(res.data, "base64"));
  }
  await setScheme(page, "light");
  await setMetrics(page, 960, 640, 1);
  // Let the toast auto-dismiss before the popup click captures again.
  await sleep(2800);

  // 4. Success in the popup: click while the fixture tab stays the active tab.
  await pop.eval(`document.getElementById("capture").click()`);
  await waitState("ok");
  const successInfo = JSON.parse(
    await pop.eval(`JSON.stringify({ text: document.getElementById("status").textContent, state: document.getElementById("status").dataset.state })`)
  );
  console.log("popup success:", successInfo.text.replace(/\s+/g, " ").trim());
  if (!successInfo.text.includes("Ctrl+V") || !successInfo.text.includes("Page copied to clipboard")) {
    throw new Error("popup success text unexpected: " + successInfo.text);
  }
  await browser.send("Target.activateTarget", { targetId: popupTarget.targetId });
  await sleep(300);
  results.push(["success light 360", await (async () => { await setScheme(pop, "light"); await setMetrics(pop, 360, 700, 2); return measurePopup(); })()]);
  await popupShot("success", "light");
  results.push(["success dark 360", await (async () => { await setScheme(pop, "dark"); return measurePopup(); })()]);
  await popupShot("success", "dark");
  await setScheme(pop, "light");
  await setMetrics(pop, 360, 700, 2);

  // 5. Truncated: the big fixture page (2150 tiles) exceeds the 2000-element cap.
  await page.send("Page.navigate", { url: pageUrl + "big" });
  await waitFor(async () => {
    const ready = await page.eval(`document.readyState === "complete" && location.pathname === "/big"`);
    return ready || null;
  }, "big fixture load", 80, 250);
  await browser.send("Target.activateTarget", { targetId: pageTarget.id });
  await sleep(600);
  focusChromeWindowAndSendShortcut(chrome.pid, userDataDir);
  const toast3 = await waitFor(async () => {
    const t = await toastText();
    return t && /capture truncated/.test(t) ? t : null;
  }, "truncated toast", 160, 250);
  console.log("toast (truncated):", toast3.replace(/\s+/g, " ").trim());
  await sleep(3600);

  await pop.eval(`document.getElementById("capture").click()`);
  await waitState("ok");
  const truncInfo = JSON.parse(
    await pop.eval(`JSON.stringify({ text: document.getElementById("status").textContent, warn: !!document.querySelector("#status .warn") })`)
  );
  console.log("popup truncated:", truncInfo.text.replace(/\s+/g, " ").trim());
  if (!truncInfo.warn || !/Capture truncated/.test(truncInfo.text)) {
    throw new Error("truncated warning missing: " + truncInfo.text);
  }
  await browser.send("Target.activateTarget", { targetId: popupTarget.targetId });
  await sleep(300);
  results.push(["truncated light 360", await (async () => { await setScheme(pop, "light"); await setMetrics(pop, 360, 700, 2); return measurePopup(); })()]);
  await popupShot("truncated", "light");
  results.push(["truncated dark 360", await (async () => { await setScheme(pop, "dark"); return measurePopup(); })()]);
  await popupShot("truncated", "dark");

  // 6. Capturing: reload the popup and hold sendMessage pending.
  await pop.send("Page.reload");
  await sleep(800);
  await pop.eval(`new Promise((r) => { if (document.readyState === "complete") r(); else addEventListener("load", r); })`);
  await pop.eval(`chrome.runtime.sendMessage = () => new Promise(() => {}); true`);
  await pop.eval(`document.getElementById("capture").click()`);
  await waitState("busy");
  results.push(["busy light 360", await (async () => { await setScheme(pop, "light"); await setMetrics(pop, 360, 700, 2); return measurePopup(); })()]);
  await popupShot("busy", "light");
  results.push(["busy dark 360", await (async () => { await setScheme(pop, "dark"); return measurePopup(); })()]);
  await popupShot("busy", "dark");

  console.log("\ncontrast / overflow:");
  let worstAll = 99;
  for (const [label, m] of results) {
    console.log(
      `  ${label.padEnd(20)} nodes=${String(m.count).padStart(2)} min=${String(m.min).padStart(5)} : 1  height=${String(m.height).padStart(3)}  overflow=${m.overflow}  scrollW=${m.scrollWidth} innerW=${m.innerWidth}  worst=${m.worst ? m.worst.text + " (" + m.worst.color + " on " + m.worst.bg + ")" : "-"}`
    );
    if (m.count > 0) worstAll = Math.min(worstAll, m.min);
    if (m.overflow) throw new Error("horizontal overflow at " + label);
    if (m.height > 600) throw new Error("popup taller than the 600 px action-popup cap at " + label + ": " + m.height);
    if (m.count > 0 && m.min < 4.5) throw new Error("contrast below 4.5 : 1 at " + label + ": " + m.worst.text);
  }
  console.log("  lowest text contrast:", worstAll, ": 1");

  // 7. Real action popup: chrome.action.openPopup() from the service worker,
  // then measure the popup document Chrome actually created. Guards the width:
  // the popup must size to 360 px (not shrink-to-content) and never scroll
  // sideways.
  {
    const swTarget = await waitFor(async () => {
      const l = await listTargets();
      return l.find((t) => t.type === "service_worker" && t.url.includes(extId));
    }, "service worker target");
    const sw = new Cdp(swTarget.webSocketDebuggerUrl);
    await sw.send("Runtime.enable");
    await browser.send("Target.activateTarget", { targetId: pageTarget.id });
    await sleep(300);
    const opened = await sw.eval(
      `chrome.action.openPopup().then(() => "opened").catch((e) => "err: " + e.message)`
    );
    if (opened !== "opened") throw new Error("chrome.action.openPopup failed: " + opened);
    const realInfo = await waitFor(async () => {
      const l = await listTargets();
      return l.find((t) => t.url.includes(extId) && t.url.includes("popup.html"));
    }, "real action popup target");
    const real = new Cdp(realInfo.webSocketDebuggerUrl);
    await real.send("Runtime.enable");
    await real.eval(`new Promise((r) => { if (document.readyState === "complete") r(); else addEventListener("load", r); })`);
    await real.eval(`document.fonts.ready.then(() => true)`);
    await sleep(350);
    const realM = JSON.parse(
      await real.eval(`JSON.stringify((() => {
        const de = document.documentElement;
        const title = document.querySelector(".title-row h1").getBoundingClientRect();
        const pill = document.getElementById("version").getBoundingClientRect();
        return { iw: innerWidth, ih: innerHeight, sw: de.scrollWidth, sh: de.scrollHeight,
          gap: Math.round(pill.left - title.right), titleRight: Math.round(title.right), pillLeft: Math.round(pill.left) };
      })())`)
    );
    console.log(`\naction popup   : ${realM.iw} x ${realM.ih}  scrollW=${realM.sw} scrollH=${realM.sh}  masthead gap=${realM.gap}px`);
    if (realM.iw !== 360 || realM.sw > realM.iw) {
      throw new Error("real action popup is not 360 px wide: " + JSON.stringify(realM));
    }
    if (realM.gap < 4) throw new Error("masthead title touches the version pill: " + JSON.stringify(realM));
    real.close();
    sw.close();
    await browser.send("Target.closeTarget", { targetId: realInfo.id }).catch(() => {});
    await sleep(400);
  }

  // 8. States sheet.
  const sheetTarget = await browser.send("Target.createTarget", { url: `http://127.0.0.1:${HTTP_PORT}/sheet` });
  const sheetInfo = await waitFor(async () => {
    const l = await listTargets();
    return l.find((t) => t.id === sheetTarget.targetId);
  }, "sheet target");
  const sheet = new Cdp(sheetInfo.webSocketDebuggerUrl);
  await sheet.send("Page.enable");
  await sheet.send("Runtime.enable");
  await sheet.eval(`new Promise((r) => { if (document.readyState === "complete") r(); else addEventListener("load", r); })`);
  await setMetrics(sheet, 2000, 1500, 1);
  await sleep(300);
  const sheetSize = JSON.parse(
    await sheet.eval(`JSON.stringify({ w: Math.ceil(document.documentElement.scrollWidth), h: Math.ceil(document.documentElement.scrollHeight) })`)
  );
  await setMetrics(sheet, sheetSize.w, sheetSize.h, 1);
  const sheetRes = await sheet.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
  fs.writeFileSync(path.join(tmp, "popup-states.png"), Buffer.from(sheetRes.data, "base64"));
  sheet.close();

  // 9. Copy the final files into docs/assets.
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const copy = (from, to) => {
    fs.copyFileSync(path.join(tmp, from), path.join(OUT_DIR, to));
    console.log("wrote", path.join(OUT_DIR, to), fs.statSync(path.join(OUT_DIR, to)).size, "bytes");
  };
  copy("success-light.png", "popup.png");
  copy("success-dark.png", "popup-dark.png");
  copy("popup-states.png", "popup-states.png");
  copy("toast-light.png", "toast.png");
  copy("toast-dark.png", "toast-dark.png");

  console.log("\nPASS: popup states, contrast, widths, toast and sheet captured");
  pop.close();
  page.close();
  browser.close();
  cleanup(0);
}

main().catch((e) => {
  console.error("FAILED:", e.message);
  cleanup(1);
});
