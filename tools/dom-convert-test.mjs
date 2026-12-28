// Unit-test dom-to-scene.js di Chromium headless (tanpa Figma, tanpa GUI).
//
// Jalankan: node tools/dom-convert-test.mjs
//
// Fokusnya kasus yang bisa membuat teks hilang, dobel, atau salah tempat di
// converter â€” bukan hal yang sudah terbukti di Figma.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HTTP_PORT = 8796;
const CDP_PORT = 9342;

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>
  body { margin: 0; font: 15px/1.4 sans-serif; }
  .prose { width: 260px; }
  .card { width: 300px; background: #fff; padding: 12px; border-radius: 8px; }
  .li { display: list-item; }
  .badge { background: #1e6f50; color: #fff; border-radius: 10px; padding: 2px 8px; }
</style></head><body>
  <div id="root">
    <p id="p1" class="prose">Click <a href="#">here</a> to go and <b>read</b> more.</p>
    <li id="li1">Parent item<ul><li>Child item</li></ul></li>
    <div id="mixed" class="card">Own label <span class="badge">New</span></div>
  <div id="bordered" class="card" style="border: 2px solid #336699; background: rgba(255, 0, 0, 0.5); opacity: 0.8;">
    <span style="display:block;">Inside</span>
  </div>
  <div id="mixedborder" class="card" style="border: 2px solid #333; border-left-width: 5px;">
    <span style="display:block;">Asym</span>
  </div>
  <div id="wrap" style="width: 300px;">
    <p class="prose">Plain wrapper child text</p>
  </div>
  </div>
</body></html>`;

const server = http.createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(PAGE);
});
await new Promise((r) => server.listen(HTTP_PORT, "127.0.0.1", r));

const chromeCandidates = [
  process.env.CHROME_PATH,
  process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "ms-playwright/chromium-1259/chrome-win64/chrome.exe"),
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].filter(Boolean);
const chrome = chromeCandidates.find((p) => fs.existsSync(p)) || chromeCandidates[0];
const prof = path.join(process.env.TEMP, "opencode", `dom-test-${Date.now()}`);
const proc = spawn(chrome, [
  `--remote-debugging-port=${CDP_PORT}`,
  `--user-data-dir=${prof}`,
  "--headless=new",
  "--no-first-run",
  "--disable-gpu",
  `http://127.0.0.1:${HTTP_PORT}/`,
], { stdio: "ignore" });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function targets() {
  return (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
}

let ws, msgId = 0;
const pending = new Map();
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++msgId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function evalJs(expression) {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
  return r.result.value;
}

let code = 1;
try {
  let list = null;
  for (let i = 0; i < 80; i++) {
    try { list = await targets(); if (list.some((t) => t.type === "page")) break; } catch {}
    await sleep(250);
  }
  const page = list.find((t) => t.type === "page");
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  ws.addEventListener("message", (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const { resolve, reject } = pending.get(m.id);
      pending.delete(m.id);
      m.error ? reject(new Error(m.error.message)) : resolve(m.result);
    }
  });
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Page.navigate", { url: `http://127.0.0.1:${HTTP_PORT}/` });
  for (let i = 0; i < 40; i++) {
    await sleep(200);
    if ((await evalJs("location.pathname + ':' + document.readyState")) === "/:complete") break;
  }

  const src = fs.readFileSync(path.join(ROOT, "extension/dom-to-scene.js"), "utf8");
  await evalJs(`${src}; true`);
  const results = await evalJs(`(() => {
    const win = window;
    const grab = (sel) => win.CodeToFrame.sceneFromElement(document.querySelector(sel)).scene;
    const texts = (s) => JSON.stringify(s).match(/"characters":"[^"]*"/g) || [];
    return {
      p1: grab("#p1"),
      li1: grab("#li1"),
      mixed: grab("#mixed"),
      tree: grab("#root"),
      wrap: grab("#wrap"),
      all: texts,
    };
  })()`);

  const assert = (cond, msg) => { if (!cond) throw new Error(msg); };

  const p1Text = JSON.stringify(results.p1);
  assert(p1Text.includes("Click here to go and read more."), `p1 text wrong: ${p1Text}`);

  const li1Text = JSON.stringify(results.li1);
  assert(li1Text.includes("Parent item"), "li1 lost its own label");
  assert(li1Text.includes("Child item"), "li1 lost nested list text");
  assert(li1Text.includes('"frame"'), `li1 with nested list should be a frame, got ${li1Text.slice(0, 200)}`);

  const mixedText = JSON.stringify(results.mixed);
  const labelCount = (mixedText.match(/Own label/g) || []).length;
  assert(labelCount === 1, `Own label appeared ${labelCount} times, expected once: ${mixedText}`);
  assert(mixedText.includes("New"), "badge label missing");

  const rootChildren = results.tree.elements[0].frame.children;
  const byName = (name) =>
    rootChildren.map((c) => c.frame || c.rect).find((n) => n && n.name === name);

  const target = byName("div#bordered");
  assert(target, `bordered child frame not found: ${rootChildren.map((c) => (c.frame || c.rect || c.text)?.name || "text").join(",")}`);
  assert(target.stroke === "#336699" && target.strokeWidth === 2, `stroke wrong: ${target.stroke} ${target.strokeWidth}`);
  assert(/^#[0-9a-f]{8}$/.test(target.fill) && target.fill.endsWith("80"), `translucent fill hex wrong: ${target.fill}`);
  assert(Math.abs(target.opacity - 0.8) < 0.01, `opacity wrong: ${target.opacity}`);

  const asym = byName("div#mixedborder");
  assert(asym && !asym.stroke, `non-uniform border must be skipped, got ${JSON.stringify(asym)}`);

  const wrapChildren = results.wrap.elements[0].frame.children;
  assert(wrapChildren.length === 1, "plain wrapper should have one child");
  assert(wrapChildren[0].text && wrapChildren[0].frame === undefined, "single text child stays text");
  assert(results.wrap.elements[0].frame.fill === "#ffffff", "root surface defaults to white");

  // Placement: text nodes carry a measured baseline and snug pill labels center
  // themselves instead of sticking to left padding with a wider fallback font.
  const mixedKids = results.mixed.elements[0].frame.children;
  const badgeFrame = mixedKids.map((c) => c.frame).find((f) => f && f.name === "span.badge");
  assert(badgeFrame, "badge frame not found in tree");
  const badgeText = badgeFrame.children.map((c) => c.text).find(Boolean);
  assert(badgeText && badgeText.align === "center" && badgeText.width > 0,
    `snug badge label should be centered with width: ${JSON.stringify(badgeText)}`);
  for (const t of [badgeText, ...mixedKids.map((c) => c.text).filter(Boolean)]) {
    assert(typeof t.baseline === "number" && t.baseline > 0 && t.baseline < t.size * 1.5,
      `text baseline must be measured ascent, got ${JSON.stringify(t.baseline)}`);
  }

  console.log("PASS dom-convert-test: inline text kept once, nested list kept, badge centered, baseline measured");
  code = 0;
} catch (e) {
  console.error("FAIL:", e.message);
} finally {
  try { ws?.close(); } catch {}
  proc.kill();
  server.close();
}
process.exit(code);

