// End-to-end test of the real unpacked extension in Chrome:
// - loaded via CDP Extensions.loadUnpacked (same mechanism as "Load unpacked")
// - verifies nothing is auto-injected on page load (no <all_urls> content_scripts)
// - triggers capture with a real OS-level Ctrl+Shift+E key press (chrome.commands
//   -> activeTab grant -> chrome.scripting injection -> content script -> WASM
//   -> Windows clipboard)
// - also tests the real action popup (chrome.action.openPopup()) button click:
//   the popup window takes focus away from the page, so the clipboard write
//   must not depend on the page document being focused
// - decodes the Windows clipboard payload and checks borders, alpha/opacity and
//   inline text. Never touches a user's Chrome profile or Figma.
//
// Usage: node tools/extension-manifest-e2e.mjs [--chromium <path>] [--ext-dir <folder>] [--save-clip <file.html>]

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import os from "node:os";
import { spawn, execFileSync } from "node:child_process";
import crypto from "node:crypto";
import kiwi from "kiwi-schema";
import zlib from "node:zlib";

// ---------- fixture images (generated, no binary files in the repo) ----------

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
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // truecolour RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlib.deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

// 32x20 with four solid quadrants so crops/stretches are measurable in pixels.
const SWATCH_PNG = makePng(32, 20, (x, y) =>
  x < 16
    ? y < 10 ? [230, 60, 60] : [245, 200, 60]
    : y < 10 ? [40, 110, 220] : [40, 160, 90]
);
const INLINE_PNG = makePng(8, 8, () => [255, 136, 0]);
const INLINE_DATA_URL = "data:image/png;base64," + INLINE_PNG.toString("base64");
const BADGE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">' +
  '<rect width="24" height="24" fill="#7c3aed"/><circle cx="12" cy="12" r="7" fill="#ffffff"/></svg>';

const args = process.argv.slice(2);
const chromiumArg = args.indexOf("--chromium");
const CHROME =
  chromiumArg >= 0
    ? args[chromiumArg + 1]
    : process.env.CODEFRAME_CHROME ||
      process.env.CHROME_PATH ||
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const saveArg = args.indexOf("--save-clip");
const SAVE_CLIP = saveArg >= 0 ? args[saveArg + 1] : null;
const extDirArg = args.indexOf("--ext-dir");

const CDP_PORT = 9335;
const HTTP_PORT = 8793;
const EXT_DIR = path.resolve(extDirArg >= 0 ? args[extDirArg + 1] : "extension");
const CLIP_OUT = path.join(os.tmpdir(), `ctfc-e2e-clip-${Date.now()}.html`);

if (!fs.existsSync(CHROME)) {
  console.error("chrome not found:", CHROME);
  process.exit(1);
}
for (const f of ["manifest.json", "content.js", "codeframe_core.wasm"]) {
  if (!fs.existsSync(path.join(EXT_DIR, f))) {
    console.error("missing extension/" + f + " â€” run node tools/build-extension.mjs first");
    process.exit(1);
  }
}

const PAGE = `<!doctype html>
<html><head><meta charset="utf-8"><title>CodeToFrame release fixture</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; padding: 32px; font: 16px/1.5 system-ui, sans-serif; background: #f4f4f7; }
  .card { width: 420px; padding: 24px; background: #ffffff; border: 2px solid #d64545; border-radius: 14px; box-shadow: 0 10px 30px -5px rgba(20, 22, 26, 0.3); }
  .title { font-size: 28px; font-weight: 700; color: #14161a; margin: 0 0 8px; }
  .body { font-size: 15px; color: #4a4d55; margin: 0 0 16px; }
  .badge { display: inline-block; padding: 8px 14px; background: #1e6f50; border-radius: 999px; color: #ffffff; font-size: 13px; font-weight: 600; }
  .alpha { width: 120px; height: 40px; background: rgba(30, 111, 80, 0.4); margin-top: 14px; }
  .opac { width: 120px; height: 40px; background: #3b5bdb; opacity: 0.45; margin-top: 10px; }
  .grad { width: 200px; height: 48px; margin-top: 12px; border-radius: 10px; background-color: #102030; background-image: linear-gradient(135deg, #1e6f50 0%, #3b5bdb 100%); }
  .pillow { width: 160px; height: 32px; margin-top: 12px; background: #ffffff; border: 1px solid #e2e5ea; box-shadow: 0 8px 24px -4px rgba(0, 0, 0, 0.35); }
  .swatch-row { display: flex; gap: 12px; margin-top: 14px; }
  .swatch { width: 120px; height: 64px; border-radius: 8px; }
  .sw-r { background: linear-gradient(to right, rgb(255, 0, 0) 0%, rgb(0, 0, 255) 100%); }
  .sw-d { background: linear-gradient(to bottom, rgb(255, 0, 0) 0%, rgb(0, 0, 255) 100%); }
  .sw-45 { background-color: rgb(255, 255, 255); background-image: linear-gradient(45deg, rgba(0, 0, 255, 0.5) 0%, rgba(0, 0, 255, 0.5) 100%); }
  .shadowstage { width: 360px; height: 112px; background: #ffffff; margin-top: 14px; border-radius: 8px; }
  .shadowbox { width: 112px; height: 40px; margin: 36px 0 0 124px; background: #1e6f50; border-radius: 4px; box-shadow: 0 8px 24px -4px rgba(0, 0, 0, 0.35); }
  .multi { width: 160px; height: 32px; margin-top: 12px; background: #ffffff; border-radius: 6px; box-shadow: 0 2px 4px rgba(0, 0, 0, 0.35), 0 8px 16px rgba(0, 0, 0, 0.2); }
  .inset { width: 160px; height: 36px; margin-top: 12px; background: #e8edf5; border-radius: 6px; box-shadow: inset 0 3px 8px rgba(0, 0, 0, 0.45); }
  .fancy { width: 200px; height: 56px; margin-top: 14px; border-radius: 8px; background-color: #112233; background-image: linear-gradient(to bottom right, rgb(255, 0, 0) 0%, rgb(0, 200, 0) 50%, rgb(0, 0, 255) 100%); box-shadow: 0 6px 18px -4px rgba(0, 0, 0, 0.3); }
  .fancy-label { color: #ffffff; font-size: 14px; font-weight: 700; padding: 10px 14px; display: block; }
  .imgs { display: flex; gap: 10px; margin-top: 14px; align-items: flex-start; }
  .photo { width: 96px; height: 64px; object-fit: cover; border-radius: 8px; }
  .photo-fit { width: 96px; height: 64px; object-fit: contain; background: #eef0f4; }
  .photo-inline { width: 24px; height: 24px; }
  .photo-svg { width: 40px; height: 40px; }
  .bgphoto { width: 96px; height: 64px; background-image: url('/swatch.png'); background-size: cover; background-repeat: no-repeat; border-radius: 8px; }
  .bgstack2 { width: 120px; height: 64px; margin-top: 10px; background-color: #102030; background-image: linear-gradient(to right, rgba(255, 255, 255, 0), rgba(255, 255, 255, 0.6)), url('/swatch.png'); background-size: 100% 100%, cover; background-repeat: no-repeat; border-radius: 8px; }
  .borders { display: flex; gap: 12px; margin-top: 14px; align-items: flex-start; }
  .b-dash { width: 96px; height: 48px; border: 2px dashed #111111; }
  .b-dot { width: 96px; height: 48px; border: 3px dotted #1e6f50; }
  .b-sides { width: 96px; height: 48px; border: 2px solid #d64545; border-left-width: 6px; border-bottom: 0; }
  .b-double { width: 96px; height: 48px; background: #f0f0f0; border: 4px double #111111; }
  .grads { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 14px; align-items: flex-start; }
  .g-hint { width: 120px; height: 40px; background-image: linear-gradient(to right, #ff0000, 25%, #0000ff); }
  .g-radial { width: 120px; height: 80px; background-image: radial-gradient(circle 40px at 30px 20px, #ff0000 0%, #0000ff 100%); }
  .g-conic { width: 96px; height: 96px; background-image: conic-gradient(from 45deg at 50% 50%, #ff0000 0deg, #00ff00 120deg, #0000ff 240deg, #ff0000 360deg); }
  .g-rep { width: 120px; height: 40px; background-image: repeating-linear-gradient(90deg, #ff0000 0px, #ff0000 10px, #0000ff 10px, #0000ff 20px); }
  .g-oklab { width: 120px; height: 40px; background-image: linear-gradient(to right in oklab, #ff0000, #0000ff); }
  .g-oklch { width: 120px; height: 40px; background-image: linear-gradient(to right in oklch longer hue, #ff0000, #00ff00); }
  @font-face { font-family: "Fixture Sans"; src: url("/fonts/fixture-sans.woff2") format("woff2"); font-weight: 200 900; font-style: normal; }
  .webfont { font-family: "Fixture Sans", sans-serif; font-weight: 700; font-size: 22px; line-height: 1.4; margin: 14px 0 0; color: #14161a; }
</style></head>
<body>
  <div class="card" id="card" data-name="Fixture Card">
    <h1 class="title">Release Fixture</h1>
    <p class="body">Plain start with <b>bold words</b> and <a href="/other">link words</a> kept together.</p>
    <p class="webfont">AVToea.</p>
    <span class="badge">Beta</span>
    <div class="alpha"></div>
    <div class="opac"></div>
    <div class="grad"></div>
    <div class="pillow"></div>
    <div class="swatch-row"><div class="swatch sw-r" data-name="Swatch Right"></div><div class="swatch sw-d" data-name="Swatch Down"></div><div class="swatch sw-45" data-name="Swatch Translucent"></div></div>
    <div class="shadowstage" data-name="Shadow Stage"><div class="shadowbox" data-name="Shadow Box"></div></div>
    <div class="multi" data-name="Multi Shadow"></div>
    <div class="inset" data-name="Inset Shadow"></div>
    <div class="fancy" data-name="Gradient Frame"><span class="fancy-label">Fancy</span></div>
    <div class="imgs">
      <img class="photo" data-name="Img Cover" src="/swatch.png" alt="Swatch">
      <img class="photo-fit" data-name="Img Contain" src="/swatch.png" alt="Swatch Fit">
      <img class="photo-inline" data-name="Img Inline" src="${INLINE_DATA_URL}" alt="Dot">
      <img class="photo-svg" data-name="Img SVG" src="/badge.svg" alt="Badge">
      <div class="bgphoto" data-name="BG Photo"></div>
    </div>
    <div class="bgstack2" data-name="BG Stack"></div>
    <div class="borders">
      <div class="b-dash" data-name="Border Dashed"></div>
      <div class="b-dot" data-name="Border Dotted"></div>
      <div class="b-sides" data-name="Border Sides"></div>
      <div class="b-double" data-name="Border Double"></div>
    </div>
    <div class="grads">
      <div class="g-radial" data-name="Grad Radial"></div>
      <div class="g-conic" data-name="Grad Conic"></div>
      <div class="g-rep" data-name="Grad Repeat"></div>
      <div class="g-hint" data-name="Grad Hint"></div>
      <div class="g-oklab" data-name="Grad OKLab"></div>
      <div class="g-oklch" data-name="Grad OKLCH Longer"></div>
    </div>
  </div>
</body></html>`;

const server = http.createServer((req, res) => {
  const url = (req.url ?? "/").split("?")[0];
  if (url === "/") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(PAGE);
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
    // Source Sans 3 variable subset (OFL), the same file the engine tests use.
    res.writeHead(200, { "content-type": "font/woff2" });
    res.end(fs.readFileSync(path.resolve("crates/core/assets/fonts/SourceSans3-Variable-subset.woff2")));
    return;
  }
  res.writeHead(404);
  res.end("not found");
});

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ctfc-e2e-prof-"));
let chrome = null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function cleanup(code) {
  if (chrome?.pid) {
    try { execFileSync("taskkill", ["/PID", String(chrome.pid), "/T", "/F"], { stdio: "ignore" }); } catch {}
  }
  try { server.close(); } catch {}
  setTimeout(() => {
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
    try { fs.rmSync(CLIP_OUT, { force: true }); } catch {}
    process.exit(code);
  }, 800);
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
  constructor(wsUrl, onEvent) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.onEvent = onEvent;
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
      } else if (msg.method && this.onEvent) {
        this.onEvent(msg.method, msg.params);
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
        result.exceptionDetails.exception?.description ??
          JSON.stringify(result.exceptionDetails)
      );
    }
    return result.result.value;
  }
  close() {
    try { this.ws.close(); } catch {}
  }
}

function focusChromeWindowAndSendShortcut(chromePid, profileDir) {
  // Pure-ASCII PowerShell helper: locate this test Chrome's main window (matched
  // by its unique --user-data-dir on the command line), attach input threads to
  // pass Windows' foreground lock, verify focus, then press Ctrl+Shift+E.
  const ps1 = path.join(os.tmpdir(), `ctfc-key-${Date.now()}.ps1`);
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

function clearClipboard() {
  execFileSync(
    "powershell",
    ["-STA", "-Command", "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Clipboard]::Clear()"],
    { stdio: "ignore" }
  );
}

function readClipboardHtml() {
  execFileSync(
    "powershell",
    ["-STA", "-ExecutionPolicy", "Bypass", "-File", "tools\\read-clipboard.ps1", "-Out", CLIP_OUT],
    { encoding: "utf8" }
  );
  return fs.readFileSync(CLIP_OUT, "utf8");
}

function decodePayload(htmlText) {
  const unesc = (s) =>
    s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
  const mBuf = /data-buffer="([\s\S]*?)"/.exec(htmlText);
  const inner = mBuf ? unesc(mBuf[1]) : htmlText;
  const m = /<!--\(figma\)([\s\S]*?)\(\/figma\)-->/.exec(inner);
  if (!m) throw new Error("no (figma) marker in clipboard HTML");
  const raw = Buffer.from(m[1].trim(), "base64");
  const l0 = raw.readUInt32LE(12);
  const c = kiwi.compileSchema(
    kiwi.decodeBinarySchema(zlib.inflateRawSync(raw.subarray(16, 16 + l0)))
  );
  const l1 = raw.readUInt32LE(16 + l0);
  const chunk = raw.subarray(20 + l0, 20 + l0 + l1);
  let data;
  try { data = zlib.zstdDecompressSync(chunk); } catch { data = zlib.inflateRawSync(chunk); }
  return c.decodeMessage(data);
}

function assertPayloadFeatures(label, msg, borderComputed, viewport) {
  const nc = msg.nodeChanges || [];

  // Whole-page capture is framed at the browser viewport: the root frame is
  // clientWidth x clientHeight, clips, and carries the scroll direction when
  // the page overflows. The fixed card content extends past the frame bottom.
  const root = nc.find((n) => n.type === "FRAME");
  const overflows = viewport.sh > viewport.ch;
  const wantScroll = overflows ? (viewport.sw > viewport.cw ? "BOTH" : "VERTICAL") : undefined;
  const eq = (a, b) => typeof a === "number" && Math.abs(a - b) < 1e-3;
  const rootOk = root && eq(root.size.x, viewport.cw) && eq(root.size.y, viewport.ch) &&
    root.scrollDirection === wantScroll &&
    (overflows ? root.frameMaskDisabled === false : root.frameMaskDisabled === true);
  if (!rootOk) {
    throw new Error(label + ": root frame is not the viewport: " + JSON.stringify({ size: root?.size, scroll: root?.scrollDirection, mask: root?.frameMaskDisabled, viewport }));
  }
  const card = nc.find((n) => n.name === "Fixture Card");
  if (!card || !(card.transform.m12 + card.size.y > viewport.ch)) {
    throw new Error(label + ": card must overflow the viewport frame: " + JSON.stringify({ cardY: card?.transform?.m12, cardH: card?.size?.y, viewport }));
  }
  console.log(`[${label}] viewport frame=${root.size.x}x${root.size.y} scroll=${root.scrollDirection || "none"} clip=${root.frameMaskDisabled === false} cardBottom=${Math.round(card.transform.m12 + card.size.y)} > ${viewport.ch}`);

  const textChars = nc
    .filter((n) => n.type === "TEXT")
    .map((n) => n.textData?.characters ?? "");
  const strokeCount = nc.filter(
    (n) => Array.isArray(n.strokePaints) && n.strokePaints.length > 0
  ).length;
  const alphaPaints = [];
  for (const n of nc) {
    const nodeOp = n.opacity ?? 1;
    if (nodeOp < 0.99) alphaPaints.push(nodeOp);
    const paints = Array.isArray(n.fillPaints) ? n.fillPaints : [];
    for (const p of paints) {
      const op = p.opacity ?? 1;
      const colA = p.color?.a ?? 1;
      if (op < 0.99 || colA < 0.99) alphaPaints.push(op * colA);
    }
  }

  console.log(`[${label}] nodeChanges=${nc.length} textNodes=${textChars.length} strokeNodes=${strokeCount} alphaFills=${alphaPaints.length}`);
  console.log(`[${label}] alpha values: ${alphaPaints.map((v) => v.toFixed(3)).join(", ")}`);

  const allText = textChars.join(" | ");
  if (!allText.includes("bold words") || !allText.includes("link words")) {
    throw new Error(label + ": inline text missing from payload: " + allText);
  }

  // Page web font: the @font-face file fetched by the content script must be
  // carried into the payload and used for the "AVToea." line, instanced at
  // weight 700 (the CSS rule is variable 200..900), and labelled as the page's
  // family rather than Inter. The 7 glyph outlines prove real outlines exist.
  const webNode = nc.find((n) => n.type === "TEXT" && n.textData?.characters === "AVToea.");
  if (!webNode) throw new Error(label + ": web-font text node missing from payload");
  const webMeta = (webNode.derivedTextData?.fontMetaData || [])[0];
  if (webNode.fontName?.family !== "Fixture Sans" || webNode.fontName?.style !== "Bold" || webMeta?.fontWeight !== 700) {
    throw new Error(label + ": page font not applied/labelled: " + JSON.stringify({ name: webNode.fontName, meta: webMeta && { key: webMeta.key, weight: webMeta.fontWeight } }));
  }
  const webGlyphs = webNode.derivedTextData?.glyphs || [];
  if (webGlyphs.length !== 7) {
    throw new Error(label + ": page font glyphs missing: " + webGlyphs.length);
  }
  const pageGlyphAdvance = webGlyphs[0].advance;
  // `advance` is in em. Source Sans 3 'A' advances 0.573em at weight 700
  // (0.543em at 400, Inter Bold 0.747em). Matching it proves the variable file
  // was instanced at the CSS weight instead of using its 200 default or
  // falling back to Inter.
  if (Math.abs(pageGlyphAdvance - 0.573) > 0.01) {
    throw new Error(label + ": page font advance is not Source Sans 3 Bold: " + pageGlyphAdvance);
  }
  console.log(`[${label}] page font: ${webNode.fontName.family} ${webNode.fontName.style}, glyphs=${webGlyphs.length}, A advance=${pageGlyphAdvance.toFixed(3)}em`);
  if (strokeCount === 0) {
    throw new Error(label + ": no node with strokePaints in payload (border lost)");
  }
  const hasAlpha40 = alphaPaints.some((v) => Math.abs(v - 0.4) < 0.02);
  const hasAlpha45 = alphaPaints.some((v) => Math.abs(v - 0.45) < 0.02);
  if (alphaPaints.length < 2 || !hasAlpha40 || !hasAlpha45) {
    throw new Error(
      label + ": expected alpha fills near 0.40 and 0.45 in payload, got " + alphaPaints.join(", ")
    );
  }

  // Shadow + gradient fixture: DROP_SHADOW effects and GRADIENT_LINEAR paints
  // must survive converter -> WASM -> Figma payload.
  const gradientPaints = nc.flatMap((n) =>
    (Array.isArray(n.fillPaints) ? n.fillPaints : []).filter((p) => p.type === "GRADIENT_LINEAR")
  );
  const gradNode = nc.find((n) => n.name === "div.grad");
  const gradPaint = gradNode && (gradNode.fillPaints || []).find((p) => p.type === "GRADIENT_LINEAR");
  if (!gradPaint || gradientPaints.length < 1) {
    throw new Error(label + ": no GRADIENT_LINEAR paint in payload");
  }
  if (gradNode.fillPaints[0]?.type !== "SOLID" || gradNode.fillPaints.length !== 2) {
    throw new Error(label + ": gradient node should keep solid background under the gradient");
  }
  if (!gradPaint.stops || gradPaint.stops.length !== 2 || !gradPaint.transform) {
    throw new Error(label + ": gradient paint missing stops/transform: " + JSON.stringify(gradPaint));
  }
  const gStop0 = gradPaint.stops[0].color;
  if (Math.abs(gStop0.r - 30 / 255) > 0.01 || Math.abs(gStop0.g - 111 / 255) > 0.01) {
    throw new Error(label + ": gradient first stop colour wrong: " + JSON.stringify(gStop0));
  }
  const gt = gradPaint.transform;
  if (Math.abs(gt.m00 - 1) < 1e-3 && Math.abs(gt.m11 - 1) < 1e-3) {
    throw new Error(label + ": 135deg gradient must not have an identity transform");
  }

  const effects = nc.flatMap((n) => Array.isArray(n.effects) ? n.effects : []);
  const pillow = nc.find((n) => n.name === "div.pillow");
  const pillowFx = pillow && (pillow.effects || []);
  const ps = pillowFx && pillowFx.find((e) => e.type === "DROP_SHADOW");
  if (!ps) throw new Error(label + ": pillow node has no DROP_SHADOW effect");
  if (Math.abs(ps.offset.x) > 1e-3 || Math.abs(ps.offset.y - 8) > 1e-3 ||
      Math.abs(ps.radius - 24) > 1e-3 || Math.abs(ps.spread + 4) > 1e-3 ||
      Math.abs((ps.color?.a ?? 1) - 0.35) > 0.01) {
    throw new Error(label + ": pillow shadow fields wrong: " + JSON.stringify(ps));
  }
  const cardFx = nc.find((n) => n.name === "Fixture Card");
  const cardShadow = cardFx && (cardFx.effects || []).find((e) => e.type === "DROP_SHADOW");
  if (!cardShadow || Math.abs(cardShadow.radius - 30) > 1e-3) {
    throw new Error(label + ": card FRAME shadow missing: " + JSON.stringify(cardFx?.effects));
  }
  const nodeByName = (name) => nc.find((n) => n.name === name);
  const tOf = (n) => (n?.fillPaints || []).find((p) => p.type === "GRADIENT_LINEAR")?.transform;
  const swR = tOf(nodeByName("Swatch Right"));
  const swD = tOf(nodeByName("Swatch Down"));
  if (!swR || Math.abs(swR.m00 - 1) > 1e-3 || Math.abs(swR.m11 - 1) > 1e-3) {
    throw new Error(label + ": to-right gradient must have identity transform, got " + JSON.stringify(swR));
  }
  if (!swD || Math.abs(swD.m01 - 1) > 1e-3 || Math.abs(swD.m02) > 1e-3) {
    throw new Error(label + ": to-bottom gradient must map u=y, got " + JSON.stringify(swD));
  }
  const sw45 = nodeByName("Swatch Translucent");
  const sw45paint = (sw45?.fillPaints || []).find((p) => p.type === "GRADIENT_LINEAR");
  if (!sw45paint || Math.abs((sw45paint.stops?.[0]?.color?.a ?? 1) - 0.5) > 0.01) {
    throw new Error(label + ": translucent gradient stop alpha lost: " + JSON.stringify(sw45paint?.stops));
  }
  if (sw45?.fillPaints?.[0]?.type !== "SOLID" || sw45.fillPaints.length !== 2) {
    throw new Error(label + ": white background must stay under the translucent gradient");
  }

  // Multiple shadows, inset shadow, 3-stop corner gradient on a FRAME with shadow.
  const multi = nodeByName("Multi Shadow");
  const mfx = multi?.effects || [];
  if (mfx.length !== 2 || mfx.some((e) => e.type !== "DROP_SHADOW")) {
    throw new Error(label + ": multi shadow should have 2 DROP_SHADOW effects: " + JSON.stringify(mfx));
  }
  if (Math.abs(mfx[0].offset.y - 2) > 1e-3 || Math.abs(mfx[0].radius - 4) > 1e-3 ||
      Math.abs((mfx[0].color?.a ?? 1) - 0.35) > 0.01 ||
      Math.abs(mfx[1].offset.y - 8) > 1e-3 || Math.abs(mfx[1].radius - 16) > 1e-3 ||
      Math.abs((mfx[1].color?.a ?? 1) - 0.2) > 0.01) {
    throw new Error(label + ": multi shadow fields wrong: " + JSON.stringify(mfx));
  }
  const inset = nodeByName("Inset Shadow");
  const ifx = inset?.effects || [];
  if (ifx.length !== 1 || ifx[0].type !== "INNER_SHADOW" ||
      Math.abs(ifx[0].offset.y - 3) > 1e-3 || Math.abs(ifx[0].radius - 8) > 1e-3 ||
      Math.abs((ifx[0].color?.a ?? 1) - 0.45) > 0.01) {
    throw new Error(label + ": inset shadow fields wrong: " + JSON.stringify(ifx));
  }
  const fancy = nodeByName("Gradient Frame");
  const fp = fancy && (fancy.fillPaints || []).find((p) => p.type === "GRADIENT_LINEAR");
  if (fancy?.type !== "FRAME" || fancy.fillPaints?.[0]?.type !== "SOLID" || fancy.fillPaints.length !== 2 ||
      !fp || fp.stops?.length !== 3) {
    throw new Error(label + ": corner gradient frame wrong: " + JSON.stringify({ type: fancy?.type, fills: fancy?.fillPaints }));
  }
  const fpos = fp.stops.map((s) => s.position);
  const fcol = fp.stops.map((s) => [s.color.r, s.color.g, s.color.b]);
  if (Math.abs(fpos[0]) > 1e-3 || Math.abs(fpos[1] - 0.5) > 1e-3 || Math.abs(fpos[2] - 1) > 1e-3 ||
      Math.abs(fcol[0][0] - 1) > 0.01 || Math.abs(fcol[1][1] - 200 / 255) > 0.01 || Math.abs(fcol[2][2] - 1) > 0.01) {
    throw new Error(label + ": corner gradient stops wrong: " + JSON.stringify(fp.stops));
  }
  const ft = fp.transform;
  if (!ft || (Math.abs(ft.m00 - 1) < 1e-3 && Math.abs(ft.m11 - 1) < 1e-3)) {
    throw new Error(label + ": corner gradient must not have identity transform: " + JSON.stringify(ft));
  }
  const ffx = fancy.effects || [];
  if (ffx.length !== 1 || ffx[0].type !== "DROP_SHADOW" || Math.abs(ffx[0].radius - 18) > 1e-3 ||
      Math.abs(ffx[0].offset.y - 6) > 1e-3 || Math.abs(ffx[0].spread + 4) > 1e-3 ||
      Math.abs((ffx[0].color?.a ?? 1) - 0.3) > 0.01) {
    throw new Error(label + ": gradient frame shadow wrong: " + JSON.stringify(ffx));
  }
  // Radial, conic and repeating gradients: paint types + transforms from the
  // CSS geometry (circle 40px at 30,20 in a 120x80 box; conic from 45deg at the
  // centre of a 96x96 box; repeating 90deg stripes 10px/10px across 120px).
  const gradPaintOf = (name, type) => {
    const n = nodeByName(name);
    return n && (n.fillPaints || []).find((p) => p.type === type);
  };
  const close = (a, b, eps = 1e-3) => Math.abs(a - b) <= eps;
  const rp = gradPaintOf("Grad Radial", "GRADIENT_RADIAL");
  if (!rp || rp.stops?.length !== 2) {
    throw new Error(label + ": Grad Radial missing GRADIENT_RADIAL paint: " + JSON.stringify(nodeByName("Grad Radial")?.fillPaints));
  }
  {
    const t = rp.transform;
    if (!close(t.m00, 1.5) || !close(t.m01, 0) || !close(t.m02, 0.125) ||
        !close(t.m10, 0) || !close(t.m11, 1) || !close(t.m12, 0.25)) {
      throw new Error(label + ": Grad Radial transform wrong: " + JSON.stringify(t));
    }
    const s = rp.stops;
    if (!close(s[0].position, 0) || !close(s[1].position, 1) ||
        !close(s[0].color.r, 1) || !close(s[1].color.b, 1) || !close(s[0].color.b, 0)) {
      throw new Error(label + ": Grad Radial stops wrong: " + JSON.stringify(s));
    }
  }
  const cp = gradPaintOf("Grad Conic", "GRADIENT_ANGULAR");
  if (!cp || cp.stops?.length !== 4) {
    throw new Error(label + ": Grad Conic missing GRADIENT_ANGULAR paint: " + JSON.stringify(nodeByName("Grad Conic")?.fillPaints));
  }
  {
    const t = cp.transform;
    const k = 96 * Math.SQRT1_2;
    if (!close(t.m00, k) || !close(t.m01, -k) || !close(t.m02, 0.5) ||
        !close(t.m10, k) || !close(t.m11, k) || !close(t.m12, 0.5 - k)) {
      throw new Error(label + ": Grad Conic transform wrong: " + JSON.stringify(t));
    }
    const pos = cp.stops.map((s) => s.position);
    if (!close(pos[0], 0) || !close(pos[1], 1 / 3, 2e-3) || !close(pos[2], 2 / 3, 2e-3) || !close(pos[3], 1)) {
      throw new Error(label + ": Grad Conic stop positions wrong: " + JSON.stringify(pos));
    }
    if (!close(cp.stops[1].color.g, 1) || !close(cp.stops[2].color.b, 1)) {
      throw new Error(label + ": Grad Conic stop colours wrong: " + JSON.stringify(cp.stops.map((s) => s.color)));
    }
  }
  const lp = gradPaintOf("Grad Repeat", "GRADIENT_LINEAR");
  if (!lp || lp.stops?.length !== 25) {
    throw new Error(label + ": Grad Repeat should expand to 25 stops, got " + JSON.stringify(lp?.stops?.map((s) => s.position)));
  }
  {
    const pos = lp.stops.map((s) => s.position);
    const ok = pos.every((p, i) => i === 0 || p >= pos[i - 1] - 1e-9) && close(pos[0], 0) && close(pos[24], 1) &&
      close(pos[1], 1 / 12, 2e-3) && close(pos[2], 1 / 12, 2e-3) && close(pos[3], 1 / 6, 2e-3);
    const alt = lp.stops.every((s, i) => close(s.color.r, i % 4 < 2 ? 1 : 0) && close(s.color.b, i % 4 < 2 ? 0 : 1));
    const t = lp.transform;
    if (!ok || !alt || !close(t.m00, 1) || !close(t.m11, 1)) {
      throw new Error(label + ": Grad Repeat stops/transform wrong: " + JSON.stringify({ pos, t }));
    }
  }

  // Transition hint: `#ff0000, 25%, #0000ff` across 120px. H = 0.25, so the
  // blend follows P^0.5 through 9 sampled stops (2 before the hint, 7 after)
  // and the halfway colour #800080 sits exactly at 25% (30px).
  const hp = gradPaintOf("Grad Hint", "GRADIENT_LINEAR");
  if (!hp || hp.stops?.length !== 11) {
    throw new Error(label + ": Grad Hint should expand to 11 stops, got " + JSON.stringify(hp?.stops?.map((s) => s.position)));
  }
  {
    const pos = hp.stops.map((s) => s.position);
    const want = [0, 0.0833, 0.1667, 0.25, 0.3077, 0.3654, 0.4231, 0.4808, 0.5385, 0.5962, 1];
    const ok = pos.every((p, i) => close(p, want[i], 2e-3));
    const mid = hp.stops[3];
    const ends = hp.stops[0].color.r === 1 && hp.stops[0].color.b === 0 &&
      hp.stops[10].color.r === 0 && hp.stops[10].color.b === 1;
    const t = hp.transform;
    if (!ok || !ends || !close(mid.color.r, 0.5, 2e-3) || !close(mid.color.b, 0.5, 2e-3) ||
        !close(t.m00, 1) || !close(t.m11, 1)) {
      throw new Error(label + ": Grad Hint stops/transform wrong: " + JSON.stringify({ pos, mid, t }));
    }
  }

  // Colour interpolation methods (`in oklab`, `in oklch longer hue`) arrive as
  // resampled sRGB stops: 16 for oklab red->blue with the OKLab midpoint
  // #8c53a2 at 50%; oklch longer hue red->green sweeps 34 stops through
  // magenta/blue/cyan with #e14eff at 28.13%.
  const op = gradPaintOf("Grad OKLab", "GRADIENT_LINEAR");
  if (!op || op.stops?.length !== 16 || !close(op.transform.m00, 1) || !close(op.transform.m11, 1)) {
    throw new Error(label + ": Grad OKLab should resample to 16 stops: " + JSON.stringify(op));
  }
  {
    const mid = op.stops.find((s) => close(s.position, 0.5, 1e-4));
    if (!mid || !close(mid.color.r, 140 / 255, 2e-3) || !close(mid.color.g, 83 / 255, 2e-3) ||
        !close(mid.color.b, 162 / 255, 2e-3) || !close(op.stops[0].color.r, 1) || !close(op.stops[15].color.b, 1)) {
      throw new Error(label + ": Grad OKLab midpoint must be #8c53a2: " + JSON.stringify(op.stops));
    }
  }
  const olp = gradPaintOf("Grad OKLCH Longer", "GRADIENT_LINEAR");
  if (!olp || olp.stops?.length !== 34) {
    throw new Error(label + ": Grad OKLCH Longer should resample to 34 stops: " + JSON.stringify(olp?.stops?.length));
  }
  {
    const pos = olp.stops.map((s) => s.position);
    const hot = olp.stops.find((s) => close(s.position, 0.2813, 1e-4));
    const last = olp.stops[33];
    if (!pos.every((p, i) => i === 0 || p > pos[i - 1]) ||
        !hot || !close(hot.color.r, 225 / 255, 4e-3) || !close(hot.color.g, 78 / 255, 4e-3) ||
        !close(hot.color.b, 1, 4e-3) || !close(last.color.g, 1) || !close(last.color.r, 0)) {
      throw new Error(label + ": Grad OKLCH Longer stops wrong: " + JSON.stringify(olp.stops));
    }
  }

  // Images: IMAGE paints carry SHA-1 hash + dataBlob index; the blob holds the
  // exact image file bytes whose SHA-1 equals the hash (Figma's image key).
  const imagePaints = [];
  for (const n of nc) {
    for (const p of Array.isArray(n.fillPaints) ? n.fillPaints : []) {
      if (p.type === "IMAGE") imagePaints.push({ node: n, paint: p });
    }
  }
  if (imagePaints.length < 6) {
    throw new Error(label + ": expected 6 IMAGE paints, got " + imagePaints.length);
  }
  const toBytes = (b) => (b instanceof Uint8Array ? b : Uint8Array.from(Object.values(b || {})));
  const blobs = msg.blobs || [];
  const blobBytes = (i) => {
    if (!(i >= 0 && i < blobs.length)) throw new Error(label + ": dataBlob " + i + " outside blobs (" + blobs.length + ")");
    return Buffer.from(toBytes(blobs[i].bytes));
  };
  const imageNode = (name) => {
    const n = nc.find((x) => x.name === name);
    return n && (n.fillPaints || []).find((p) => p.type === "IMAGE");
  };
  const hashHex = (paint) => Buffer.from(toBytes(paint.image.hash)).toString("hex");
  for (const { node, paint } of imagePaints) {
    const bytes = blobBytes(paint.image.dataBlob);
    const digest = crypto.createHash("sha1").update(bytes).digest("hex");
    if (digest !== hashHex(paint)) {
      throw new Error(label + ": blob SHA-1 " + digest + " != image.hash " + hashHex(paint) + " on " + node.name);
    }
    if (paint.image.name !== hashHex(paint)) {
      throw new Error(label + ": image.name should be the SHA-1 hex, got " + paint.image.name);
    }
  }
  const imgCover = imageNode("Img Cover");
  if (!imgCover || imgCover.imageScaleMode !== "FILL" || !blobBytes(imgCover.image.dataBlob).equals(SWATCH_PNG) ||
      imgCover.originalImageWidth !== 32 || imgCover.originalImageHeight !== 20) {
    throw new Error(label + ": Img Cover wrong: " + JSON.stringify(imgCover && { mode: imgCover.imageScaleMode, w: imgCover.originalImageWidth, h: imgCover.originalImageHeight }));
  }
  const imgContain = imageNode("Img Contain");
  if (!imgContain || imgContain.imageScaleMode !== "FIT" || !blobBytes(imgContain.image.dataBlob).equals(SWATCH_PNG)) {
    throw new Error(label + ": Img Contain wrong: " + JSON.stringify(imgContain && { mode: imgContain.imageScaleMode }));
  }
  const imgInline = imageNode("Img Inline");
  if (!imgInline || imgInline.imageScaleMode !== "STRETCH" || !blobBytes(imgInline.image.dataBlob).equals(INLINE_PNG) ||
      imgInline.originalImageWidth !== 8 || imgInline.originalImageHeight !== 8) {
    throw new Error(label + ": Img Inline (data URL) wrong: " + JSON.stringify(imgInline && { mode: imgInline.imageScaleMode, bytes: blobBytes(imgInline.image.dataBlob).length }));
  }
  const imgSvg = imageNode("Img SVG");
  // A 24 px SVG image is rasterised at 4x (upscale = min(4, max(1, 128 / 24))).
  if (!imgSvg || imgSvg.imageScaleMode !== "STRETCH" || imgSvg.originalImageWidth !== 96 || imgSvg.originalImageHeight !== 96) {
    throw new Error(label + ": Img SVG should be rasterised to 96x96 (4x): " + JSON.stringify(imgSvg && { mode: imgSvg.imageScaleMode, w: imgSvg.originalImageWidth, h: imgSvg.originalImageHeight }));
  }
  const svgBytes = blobBytes(imgSvg.image.dataBlob);
  if (!(svgBytes[0] === 0x89 && svgBytes[1] === 0x50 && svgBytes[2] === 0x4e && svgBytes[3] === 0x47)) {
    throw new Error(label + ": Img SVG blob is not a PNG");
  }
  const bgPhoto = imageNode("BG Photo");
  if (!bgPhoto || bgPhoto.imageScaleMode !== "FILL" || !blobBytes(bgPhoto.image.dataBlob).equals(SWATCH_PNG)) {
    throw new Error(label + ": BG Photo wrong: " + JSON.stringify(bgPhoto && { mode: bgPhoto.imageScaleMode }));
  }
  // Multi-layer background: solid under image under translucent gradient.
  const bgStack = nodeByName("BG Stack");
  const stackTypes = (bgStack?.fillPaints || []).map((p) => p.type);
  if (stackTypes.join(",") !== "SOLID,IMAGE,GRADIENT_LINEAR" ||
      !blobBytes(bgStack.fillPaints[1].image.dataBlob).equals(SWATCH_PNG)) {
    throw new Error(label + ": BG Stack layers wrong: " + JSON.stringify(stackTypes));
  }
  // One blob per unique image even though swatch.png is used by four nodes.
  const swatchBlobs = blobs.filter((b) => Buffer.from(toBytes(b.bytes)).equals(SWATCH_PNG)).length;
  if (swatchBlobs !== 1) {
    throw new Error(label + ": expected swatch.png once in blobs, got " + swatchBlobs);
  }
  // Borders: dashed/dotted dash patterns + caps, per-side independent weights,
  // unsupported border-style skipped rather than faked.
  const bDash = nodeByName("Border Dashed");
  const bDot = nodeByName("Border Dotted");
  const bSides = nodeByName("Border Sides");
  const bDouble = nodeByName("Border Double");
  const near = (a, b) => typeof a === "number" && Math.abs(a - b) < 1e-3;
  const [dashW] = borderComputed.dash;
  const [dotW] = borderComputed.dot;
  const dashOk = bDash && bDash.strokePaints?.length === 1 &&
    near(bDash.strokeWeight, dashW) &&
    Array.isArray(bDash.dashPattern) && bDash.dashPattern.length === 2 &&
    near(bDash.dashPattern[0], 3 * dashW) && near(bDash.dashPattern[1], 2 * dashW) &&
    bDash.strokeCap === "NONE" && bDash.strokeAlign === "INSIDE" &&
    bDash.borderStrokeWeightsIndependent !== true;
  if (!dashOk) {
    throw new Error(label + ": Border Dashed wrong: " + JSON.stringify({ w: bDash?.strokeWeight, dash: bDash?.dashPattern, cap: bDash?.strokeCap, align: bDash?.strokeAlign, computed: borderComputed.dash }));
  }
  const dotOk = bDot && bDot.strokePaints?.length === 1 &&
    near(bDot.strokeWeight, dotW) &&
    Array.isArray(bDot.dashPattern) && bDot.dashPattern.length === 2 &&
    near(bDot.dashPattern[0], 0.01) && near(bDot.dashPattern[1], 2 * dotW) &&
    bDot.strokeCap === "ROUND";
  if (!dotOk) {
    throw new Error(label + ": Border Dotted wrong: " + JSON.stringify({ w: bDot?.strokeWeight, dash: bDot?.dashPattern, cap: bDot?.strokeCap, computed: borderComputed.dot }));
  }
  const [st, sr, sb, sl] = borderComputed.sides;
  const sidesOk = bSides && bSides.strokePaints?.length === 1 &&
    bSides.borderStrokeWeightsIndependent === true &&
    near(bSides.borderTopWeight, st) && near(bSides.borderRightWeight, sr) &&
    near(bSides.borderBottomWeight, sb) && near(bSides.borderLeftWeight, sl) &&
    bSides.borderBottomHidden === true && bSides.borderTopHidden !== true &&
    near(bSides.strokeWeight, Math.max(st, sr, sb, sl));
  if (!sidesOk) {
    throw new Error(label + ": Border Sides wrong: " + JSON.stringify({ ind: bSides?.borderStrokeWeightsIndependent, t: bSides?.borderTopWeight, r: bSides?.borderRightWeight, b: bSides?.borderBottomWeight, l: bSides?.borderLeftWeight, bh: bSides?.borderBottomHidden, sw: bSides?.strokeWeight, computed: borderComputed.sides }));
  }
  if (!bDouble || (bDouble.strokePaints || []).length !== 0 || bDouble.dashPattern) {
    throw new Error(label + ": double border must be skipped, got " + JSON.stringify({ sp: bDouble?.strokePaints?.length, dash: bDouble?.dashPattern }));
  }
  console.log(`[${label}] gradients=${gradientPaints.length} effects=${effects.length} pillowShadow=${ps.radius}/${ps.spread}/${(ps.color?.a ?? 0).toFixed(2)} multi=${mfx.length} inset=${ifx[0].type} fancyStops=${fp.stops.length} images=${imagePaints.length} imageBlobs=${blobs.length} stack=${stackTypes.join(">")} borders=dash[${bDash.dashPattern.join(",")}/${bDash.strokeCap}] dot[${bDot.dashPattern.join(",")}/${bDot.strokeCap}] sides[${bSides.borderTopWeight},${bSides.borderRightWeight},${bSides.borderBottomWeight},${bSides.borderLeftWeight}/hiddenB=${bSides.borderBottomHidden}]`);
}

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
  console.log("browser        :", version.Browser);

  const browser = new Cdp(version.webSocketDebuggerUrl);
  const loaded = await browser.send("Extensions.loadUnpacked", { path: EXT_DIR });
  const extId = loaded.id;
  console.log("extension id   :", extId);

  const listTargets = async () =>
    (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();

  const swTarget = await waitFor(async () => {
    const l = await listTargets();
    return l.find((t) => t.type === "service_worker" && t.url.includes(extId));
  }, "service worker");
  const swLogs = [];
  const sw = new Cdp(swTarget.webSocketDebuggerUrl, (method, params) => {
    if (method === "Runtime.consoleAPICalled" && params.type === "error") {
      const text = params.args.map((a) => a.value ?? a.description ?? "").join(" ");
      swLogs.push(text);
      console.error("[service worker console.error]", text);
    } else if (method === "Runtime.exceptionThrown") {
      swLogs.push(params.exceptionDetails?.exception?.description ?? "exception");
      console.error("[service worker exception]", swLogs[swLogs.length - 1]);
    }
  });
  await sw.send("Runtime.enable");

  const manifestInfo = JSON.parse(
    await sw.eval(`JSON.stringify((() => {
      const m = chrome.runtime.getManifest();
      return {
        permissions: m.permissions,
        host_permissions: m.host_permissions ?? null,
        content_scripts: m.content_scripts ?? null,
        icons: m.icons ?? null,
      };
    })())`)
  );
  console.log("manifest       :", JSON.stringify(manifestInfo));
  if (manifestInfo.host_permissions || manifestInfo.content_scripts) {
    throw new Error("manifest still declares host_permissions or static content_scripts");
  }
  if (manifestInfo.permissions.includes("tabs")) {
    throw new Error("manifest should not request broad 'tabs' permission");
  }

  const pageTarget = await waitFor(async () => {
    const l = await listTargets();
    return l.find((t) => t.type === "page" && t.url.startsWith(pageUrl));
  }, "page target");

  const pageCdp = new Cdp(pageTarget.webSocketDebuggerUrl);
  await pageCdp.send("Page.enable");
  await pageCdp.send("Runtime.enable");
  await pageCdp.send("Page.bringToFront");
  await sleep(500);

  // Chrome on a scaled display (dpr 1.25 here) snaps border widths to device
  // pixels, so getComputedStyle reports e.g. 1.6px for a CSS 2px border. The
  // converter reads the computed values; compare the payload against the same
  // numbers instead of hard-coding CSS pixels.
  const borderComputed = JSON.parse(
    await pageCdp.eval(`JSON.stringify((() => {
      const pick = (sel) => {
        const s = getComputedStyle(document.querySelector(sel));
        return [s.borderTopWidth, s.borderRightWidth, s.borderBottomWidth, s.borderLeftWidth].map(parseFloat);
      };
      return { dash: pick(".b-dash"), dot: pick(".b-dot"), sides: pick(".b-sides"), dpr: devicePixelRatio };
    })())`)
  );
  console.log("border computed:", JSON.stringify(borderComputed));
  const viewport = JSON.parse(
    await pageCdp.eval(`JSON.stringify((() => {
      const de = document.documentElement;
      return { iw: innerWidth, ih: innerHeight, cw: de.clientWidth, ch: de.clientHeight, sw: de.scrollWidth, sh: de.scrollHeight };
    })())`)
  );
  console.log("viewport       :", JSON.stringify(viewport));

  // Prove no content script is injected automatically on page load.
  const tabId = await sw.eval(
    `(async () => { const [t] = await chrome.tabs.query({ currentWindow: true, active: true }); return t.id; })()`
  );
  const beforePing = await sw.eval(
    `(async () => { try { await chrome.tabs.sendMessage(${tabId}, { type: "codetoframe-ping" }); return "injected"; } catch (e) { return "not-injected"; } })()`
  );
  console.log("before capture :", beforePing);
  if (beforePing !== "not-injected") {
    throw new Error("content script was already injected before user invoked capture");
  }

  const commands = await sw.eval(`chrome.commands.getAll()`);
  const cmd = commands.find((c) => c.name === "capture-page");
  console.log("command        :", JSON.stringify(cmd));
  if (!cmd || !cmd.shortcut) {
    throw new Error("capture-page command shortcut not registered");
  }

  // Test 1: real OS-level Ctrl+Shift+E -> chrome.commands -> activeTab -> inject -> capture.
  await sw.eval(`(async () => {
    const w = await chrome.windows.getCurrent();
    await chrome.windows.update(w.id, { focused: true });
    return true;
  })()`);
  await pageCdp.send("Page.bringToFront");
  await sleep(600);
  clearClipboard();
  focusChromeWindowAndSendShortcut(chrome.pid, userDataDir);

  const toast = await waitFor(async () => {
    const text = await pageCdp.eval(`(() => {
      const host = document.querySelector("codetoframe-toast");
      const card = host && host.shadowRoot && host.shadowRoot.querySelector(".card");
      return card ? card.textContent : "";
    })()`);
    return text || null;
  }, "capture toast on page", 40, 250);
  console.log("toast (shortcut):", toast.replace(/\s+/g, " ").trim());
  if (!/Page copied to clipboard/.test(toast) || !/elements?\b/.test(toast) || !/page font/.test(toast) || !/Ctrl\+V/.test(toast)) {
    throw new Error("shortcut capture failed: " + toast);
  }

  const clip1 = readClipboardHtml();
  assertPayloadFeatures("shortcut", decodePayload(clip1), borderComputed, viewport);

  // Test 2: real action popup (chrome.action.openPopup()). The popup window
  // takes focus away from the page, so the page document is NOT focused while
  // the capture runs — this is the path that used to fail with "Clipboard was
  // blocked" until the user clicked the page. The payload must now be written
  // by the extension's offscreen document, not by the content script.
  await sleep(600); // let the shortcut toast auto-dismiss
  await browser.send("Target.activateTarget", { targetId: pageTarget.id });
  await sleep(300);
  const popupOpened = await sw.eval(
    `chrome.action.openPopup().then(() => "opened").catch((e) => "err: " + e.message)`
  );
  if (popupOpened !== "opened") {
    throw new Error("chrome.action.openPopup failed: " + popupOpened);
  }
  const popupTarget = await waitFor(async () => {
    const l = await listTargets();
    return l.find((t) => t.url.includes(extId) && t.url.includes("popup.html"));
  }, "action popup target");
  const popCdp = new Cdp(popupTarget.webSocketDebuggerUrl);
  await popCdp.send("Runtime.enable");
  await popCdp.eval(
    `new Promise((r) => { if (document.readyState === "complete") r(); else addEventListener("load", r); })`
  );
  await sleep(400);
  const popupFocus = JSON.parse(
    await popCdp.eval(`JSON.stringify({ hasFocus: document.hasFocus(), vis: document.visibilityState })`)
  );
  const pageFocus = JSON.parse(
    await pageCdp.eval(`JSON.stringify({ hasFocus: document.hasFocus(), vis: document.visibilityState })`)
  );
  console.log("popup focus    :", JSON.stringify({ popup: popupFocus, page: pageFocus }));
  if (!popupFocus.hasFocus || pageFocus.hasFocus) {
    throw new Error(
      "action popup did not take focus from the page: " + JSON.stringify({ popupFocus, pageFocus })
    );
  }

  clearClipboard();
  // popup.js is loaded as type="module"; retry click until the module's click
  // listener has attached (clicks on a disabled button are ignored by Chrome).
  for (let i = 0; i < 30; i++) {
    const done = await popCdp.eval(`(() => {
      const el = document.getElementById("status");
      return !!(el && el.dataset.state && el.dataset.state !== "busy");
    })()`);
    if (done) break;
    await popCdp.eval(`document.getElementById("capture").click()`);
    await sleep(500);
  }

  const statusText = await waitFor(async () => {
    const s = await popCdp.eval(`(() => {
      const el = document.getElementById("status");
      if (!el || !el.dataset.state || el.dataset.state === "busy") return "";
      return JSON.stringify({ text: el.textContent, state: el.dataset.state, bad: el.classList.contains("bad") });
    })()`);
    return s ? JSON.parse(s) : null;
  }, "popup status result", 40, 250);
  console.log("popup status   :", JSON.stringify(statusText));
  if (statusText.bad || !statusText.text.includes("Ctrl+V")) {
    throw new Error("popup capture failed: " + statusText.text);
  }
  const pageStillUnfocused = await pageCdp.eval(`document.hasFocus()`);
  if (pageStillUnfocused) {
    throw new Error("page regained focus during the popup capture; the regression path was not exercised");
  }

  const clip2 = readClipboardHtml();
  assertPayloadFeatures("popup", decodePayload(clip2), borderComputed, viewport);
  await browser.send("Target.closeTarget", { targetId: popupTarget.id }).catch(() => {});

  if (SAVE_CLIP) {
    fs.mkdirSync(path.dirname(SAVE_CLIP), { recursive: true });
    fs.writeFileSync(SAVE_CLIP, clip2);
    console.log("saved clipboard payload for Figma paste test:", SAVE_CLIP);
  }

  console.log("\nPASS: unpacked extension -> no auto-injection -> Ctrl+Shift+E + action popup click (page unfocused) -> Windows clipboard verified");
  sw.close();
  pageCdp.close();
  popCdp.close();
  browser.close();
  cleanup(0);
}

main().catch((e) => {
  console.error("FAILED:", e.message);
  cleanup(1);
});
