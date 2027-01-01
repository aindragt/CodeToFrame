// Unit-test dom-to-scene.js di Chromium headless (tanpa Figma, tanpa GUI).
//
// Jalankan: node tools/dom-convert-test.mjs
//
// Fokusnya kasus yang bisa membuat teks hilang, dobel, atau salah tempat di
// converter â€” bukan hal yang sudah terbukti di Figma.

import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HTTP_PORT = 8796;
const CROSS_PORT = 8797;
const CDP_PORT = 9342;

const FONT_DIR = path.join(ROOT, "crates/core/assets/fonts");
const FONT_FILES = {
  "sans-var.woff2": "SourceSans3-Variable-subset.woff2",
  "sans-400.woff": "SourceSans3-Regular-subset.woff",
  "sans-700.ttf": "SourceSans3-Wght700-subset.ttf",
  "sans-400.ttf": "SourceSans3-Wght400-subset.ttf",
  "cross-400.woff2": "SourceSans3-Regular-subset.woff2",
  "cross-700.otf": "SourceSans3-Regular-subset.otf",
};
const fontSha = (name) =>
  crypto.createHash("sha1").update(fs.readFileSync(path.join(FONT_DIR, FONT_FILES[name]))).digest("hex");

// Cross-origin stylesheet (served from CROSS_PORT): CSSOM is closed to the
// page, so the extension has to fetch the text and parse @font-face itself.
// The nested @media block and the local() source exercise that parser.
const CROSS_CSS = `/* cross-origin page fonts */
@font-face {
  font-family: "CrossFont";
  src: local("Cross Local"), url("http://127.0.0.1:${CROSS_PORT}/fonts/cross-400.woff2") format("woff2");
  font-weight: 400;
  font-style: normal;
}
@media screen {
  @font-face {
    font-family: "CrossFont";
    src: url("/fonts/cross-700.otf") format("opentype");
    font-weight: 700;
  }
}
`;

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>
  body { margin: 0; font: 15px/1.4 sans-serif; }
  .prose { width: 260px; }
  .card { width: 300px; background: #fff; padding: 12px; border-radius: 8px; }
  .li { display: list-item; }
  .badge { background: #1e6f50; color: #fff; border-radius: 10px; padding: 2px 8px; }
  @font-face { font-family: "PageVar"; src: url("/fonts/sans-var.woff2") format("woff2"); font-weight: 200 900; font-style: normal; }
  @font-face { font-family: "PageStatic"; src: local("Nope"), url("/fonts/sans-400.woff") format("woff"); font-weight: 400; }
  @font-face { font-family: "PageStatic"; src: url("/fonts/sans-700.ttf") format("truetype"); font-weight: 700; }
  @font-face { font-family: "PageItalic"; src: url("/fonts/sans-400.ttf") format("truetype"); font-style: italic; font-weight: 400; }
  .fontrow { margin: 0; font-size: 20px; }
  .pseudohost { position: relative; width: 180px; height: 40px; padding: 10px; background: #eeeeee; }
  .pseudohost::after { content: ""; position: absolute; left: 0; right: 0; bottom: 0; height: 2px; background: #ff0000; }
  .quotep::before { content: ">> "; }
  .badgep { position: relative; width: 120px; height: 28px; background: #fafafa; }
  .badgep::after { content: attr(data-label); position: absolute; top: 4px; left: 6px; padding: 2px 5px; background: #112233; color: #ffffff; font-size: 12px; line-height: 16px; }
  .icon { width: 24px; height: 24px; display: inline-block; color: #336699; }
  .sprite { display: none; }
</style><link rel="stylesheet" href="http://127.0.0.1:${CROSS_PORT}/cross.css"></head><body>
  <div id="fixedbar" style="position:fixed;top:0;left:0;width:100%;height:40px;background:#112233;"></div>
  <div id="stickyhead" style="position:sticky;top:0;height:30px;background:#445566;">Sticky Head</div>
  <div id="root">
    <p id="p1" class="prose">Click <a href="#">here</a> to go and <b>read</b> more.</p>
    <li id="li1">Parent item<ul><li>Child item</li></ul></li>
    <div id="mixed" class="card">Own label <span class="badge">New</span></div>
    <div id="hiddenwrap" class="card"><span style="display:block;">Visible label</span><div style="display:none"><span>You signed in with another tab</span></div><span style="visibility:hidden;">Hidden word</span><span style="opacity:0;">Ghost word</span><script type="application/json" id="jsonpayload">{"payload":{"codeViewRepoRoute":{"path":"/"}}}</script></div>
    <div id="hiddenblock" class="card"><p style="display:none;">Never painted</p><p>After hidden</p></div>
    <react-partial id="partial" style="display:block;"><script type="application/json">{"props":{"docsUrl":"https://example.test"}}</script></react-partial>
    <div id="srwrap"><a id="srskip" href="#" style="position:absolute; width:1px; height:1px; overflow:hidden; clip:rect(0px, 0px, 0px, 0px);">Skip to content</a>
    <span id="sronly" style="position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%);">Folders and files</span>
    <span id="srtext">Visible sibling</span></div>
  <div id="bordered" class="card" style="border: 2px solid #336699; background: rgba(255, 0, 0, 0.5); opacity: 0.8;">
    <span style="display:block;">Inside</span>
  </div>
  <div id="mixedborder" class="card" style="border: 2px solid #333; border-left-width: 5px;">
    <span style="display:block;">Asym</span>
  </div>
  <div id="dashed" class="card" style="border: 2px dashed #000;">
    <span style="display:block;">Dash</span>
  </div>
  <div id="dotted" class="card" style="border: 3px dotted #123456;">
    <span style="display:block;">Dot</span>
  </div>
  <div id="doubleborder" class="card" style="border: 4px double #000;">
    <span style="display:block;">Double</span>
  </div>
  <div id="mixedstyle" class="card" style="border: 2px solid #000; border-top-style: dashed;">
    <span style="display:block;">Mixed style</span>
  </div>
  <div id="wrap" style="width: 300px;">
    <p class="prose">Plain wrapper child text</p>
  </div>
  <div id="grad" style="width: 200px; height: 80px; background-color: rgb(255, 0, 0); background-image: linear-gradient(135deg, rgba(255, 0, 0, 0.5) 10%, #00ff00 50%, blue); box-shadow: rgba(0, 0, 0, 0.1) 0px 4px 6px -1px, rgba(0, 0, 0, 0.05) 0px 2px 4px 0px inset;"></div>
  <div id="gradcorner" style="width: 200px; height: 100px; background-image: linear-gradient(to bottom right, red, blue 75%, green);"></div>
  <div id="graddefault" style="width: 100px; height: 50px; background-image: linear-gradient(to bottom, red 0%, blue 100%);"></div>
  <div id="radial" style="width: 100px; height: 40px; background-image: radial-gradient(red, blue);"></div>
  <div id="radialoff" style="width: 200px; height: 100px; background-image: radial-gradient(circle 40px at 30px 20px, red, blue 100%);"></div>
  <div id="radialell" style="width: 200px; height: 100px; background-image: radial-gradient(closest-side at 20px 30px, red, yellow 50%, green);"></div>
  <div id="radialcorner" style="width: 200px; height: 100px; background-image: radial-gradient(circle closest-corner at 30px 20px, red, blue);"></div>
  <div id="conic" style="width: 120px; height: 120px; background-image: conic-gradient(from 45deg at 25% 75%, red 0deg, blue 90deg, green);"></div>
  <div id="replinear" style="width: 200px; height: 20px; background-image: repeating-linear-gradient(45deg, red 0 10px, blue 10px 20px);"></div>
  <div id="repradial" style="width: 100px; height: 100px; background-image: repeating-radial-gradient(circle closest-side at 50px 50px, red 0 10px, blue 10px 20px);"></div>
  <div id="hint" style="width: 100px; height: 40px; background-image: linear-gradient(red 10%, 30%, blue 90%);"></div>
  <div id="hintout" style="width: 100px; height: 40px; background-image: linear-gradient(to right, red, 120%, blue);"></div>
  <div id="hintlow" style="width: 100px; height: 40px; background-image: linear-gradient(to right, red, -20%, blue);"></div>
  <div id="hintrep" style="width: 120px; height: 40px; background-image: repeating-linear-gradient(90deg, red 0px 10px, 15px, blue 20px);"></div>
  <div id="oklab" style="width: 100px; height: 40px; background-image: radial-gradient(in oklab, red, blue);"></div>
  <div id="cs-oklab" style="width: 100px; height: 40px; background-image: linear-gradient(in oklab, rgb(255, 0, 0), rgb(0, 0, 255));"></div>
  <div id="cs-oklch-longer" style="width: 100px; height: 40px; background-image: linear-gradient(to right in oklch longer hue, rgb(255, 0, 0), rgb(0, 255, 0));"></div>
  <div id="cs-oklch-inc" style="width: 100px; height: 40px; background-image: linear-gradient(to right in oklch increasing hue, rgb(255, 0, 0), rgb(0, 0, 255));"></div>
  <div id="cs-oklch-dec" style="width: 100px; height: 40px; background-image: linear-gradient(to right in oklch decreasing hue, rgb(255, 0, 0), rgb(0, 0, 255));"></div>
  <div id="cs-hsl" style="width: 100px; height: 40px; background-image: linear-gradient(to right in hsl, rgb(255, 0, 0), rgb(0, 0, 255));"></div>
  <div id="cs-hsl-longer" style="width: 100px; height: 40px; background-image: linear-gradient(to right in hsl longer hue, rgb(255, 0, 0), rgb(0, 0, 255));"></div>
  <div id="cs-hwb" style="width: 100px; height: 40px; background-image: linear-gradient(to right in hwb, rgb(255, 0, 0), rgb(0, 0, 255));"></div>
  <div id="cs-lab" style="width: 100px; height: 40px; background-image: linear-gradient(to right in lab, rgb(255, 0, 0), rgb(0, 0, 255));"></div>
  <div id="cs-lch" style="width: 100px; height: 40px; background-image: linear-gradient(to right in lch, rgb(255, 0, 0), rgb(0, 0, 255));"></div>
  <div id="cs-srgb-linear" style="width: 100px; height: 40px; background-image: linear-gradient(to right in srgb-linear, rgb(255, 0, 0), rgb(0, 0, 255));"></div>
  <div id="cs-p3" style="width: 100px; height: 40px; background-image: linear-gradient(to right in display-p3, rgb(255, 0, 0), rgb(0, 0, 255));"></div>
  <div id="cs-a98" style="width: 100px; height: 40px; background-image: linear-gradient(to right in a98-rgb, rgb(255, 0, 0), rgb(0, 0, 255));"></div>
  <div id="cs-prophoto" style="width: 100px; height: 40px; background-image: linear-gradient(to right in prophoto-rgb, rgb(255, 0, 0), rgb(0, 0, 255));"></div>
  <div id="cs-rec2020" style="width: 100px; height: 40px; background-image: linear-gradient(to right in rec2020, rgb(255, 0, 0), rgb(0, 0, 255));"></div>
  <div id="cs-xyz" style="width: 100px; height: 40px; background-image: linear-gradient(to right in xyz, rgb(255, 0, 0), rgb(0, 0, 255));"></div>
  <div id="cs-hint" style="width: 100px; height: 40px; background-image: linear-gradient(to right in oklab, rgb(255, 0, 0), 25%, rgb(0, 0, 255));"></div>
  <div id="cs-alpha" style="width: 100px; height: 40px; background-image: linear-gradient(to right in oklab, rgba(255, 0, 0, 0.2), rgba(0, 0, 255, 0.8));"></div>
  <div id="cs-gray" style="width: 100px; height: 40px; background-image: linear-gradient(to right in oklch, rgb(128, 128, 128), rgb(0, 0, 255));"></div>
  <div id="cs-lch-gray" style="width: 100px; height: 40px; background-image: linear-gradient(to right in lch, rgb(128, 128, 128), rgb(0, 0, 255));"></div>
  <div id="cs-hsl-longer-hint" style="width: 100px; height: 40px; background-image: linear-gradient(to right in hsl longer hue, rgb(255, 0, 0), 70%, rgb(0, 0, 255));"></div>
  <div id="cs-radial" style="width: 100px; height: 40px; background-image: radial-gradient(in oklch, rgb(255, 0, 0), rgb(0, 0, 255));"></div>
  <div id="cs-conic" style="width: 120px; height: 120px; background-image: conic-gradient(from 90deg in oklab, rgb(255, 0, 0), rgb(0, 0, 255));"></div>
  <div id="gradmulti" style="width: 100px; height: 40px; background-image: radial-gradient(circle at 20% 20%, red, blue), conic-gradient(from 90deg, red, blue), linear-gradient(red, blue);"></div>
  <div id="imgs">
    <img id="img1" src="/pixel.png" style="width: 40px; height: 30px; object-fit: contain;">
    <img id="img2" src="/pixel.png" style="width: 40px; height: 30px;">
    <img id="imgbroken" src="/missing.png" style="width: 40px; height: 30px;">
    <img id="imgbg" src="/pixel.png" style="width: 20px; height: 20px; background: #ff0000;">
    <div id="bgcover" style="width: 120px; height: 60px; background-image: url('/pixel.png'); background-size: cover; background-repeat: no-repeat;"></div>
    <div id="bgtile" style="width: 120px; height: 60px; background-image: url('/pixel.png');"></div>
    <div id="bgstretch" style="width: 120px; height: 60px; background-image: url('/pixel.png'); background-size: 100% 100%; background-repeat: no-repeat;"></div>
    <div id="bgstack" style="width: 120px; height: 60px; background-color: #102030; background-image: linear-gradient(to right, rgba(255,0,0,0.5), rgba(0,0,255,0.5)), url('/pixel.png'); background-size: 100% 100%, contain; background-repeat: no-repeat;"></div>
    <div id="sprite" style="width: 10px; height: 10px; background-image: url('/sprite.png'); background-size: 20px 10px; background-position: -10px 0; background-repeat: no-repeat;"></div>
    <div id="strip" style="width: 60px; height: 20px; background-image: url('/strip.png'); background-size: 1px 4px; background-position: 50% 100%; background-repeat: repeat-x;"></div>
    <input id="searchinp" type="text" placeholder="Search this site" style="width: 170px; height: 24px; padding: 4px 0 0 12px; border: 0; background: #ffffff; font: 10px Arial; color: #787878;">
    <input id="pwinp" type="password" value="hunter2" style="width: 120px; height: 24px; padding: 4px 0 0 12px; border: 0; background: #ffffff; font: 10px Arial; color: #111111;">
    <input id="goimg" type="image" src="/sprite.png" style="width: 20px; height: 10px; border: 0; padding: 0;">
  </div>
  <p id="fvar400" class="fontrow" style="font-family: 'PageVar', sans-serif; font-weight: 400;">AVToea.</p>
  <p id="fvar700" class="fontrow" style="font-family: 'PageVar', sans-serif; font-weight: 700;">AVToea.</p>
  <p id="fstatic" class="fontrow" style="font-family: PageStatic, sans-serif; font-weight: 700;">AVToea.</p>
  <p id="ffallback" class="fontrow" style="font-family: 'PageStatic', 'PageVar', sans-serif; font-weight: 400;">AVToea.</p>
  <p id="fitalic" class="fontrow" style="font-family: PageItalic, sans-serif; font-style: italic;">AVToea.</p>
  <p id="fitalicfake" class="fontrow" style="font-family: 'PageVar', sans-serif; font-style: italic;">AVToea.</p>
  <p id="fcross" class="fontrow" style="font-family: 'CrossFont', sans-serif; font-weight: 400;">AVToea.</p>
  <p id="fcross700" class="fontrow" style="font-family: 'CrossFont', sans-serif; font-weight: 700;">AVToea.</p>
  <p id="fmissing" class="fontrow" style="font-family: 'NoSuchFont', sans-serif;">AVToea.</p>
  <div id="mixedcolors" style="box-sizing: border-box; width: 100px; height: 30px; background: #ffffff; border-top: 3px solid #ff0000; border-right: 1px solid #00ff00; border-bottom: 0; border-left: 2px solid #0000ff;"></div>
  <div id="outlinebox" style="width: 80px; height: 30px; background: #eeeeee; outline: 2px solid #ff00ff; outline-offset: 3px;"></div>
  <div id="pseudowrap"><div id="pseudohost" class="pseudohost"></div></div>
  <div id="badgewrap"><div id="badgep" class="badgep" data-label="Beta"></div></div>
  <p id="quotep" class="quotep" style="margin: 0;">Hello</p>
  <p id="lsdeco" style="margin: 0; letter-spacing: 1.5px; text-decoration: underline;">Tracked</p>
  <p id="brtext" style="width: 260px; margin: 0;">First line<br>Second line<br><br>After gap</p>
  <div id="prewrap" style="width: 300px;"><pre id="pretext" style="margin: 0; font: 13px/1.4 monospace;">  two spaces
second line
</pre></div>
  <svg class="sprite" xmlns="http://www.w3.org/2000/svg"><symbol id="sym-square" viewBox="0 0 16 16"><rect width="16" height="16"/></symbol></svg>
  <div id="svgwrap" style="width: 200px; height: 40px; background: #ffffff;">
    <svg id="icon1" class="icon" viewBox="0 0 24 24" fill="currentColor"><path d="M2 2h20v20H2z"/></svg>
    <svg id="icon2" width="16" height="16" viewBox="0 0 16 16" fill="#cc0000"><use href="#sym-square"/></svg>
    <svg id="icon3" width="16" height="16" viewBox="0 0 16 16"><defs><linearGradient id="g1"><stop offset="0" stop-color="#ff0000"/><stop offset="1" stop-color="#0000ff"/></linearGradient></defs><rect width="16" height="16" fill="url(#g1)"/></svg>
  </div>
  <div id="svgshapes" style="width: 300px; height: 60px; background: #ffffff;">
    <svg id="sh-curve" width="24" height="24" viewBox="0 0 24 24"><path d="M2 12C2 6 22 6 22 12" fill="none" stroke="#111111" stroke-width="2" stroke-linecap="round"/></svg>
    <svg id="sh-rect" width="24" height="24" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="10" fill="#00cc00"/></svg>
    <svg id="sh-circle" width="24" height="24" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8" fill="#0000cc"/></svg>
    <svg id="sh-line" width="24" height="24" viewBox="0 0 24 24"><line x1="2" y1="20" x2="22" y2="4" stroke="#cc00cc" stroke-width="1.5"/></svg>
    <svg id="sh-poly" width="24" height="24" viewBox="0 0 24 24"><polygon points="4,20 12,4 20,20" fill="#cc8800"/></svg>
    <svg id="sh-open" width="24" height="24" viewBox="0 0 24 24"><polyline points="2,12 12,2 22,12" fill="none" stroke="#0088cc" stroke-width="2"/></svg>
    <svg id="sh-hole" width="24" height="24" viewBox="0 0 24 24"><path d="M3 3h18v18H3z M8 8v8h8V8z" fill="#222222" fill-rule="evenodd"/></svg>
    <svg id="sh-group" width="24" height="24" viewBox="0 0 24 24"><g transform="translate(2 2)" fill="#880000"><rect width="6" height="6"/><rect x="8" width="6" height="6"/></g></svg>
    <svg id="sh-link" width="16" height="16" viewBox="0 0 16 16" fill="#111111"><path d="m7.775 3.275 1.25-1.25a3.5 3.5 0 1 1 4.95 4.95l-2.5 2.5a3.5 3.5 0 0 1-4.95 0 .751.751 0 0 1 .018-1.042.751.751 0 0 1 1.042-.018 1.998 1.998 0 0 0 2.83 0l2.5-2.5a2.002 2.002 0 0 0-2.83-2.83l-1.25 1.25a.751.751 0 0 1-1.042-.018.751.751 0 0 1-.018-1.042Zm-4.69 9.64a1.998 1.998 0 0 0 2.83 0l1.25-1.25a.751.751 0 0 1 1.042.018.751.751 0 0 1 .018 1.042l-1.25 1.25a3.5 3.5 0 1 1-4.95-4.95l2.5-2.5a3.5 3.5 0 0 1 4.95 0 .751.751 0 0 1-.018 1.042.751.751 0 0 1-1.042.018 1.998 1.998 0 0 0-2.83 0l-2.5 2.5a1.998 1.998 0 0 0 0 2.83Z"/></svg>
    <svg id="sh-book" width="16" height="16" viewBox="0 0 16 16" fill="#111111"><path d="M0 1.75A.75.75 0 0 1 .75 1h4.253c1.227 0 2.317.59 3 1.501A3.743 3.743 0 0 1 11.006 1h4.245a.75.75 0 0 1 .75.75v10.5a.75.75 0 0 1-.75.75h-4.507a2.25 2.25 0 0 0-1.591.659l-.622.621a.75.75 0 0 1-1.06 0l-.622-.621A2.25 2.25 0 0 0 5.258 13H.75a.75.75 0 0 1-.75-.75Zm7.251 10.324.004-5.073-.002-2.253A2.25 2.25 0 0 0 5.003 2.5H1.5v9h3.757a3.75 3.75 0 0 1 1.994.574ZM8.755 4.75l-.004 7.322a3.752 3.752 0 0 1 1.992-.572H14.5v-9h-3.495a2.25 2.25 0 0 0-2.25 2.25Z"/></svg>
  </div>
  <div id="svgfallback" style="width: 200px; height: 40px; background: #ffffff;">
    <svg id="fb-opacity" width="16" height="16" viewBox="0 0 16 16" opacity="0.5"><rect width="16" height="16" fill="#000000"/></svg>
    <svg id="fb-rotate" width="16" height="16" viewBox="0 0 16 16"><rect width="16" height="16" fill="#000000" transform="rotate(45 8 8)"/></svg>
    <svg id="fb-text" width="16" height="16" viewBox="0 0 16 16"><text x="2" y="12">A</text></svg>
    <svg id="fb-mask" width="16" height="16" viewBox="0 0 16 16"><defs><clipPath id="cp"><rect width="8" height="8"/></clipPath></defs><rect width="16" height="16" fill="#000000" clip-path="url(#cp)"/></svg>
    <svg id="fb-openfill" width="16" height="16" viewBox="0 0 16 16"><path d="M2 2 L14 2 L8 14" fill="#000000"/></svg>
  </div>
  <div id="svgraster"><img id="imgsvg" src="/icon.svg" style="width: 24px; height: 24px;"></div>
</body></html>`;

// 1x1 white PNG used by the image fixtures.
const PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);

const crcTable = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const pngChunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};
// Minimal RGBA PNG encoder so fixtures can be multi-pixel (sprites, strips).
const makePng = (w, h, rgbaAt) => {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b, a] = rgbaAt(x, y);
      const o = y * (w * 4 + 1) + 1 + x * 4;
      raw[o] = r; raw[o + 1] = g; raw[o + 2] = b; raw[o + 3] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlib.deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
};
// 20x10 sprite sheet: left half red, right half blue.
const SPRITE_PNG = makePng(20, 10, (x) => (x < 10 ? [255, 0, 0, 255] : [0, 0, 255, 255]));
// 1x4 green strip (the "1px gradient pinned to the bottom" shape).
const STRIP_PNG = makePng(1, 4, () => [0, 128, 0, 255]);

// 16x16 SVG (green square) for the external-SVG crispness test.
const ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16"><rect width="16" height="16" fill="#00aa00"/></svg>';

const fontRoute = (name) =>
  name && FONT_FILES[name] ? fs.readFileSync(path.join(FONT_DIR, FONT_FILES[name])) : null;

const server = http.createServer((req, res) => {
  if (req.url === "/pixel.png") {
    res.writeHead(200, { "content-type": "image/png" });
    res.end(PIXEL_PNG);
    return;
  }
  if (req.url === "/sprite.png") {
    res.writeHead(200, { "content-type": "image/png" });
    res.end(SPRITE_PNG);
    return;
  }
  if (req.url === "/strip.png") {
    res.writeHead(200, { "content-type": "image/png" });
    res.end(STRIP_PNG);
    return;
  }
  if (req.url === "/icon.svg") {
    res.writeHead(200, { "content-type": "image/svg+xml; charset=utf-8" });
    res.end(ICON_SVG);
    return;
  }
  const font = req.url.startsWith("/fonts/") ? fontRoute(req.url.slice("/fonts/".length)) : null;
  if (font) {
    res.writeHead(200, { "content-type": "font/woff2" });
    res.end(font);
    return;
  }
  if (req.url !== "/") {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
    return;
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(PAGE);
});
await new Promise((r) => server.listen(HTTP_PORT, "127.0.0.1", r));

// Second origin: the stylesheet is readable by the page's <link>, but its
// CSSOM is not, so the extension must fetch and parse the CSS text. Font
// fetches from the page need CORS, exactly like fonts.gstatic.com.
const crossServer = http.createServer((req, res) => {
  const cors = { "access-control-allow-origin": "*" };
  if (req.url === "/cross.css") {
    res.writeHead(200, { "content-type": "text/css; charset=utf-8", ...cors });
    res.end(CROSS_CSS);
    return;
  }
  const font = req.url.startsWith("/fonts/") ? fontRoute(req.url.slice("/fonts/".length)) : null;
  if (font) {
    res.writeHead(200, { "content-type": "font/woff2", ...cors });
    res.end(font);
    return;
  }
  res.writeHead(404, { "content-type": "text/plain", ...cors });
  res.end("not found");
});
await new Promise((r) => crossServer.listen(CROSS_PORT, "127.0.0.1", r));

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
  const results = await evalJs(`(async () => {
    const win = window;
    const grab = (sel) => win.CodeToFrame.sceneFromElement(document.querySelector(sel)).scene;
    const texts = (s) => JSON.stringify(s).match(/"characters":"[^"]*"/g) || [];
    await new Promise((res) => { const i = new Image(); i.onload = res; i.onerror = res; i.src = "/pixel.png"; });
    const imgs = await win.CodeToFrame.captureScene(document.querySelector("#imgs"), {});
    const cap = async (sel) => {
      const r = await win.CodeToFrame.captureScene(document.querySelector(sel), {});
      return { scene: r.scene, stats: r.stats };
    };
    const svgwrap = await cap("#svgwrap");
    const samplePng = async (scene, name) => {
      const el = (scene.elements[0].frame.children || []).map((c) => c.rect).find((r) => r && r.name === name);
      if (!el || !el.layers || !el.layers[0]) return null;
      const img = new Image();
      await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = "data:image/png;base64," + scene.images[el.layers[0].hash]; });
      const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
      const ctx = c.getContext("2d"); ctx.drawImage(img, 0, 0);
      const d = ctx.getImageData(Math.floor(img.width / 2), Math.floor(img.height / 2), 1, 1).data;
      return { w: img.width, h: img.height, rgba: [d[0], d[1], d[2], d[3]] };
    };
    const truncBox = document.createElement("div");
    truncBox.style.cssText = "position:absolute;left:0;top:0;width:400px;height:400px;";
    for (let i = 0; i < 2150; i++) {
      const d = document.createElement("span");
      d.style.cssText = "display:inline-block;width:4px;height:4px;background:#123456;";
      truncBox.appendChild(d);
    }
    document.body.appendChild(truncBox);
    const trunc = await win.CodeToFrame.captureScene(truncBox, {});
    truncBox.remove();
    const deepBox = document.createElement("div");
    deepBox.style.cssText = "width:50px;height:50px;";
    let deepCur = deepBox;
    for (let i = 0; i < 40; i++) {
      const d = document.createElement("div");
      d.style.cssText = "width:100%;height:100%;";
      deepCur.appendChild(d);
      deepCur = d;
    }
    const deepLeaf = document.createElement("div");
    deepLeaf.style.cssText = "width:10px;height:10px;background:#abcdef;";
    deepCur.appendChild(deepLeaf);
    document.body.appendChild(deepBox);
    const deep = await win.CodeToFrame.captureScene(deepBox, {});
    deepBox.remove();
    // Whole-page ("viewport") capture: root = document.body. The fixture page
    // is taller than the headless viewport, has a fixed bar at the very start
    // of <body> and a sticky subheader.
    const bodyView = win.CodeToFrame.sceneFromElement(document.body);
    const bodyOptOut = win.CodeToFrame.sceneFromElement(document.body, { viewport: false });
    const withFrame = async (srcdoc) => {
      const f = document.createElement("iframe");
      f.style.cssText = "width:300px;height:150px;border:0;display:block;";
      f.srcdoc = srcdoc;
      document.body.appendChild(f);
      await new Promise((res) => f.addEventListener("load", res, { once: true }));
      const s = win.CodeToFrame.sceneFromElement(f.contentDocument.body).scene;
      f.remove();
      return s;
    };
    const smallPage = await withFrame('<!doctype html><body style="margin:0;background:#fafafa"><p>Short</p></body>');
    const widePage = await withFrame('<!doctype html><body style="margin:0"><div style="width:700px;height:50px;background:#00aa00"></div></body>');
    const bothPage = await withFrame('<!doctype html><body style="margin:0"><div style="width:700px;height:900px;background:#00aa00"></div></body>');
    const imgKids = imgs.scene.elements[0].frame.children;
    const imgNode = (n) => imgKids.map((c) => c.rect || c.frame).find((k) => k && k.name === n);
    const sampleLayer = async (layer) => {
      const img = new Image();
      await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = "data:image/png;base64," + imgs.scene.images[layer.hash]; });
      const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
      const ctx = c.getContext("2d"); ctx.drawImage(img, 0, 0);
      const d = ctx.getImageData(Math.floor(img.width / 4), Math.floor(img.height / 2), 1, 1).data;
      return { w: img.width, h: img.height, rgba: [d[0], d[1], d[2], d[3]] };
    };
    const firstRect = (node) => node && node.children && node.children[0] && node.children[0].rect;
    const spriteRect = firstRect(imgNode("div#sprite"));
    const stripRect = firstRect(imgNode("div#strip"));
    const goimgNode = imgNode("input#goimg");
    const imgExtra = {
      spriteRect,
      stripRect,
      goimgLayer: goimgNode && goimgNode.layers ? goimgNode.layers[0] : null,
      spriteSample: spriteRect ? await sampleLayer(spriteRect.layers[0]) : null,
      stripSample: stripRect ? await sampleLayer(stripRect.layers[0]) : null,
      goimgSample: goimgNode && goimgNode.layers ? await sampleLayer(goimgNode.layers[0]) : null,
    };
    return {
      bodyView: {
        scene: bodyView.scene,
        vp: {
          iw: innerWidth, ih: innerHeight,
          cw: document.documentElement.clientWidth, ch: document.documentElement.clientHeight,
          sw: document.documentElement.scrollWidth, sh: document.documentElement.scrollHeight,
        },
      },
      bodyOptOut: { height: bodyOptOut.scene.elements[0].frame.height, scroll: bodyOptOut.scene.elements[0].frame.scroll, bodyH: document.body.getBoundingClientRect().height },
      smallPage: smallPage.elements[0].frame,
      widePage: widePage.elements[0].frame,
      bothPage: bothPage.elements[0].frame,
      svgwrap,
      svgshapes: await cap("#svgshapes"),
      svgfallback: await cap("#svgfallback"),
      svgPixels: { icon2: await samplePng(svgwrap.scene, "svg#icon2"), icon3: await samplePng(svgwrap.scene, "svg#icon3") },
      svgraster: await cap("#svgraster"),
      pseudowrap: grab("#pseudowrap"),
      badgewrap: grab("#badgewrap"),
      quotep: grab("#quotep"),
      lsdeco: grab("#lsdeco"),
      brtext: grab("#brtext"),
      prewrap: grab("#prewrap"),
      trunc: { elements: trunc.stats.elements, truncated: trunc.stats.truncated },
      deep: { json: JSON.stringify(deep.scene), truncated: deep.stats.truncated, elements: deep.stats.elements },
      fvar400: await cap("#fvar400"),
      fvar700: await cap("#fvar700"),
      fstatic: await cap("#fstatic"),
      ffallback: await cap("#ffallback"),
      fitalic: await cap("#fitalic"),
      fitalicfake: await cap("#fitalicfake"),
      fcross: await cap("#fcross"),
      fcross700: await cap("#fcross700"),
      fmissing: await cap("#fmissing"),
      fontFaces: (await win.CodeToFrame.collectFontFaces(document)).map((f) => ({
        family: f.family, style: f.style, weightMin: f.weightMin, weightMax: f.weightMax,
        urls: f.urls, ranges: f.ranges,
      })),
      p1: grab("#p1"),
      li1: grab("#li1"),
      mixed: grab("#mixed"),
      hiddenwrap: grab("#hiddenwrap"),
      hiddenblock: grab("#hiddenblock"),
      partial: grab("#partial"),
      srwrap: grab("#srwrap"),
      tree: grab("#root"),
      wrap: grab("#wrap"),
      grad: grab("#grad"),
      gradcorner: grab("#gradcorner"),
      graddefault: grab("#graddefault"),
      radial: grab("#radial"),
      radialoff: grab("#radialoff"),
      radialell: grab("#radialell"),
      radialcorner: grab("#radialcorner"),
      conic: grab("#conic"),
      replinear: grab("#replinear"),
      repradial: grab("#repradial"),
      hint: grab("#hint"),
      hintout: grab("#hintout"),
      hintlow: grab("#hintlow"),
      hintrep: grab("#hintrep"),
      oklab: grab("#oklab"),
      csOklab: grab("#cs-oklab"),
      csOklchLonger: grab("#cs-oklch-longer"),
      csOklchInc: grab("#cs-oklch-inc"),
      csOklchDec: grab("#cs-oklch-dec"),
      csHsl: grab("#cs-hsl"),
      csHslLonger: grab("#cs-hsl-longer"),
      csHwb: grab("#cs-hwb"),
      csLab: grab("#cs-lab"),
      csLch: grab("#cs-lch"),
      csSrgbLinear: grab("#cs-srgb-linear"),
      csP3: grab("#cs-p3"),
      csA98: grab("#cs-a98"),
      csProphoto: grab("#cs-prophoto"),
      csRec2020: grab("#cs-rec2020"),
      csXyz: grab("#cs-xyz"),
      csHint: grab("#cs-hint"),
      csAlpha: grab("#cs-alpha"),
      csGray: grab("#cs-gray"),
      csLchGray: grab("#cs-lch-gray"),
      csHslLongerHint: grab("#cs-hsl-longer-hint"),
      csRadial: grab("#cs-radial"),
      csConic: grab("#cs-conic"),
      gradmulti: grab("#gradmulti"),
      imgs: imgs.scene,
      imgExtra,
      imgStats: imgs.stats,
      sha1abc: win.CodeToFrame.sha1Hex(new TextEncoder().encode("abc")),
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

  // Hidden content must not leak into the scene: display:none flashes and
  // <script type="application/json"> payloads were folded into the parent's
  // text run, and visually-hidden (1x1 clipped) labels became text nodes.
  const hw = JSON.stringify(results.hiddenwrap);
  assert(hw.includes("Visible label"), `hiddenwrap lost its visible text: ${hw}`);
  for (const leak of ["You signed in", "Hidden word", "Ghost word", "codeViewRepoRoute"]) {
    assert(!hw.includes(leak), `hidden content leaked into the scene: ${leak}`);
  }
  const hb = JSON.stringify(results.hiddenblock);
  assert(!hb.includes("Never painted") && hb.includes("After hidden"), `display:none block leaked: ${hb}`);
  assert(!JSON.stringify(results.partial).includes("docsUrl"), `JSON script payload leaked: ${JSON.stringify(results.partial)}`);
  const sr = JSON.stringify(results.srwrap);
  assert(sr.includes("Visible sibling"), `sr-only wrapper lost its visible text: ${sr}`);
  assert(!sr.includes("Skip to content"), `sr-only clip-rect text leaked: ${sr}`);
  assert(!sr.includes("Folders and files"), `sr-only clip-path text leaked: ${sr}`);
  assert(!JSON.stringify(results.tree).includes("codeViewRepoRoute") && !JSON.stringify(results.tree).includes("You signed in") && !JSON.stringify(results.tree).includes("Folders and files"),
    "hidden text leaked into the whole tree");

  const rootChildren = results.tree.elements[0].frame.children;
  const byName = (name) =>
    rootChildren.map((c) => c.frame || c.rect).find((n) => n && n.name === name);

  const target = byName("div#bordered");
  assert(target, `bordered child frame not found: ${rootChildren.map((c) => (c.frame || c.rect || c.text)?.name || "text").join(",")}`);
  assert(target.stroke === "#336699" && target.strokeWidth === 2, `stroke wrong: ${target.stroke} ${target.strokeWidth}`);
  assert(/^#[0-9a-f]{8}$/.test(target.fill) && target.fill.endsWith("80"), `translucent fill hex wrong: ${target.fill}`);
  assert(Math.abs(target.opacity - 0.8) < 0.01, `opacity wrong: ${target.opacity}`);

  const asym = byName("div#mixedborder");
  assert(asym && asym.stroke === "#333333" && Array.isArray(asym.borderWidths) &&
    JSON.stringify(asym.borderWidths) === "[2,2,2,5]" && asym.strokeWidth === 5 && asym.borderStyle === undefined,
    `per-side border wrong: ${JSON.stringify(asym && { stroke: asym.stroke, sw: asym.strokeWidth, bw: asym.borderWidths, bs: asym.borderStyle })}`);
  const dashed = byName("div#dashed");
  assert(dashed && dashed.stroke === "#000000" && dashed.strokeWidth === 2 && dashed.borderStyle === "dashed" && dashed.borderWidths === undefined,
    `dashed border wrong: ${JSON.stringify(dashed && { stroke: dashed.stroke, sw: dashed.strokeWidth, bw: dashed.borderWidths, bs: dashed.borderStyle })}`);
  const dotted = byName("div#dotted");
  assert(dotted && dotted.stroke === "#123456" && dotted.strokeWidth === 3 && dotted.borderStyle === "dotted",
    `dotted border wrong: ${JSON.stringify(dotted && { stroke: dotted.stroke, sw: dotted.strokeWidth, bs: dotted.borderStyle })}`);
  // Mixed colours/styles, `double` and outlines cannot be one Figma stroke
  // (single paint per box), so they become bar rect children of a frame.
  // byName already unwraps the frame/rect wrapper, so bars are direct children.
  const rectKids = (node) => ((node && node.children) || []).map((c) => c.rect).filter(Boolean);
  const barsOf = (node) => rectKids(node).filter((r) => /^(border|outline)-/.test(r.name));
  const doubleb = byName("div#doubleborder");
  const dblBars = barsOf(doubleb);
  const dblTop = dblBars.filter((b) => b.name === "border-top");
  assert(doubleb && !doubleb.stroke && dblBars.length === 8 && dblTop.length === 2,
    `double border should be a frame with 8 bars, got ${JSON.stringify(dblBars)}`);
  assert(Math.abs(dblTop[0].height - 4 / 3) < 0.02 && dblTop[0].y === 0 && Math.abs(dblTop[1].y - 8 / 3) < 0.02 && dblTop[0].fill === "#000000",
    `double border bar geometry wrong: ${JSON.stringify(dblTop)}`);
  const mixedstyle = byName("div#mixedstyle");
  const msBars = barsOf(mixedstyle);
  assert(mixedstyle && !mixedstyle.stroke && msBars.length === 4 &&
    msBars.some((b) => b.name === "border-top") && msBars.some((b) => b.name === "border-left") && msBars[0].fill === "#000000",
    `mixed border styles should be 4 bars, got ${JSON.stringify(msBars)}`);

  const mc = byName("div#mixedcolors");
  const mcBars = barsOf(mc);
  const mcTop = mcBars.find((b) => b.name === "border-top");
  const mcLeft = mcBars.find((b) => b.name === "border-left");
  const mcRight = mcBars.find((b) => b.name === "border-right");
  assert(mc && !mc.stroke && mcBars.length === 3, `mixed-colour border should be a frame of bars: ${JSON.stringify(mc)}`);
  assert(mcTop && mcTop.x === 0 && mcTop.y === 0 && mcTop.width === 100 && mcTop.height === 3 && mcTop.fill === "#ff0000",
    `mixed top bar wrong: ${JSON.stringify(mcTop)}`);
  assert(mcLeft && mcLeft.x === 0 && mcLeft.y === 3 && mcLeft.width === 2 && mcLeft.height === 27 && mcLeft.fill === "#0000ff",
    `mixed left bar wrong: ${JSON.stringify(mcLeft)}`);
  assert(mcRight && mcRight.x === 99 && mcRight.y === 3 && mcRight.width === 1 && mcRight.height === 27 && mcRight.fill === "#00ff00",
    `mixed right bar wrong: ${JSON.stringify(mcRight)}`);
  assert(!mcBars.some((b) => b.name === "border-bottom"), "zero-width bottom side must not draw a bar");

  const obBars = barsOf(byName("div#outlinebox"));
  const obTop = obBars.find((b) => b.name === "outline-top");
  const obLeft = obBars.find((b) => b.name === "outline-left");
  assert(obBars.length === 4 && obTop && obTop.x === -5 && obTop.y === -5 && obTop.width === 90 && obTop.height === 2 && obTop.fill === "#ff00ff" &&
    obLeft && obLeft.x === -5 && obLeft.y === -3 && obLeft.width === 2 && obLeft.height === 36,
    `outline bars wrong: ${JSON.stringify(obBars)}`);

  // Pseudo-elements: positioned boxes become children of the host, inline
  // generated text is folded into the host's own text run in reading order.
  const phHost = (results.pseudowrap.elements[0].frame.children || []).map((c) => c.frame).find((f) => f && f.name === "div#pseudohost");
  const phAfter = phHost && (phHost.children || []).map((c) => c.frame || c.rect).find((n) => n && n.name === "div#pseudohost::after");
  assert(phAfter && phAfter.fill === "#ff0000" && phAfter.width === 200 && phAfter.height === 2 && phAfter.x === 0 && phAfter.y === 58,
    `positioned ::after underline wrong: ${JSON.stringify(phAfter)}`);
  const qp = JSON.stringify(results.quotep);
  assert(qp.includes(">> Hello"), `inline ::before text not folded in reading order: ${qp.slice(0, 400)}`);

  const bpHost = (results.badgewrap.elements[0].frame.children || []).map((c) => c.frame).find((f) => f && f.name === "div#badgep");
  const bpAfter = bpHost && (bpHost.children || []).map((c) => c.frame).find((f) => f && f.name === "div#badgep::after");
  const bpText = bpAfter && (bpAfter.children || []).map((c) => c.text).find(Boolean);
  assert(bpAfter && bpAfter.fill === "#112233" && bpAfter.x === 6 && bpAfter.y === 4 && bpAfter.height === 20 &&
    bpText && bpText.characters === "Beta" && bpText.fill === "#ffffff" && bpText.x === 11 && bpText.y === 6 && bpText.size === 12,
    `attr() ::after badge wrong: ${JSON.stringify(bpAfter)}`);

  // <br> is a real line break; white-space: pre keeps indentation/newlines and
  // never asks the engine to wrap long lines by width.
  const brText = JSON.stringify(results.brtext);
  assert(brText.includes('"characters":"First line\\nSecond line\\n\\nAfter gap"'), `<br> line breaks wrong: ${brText.slice(0, 400)}`);
  const preText = (results.prewrap.elements[0].frame.children || []).map((c) => c.text).find(Boolean);
  assert(preText && preText.characters === "  two spaces\nsecond line" && preText.width === undefined && preText.height > 13 * 1.3,
    `pre text wrong: ${JSON.stringify(preText)}`);

  // Inline <svg>: a simple icon becomes vector layers (computed paint baked,
  // viewBox resolved to CSS px, <path> parsed to a network). <use> sprites and
  // gradient fills stay on the PNG path, and that path still bakes
  // currentColor / <use> / url(#gradient) when forced.
  const swKids = (results.svgwrap.scene.elements[0].frame.children || []).map((c) => c.frame || c.rect).filter(Boolean);
  const icon1 = swKids.find((r) => r.name === "svg#icon1");
  const icon2 = swKids.find((r) => r.name === "svg#icon2");
  const icon3 = swKids.find((r) => r.name === "svg#icon3");
  const v1 = icon1 && icon1.children && icon1.children.map((c) => c.vector).find(Boolean);
  assert(v1, `simple inline svg should have a vector child: ${JSON.stringify(icon1)}`);
  assert(v1.fill === "#336699" && v1.width === 24 && v1.height === 24 && v1.x === 0 && v1.y === 0 &&
    icon1.width === 24 && icon1.height === 24,
    `vector child box/fill wrong: ${JSON.stringify({ v1, icon1 })}`);
  assert(JSON.stringify(v1.vertices) === JSON.stringify([[2, 2], [22, 2], [22, 22], [2, 22], [2, 2]]),
    `vector vertices wrong: ${JSON.stringify(v1.vertices)}`);
  assert(v1.segments.length === 4 && JSON.stringify(v1.segments) === JSON.stringify([{ start: 0, end: 1 }, { start: 1, end: 2 }, { start: 2, end: 3 }, { start: 3, end: 4 }]),
    `vector segments wrong: ${JSON.stringify(v1.segments)}`);
  assert(v1.regions.length === 1 && v1.regions[0].windingRule === 0 && JSON.stringify(v1.regions[0].loops) === "[[0,1,2,3]]",
    `vector region wrong: ${JSON.stringify(v1.regions)}`);

  // Other inline <svg> shapes: each becomes its own vector child of an svg
  // FRAME. Curves carry relative tangents, circle/ellipse are 4 cubics,
  // polyline stays open (no region), a hole is two loops in one even-odd
  // region, and a translated <g> moves its children.
  const shKids = (results.svgshapes.scene.elements[0].frame.children || []).map((c) => c.frame).filter(Boolean);
  const sh = (name) => shKids.find((k) => k.name === `svg#${name}`);
  const shVec = (name) => (sh(name).children || []).map((c) => c.vector).filter(Boolean);
  const curve = shVec("sh-curve")[0];
  assert(shVec("sh-curve").length === 1 && curve.fill === null && curve.stroke === "#111111" && curve.strokeWidth === 2 &&
    curve.strokeCap === "round" && curve.strokeJoin === "miter" && curve.miterLimit === 4 &&
    JSON.stringify(curve.vertices) === "[[2,12],[22,12]]" &&
    JSON.stringify(curve.segments) === JSON.stringify([{ start: 0, end: 1, tStart: [0, -6], tEnd: [0, -6] }]) &&
    curve.regions.length === 0,
    `cubic stroke-<path> wrong: ${JSON.stringify(curve)}`);
  const rectV = shVec("sh-rect")[0];
  assert(JSON.stringify(rectV.vertices) === "[[3,4],[21,4],[21,14],[3,14],[3,4]]" && rectV.segments.length === 4 &&
    JSON.stringify(rectV.segments.map((s) => [s.start, s.end])) === "[[0,1],[1,2],[2,3],[3,4]]" &&
    rectV.regions.length === 1 && JSON.stringify(rectV.regions[0].loops) === "[[0,1,2,3]]" && rectV.fill === "#00cc00",
    `<rect> wrong: ${JSON.stringify(rectV)}`);
  const circleV = shVec("sh-circle")[0];
  const k = Math.round(0.5522847498307936 * 8 * 100) / 100;
  assert(JSON.stringify(circleV.vertices) === JSON.stringify([[20, 12], [12, 20], [4, 12], [12, 4], [20, 12]]) &&
    circleV.segments.length === 4 && circleV.segments.every((s) => s.tStart && s.tEnd) &&
    JSON.stringify(circleV.segments.map((s) => [s.start, s.end])) === "[[0,1],[1,2],[2,3],[3,4]]" &&
    Math.abs(circleV.segments[0].tStart[1] - k) < 0.02 && circleV.regions.length === 1 &&
    JSON.stringify(circleV.regions[0].loops) === "[[0,1,2,3]]" && circleV.fill === "#0000cc",
    `<circle> wrong: ${JSON.stringify(circleV)}`);
  const lineV = shVec("sh-line")[0];
  assert(JSON.stringify(lineV.vertices) === "[[2,20],[22,4]]" && lineV.segments.length === 1 &&
    lineV.segments[0].start === 0 && lineV.segments[0].end === 1 && !lineV.segments[0].tStart &&
    lineV.stroke === "#cc00cc" && lineV.strokeWidth === 1.5 && lineV.regions.length === 0,
    `<line> wrong: ${JSON.stringify(lineV)}`);
  const polyV = shVec("sh-poly")[0];
  assert(JSON.stringify(polyV.vertices) === "[[4,20],[12,4],[20,20],[4,20]]" && polyV.segments.length === 3 &&
    JSON.stringify(polyV.segments.map((s) => [s.start, s.end])) === "[[0,1],[1,2],[2,3]]" &&
    polyV.regions.length === 1 && JSON.stringify(polyV.regions[0].loops) === "[[0,1,2]]" && polyV.fill === "#cc8800",
    `<polygon> wrong: ${JSON.stringify(polyV)}`);
  const openV = shVec("sh-open")[0];
  assert(JSON.stringify(openV.vertices) === "[[2,12],[12,2],[22,12]]" && openV.segments.length === 2 &&
    openV.regions.length === 0 && openV.fill === null && openV.stroke === "#0088cc",
    `<polyline> stroke wrong: ${JSON.stringify(openV)}`);
  const holeV = shVec("sh-hole")[0];
  assert(holeV.regions.length === 1 && holeV.regions[0].windingRule === 1 &&
    JSON.stringify(holeV.regions[0].loops) === "[[0,1,2,3],[4,5,6,7]]" &&
    holeV.vertices.length === 10 && holeV.segments.length === 8 &&
    JSON.stringify(holeV.segments.map((s) => [s.start, s.end])) === "[[0,1],[1,2],[2,3],[3,4],[5,6],[6,7],[7,8],[8,9]]",
    `even-odd hole wrong: ${JSON.stringify(holeV)}`);
  const groupVec = shVec("sh-group");
  assert(groupVec.length === 2 && JSON.stringify(groupVec[0].vertices) === "[[2,2],[8,2],[8,8],[2,8],[2,2]]" &&
    JSON.stringify(groupVec[1].vertices) === "[[10,2],[16,2],[16,8],[10,8],[10,2]]" &&
    JSON.stringify(groupVec[0].segments.map((s) => [s.start, s.end])) === "[[0,1],[1,2],[2,3],[3,4]]" &&
    JSON.stringify(groupVec[0].regions[0].loops) === "[[0,1,2,3]]" &&
    groupVec[0].fill === "#880000" && groupVec[1].fill === "#880000",
    `translated <g> wrong: ${JSON.stringify(groupVec)}`);
  // Octicon paths from the live GitHub page (the v0.5.0 live capture failed
  // here): the path returns to its start within 1e-6 across a 0.005 rounding
  // boundary (octicon-link starts at 7.775, 3.275), so the near-duplicate last
  // vertex must snap onto the first or the engine rejects the loop as not a
  // closed chain of segments.
  const closedLoops = (v) => (v.regions || []).every((rg) => rg.loops.every((lp) => lp.every((si, k) => {
    const a = v.segments[si], b = v.segments[lp[(k + 1) % lp.length]];
    return v.vertices[a.end][0] === v.vertices[b.start][0] && v.vertices[a.end][1] === v.vertices[b.start][1];
  })));
  const linkV = shVec("sh-link")[0];
  assert(linkV && linkV.regions.length === 1 && linkV.regions[0].loops.length === 2 && closedLoops(linkV),
    `octicon-link loops must close after rounding: ${JSON.stringify(linkV && { v: linkV.vertices, s: linkV.segments.length, r: linkV.regions })}`);
  const linkL0 = linkV.regions[0].loops[0];
  const linkLast = linkV.segments[linkL0[linkL0.length - 1]];
  const linkFirst = linkV.segments[linkL0[0]];
  assert(JSON.stringify(linkV.vertices[linkLast.end]) === "[7.78,3.28]" && JSON.stringify(linkV.vertices[linkFirst.start]) === "[7.78,3.28]",
    `octicon-link closing vertex must snap to the first: ${JSON.stringify({ end: linkV.vertices[linkLast.end], start: linkV.vertices[linkFirst.start] })}`);
  const bookV = shVec("sh-book")[0];
  assert(bookV && bookV.regions.length === 1 && bookV.regions[0].loops.length === 3 && closedLoops(bookV),
    `octicon-book loops must close after rounding: ${JSON.stringify(bookV && { s: bookV.segments.length, r: bookV.regions })}`);
  assert(results.svgshapes.stats.vectors === 11 && results.svgshapes.stats.images === 0 && results.svgshapes.stats.elements === 11,
    `svg shapes stats wrong: ${JSON.stringify(results.svgshapes.stats)}`);

  // Anything the vector converter cannot represent exactly stays on the PNG
  // path: element opacity, a rotated shape, <text>, a clip-path/mask and a
  // filled open subpath (SVG fills it closed but strokes it open).
  const fbKids = (results.svgfallback.scene.elements[0].frame.children || []).map((c) => c.rect).filter(Boolean);
  for (const name of ["svg#fb-opacity", "svg#fb-rotate", "svg#fb-text", "svg#fb-mask", "svg#fb-openfill"]) {
    const r = fbKids.find((x) => x.name === name);
    assert(r && r.layers && r.layers[0].kind === "image" && r.layers[0].width === 64 && r.layers[0].height === 64,
      `${name} must fall back to a raster: ${JSON.stringify(r)}`);
  }
  assert(results.svgfallback.stats.vectors === 0 && results.svgfallback.stats.images === 5,
    `fallback stats wrong: ${JSON.stringify(results.svgfallback.stats)}`);
  assert(icon2 && icon2.layers && icon2.layers[0].kind === "image" && icon2.layers[0].width === 64 && icon2.layers[0].height === 64,
    `<use> sprite icon must stay a raster: ${JSON.stringify(icon2)}`);
  assert(icon3 && icon3.layers && icon3.layers[0].kind === "image", `gradient icon must stay a raster: ${JSON.stringify(icon3)}`);
  const iconHashes = [icon2, icon3].map((i) => i.layers[0].hash);
  assert(new Set(iconHashes).size === 2 && iconHashes.every((h) => results.svgwrap.scene.images && results.svgwrap.scene.images[h]),
    `raster inline svg PNG bytes missing: ${JSON.stringify(iconHashes)}`);
  assert(results.svgwrap.stats.vectors === 1 && results.svgwrap.stats.images === 2 && results.svgwrap.stats.elements === 3 && !JSON.stringify(results.svgwrap.scene).includes("<path"),
    `inline svg stats/children wrong: ${JSON.stringify(results.svgwrap.stats)}`);
  // The two raster icons still bake their computed paint: currentColor fill
  // is resolved on the SVG (the svgwrap background is white, so icon2's red
  // fill is only there if computed style was baked) and url(#gradient) works.
  const px2 = results.svgPixels.icon2, px3 = results.svgPixels.icon3;
  assert(px2 && px2.w === 64 && px2.rgba.join(",") === "204,0,0,255", `<use> symbol from hidden sprite not resolved: ${JSON.stringify(px2)}`);
  assert(px3 && px3.rgba[3] === 255 && px3.rgba[0] > 40 && px3.rgba[2] > 40, `internal url(#gradient) fill broken: ${JSON.stringify(px3)}`);

  // External <img src="...svg"> icons are rasterised at 4x (small) too.
  const imgSvg = (results.svgraster.scene.elements[0].frame.children || []).map((c) => c.rect).find((r) => r && r.name === "img#imgsvg");
  assert(imgSvg && imgSvg.layers && imgSvg.layers[0].width === 64 && imgSvg.layers[0].height === 64 && imgSvg.layers[0].mode === "STRETCH",
    `external svg <img> raster wrong: ${JSON.stringify(imgSvg)}`);

  // Limits: more than 2000 elements truncates (and says so), 40 levels deep
  // still converts without truncation.
  assert(results.trunc.truncated === true && results.trunc.elements === 2000, `truncation at 2000 failed: ${JSON.stringify(results.trunc)}`);
  assert(results.deep.truncated === false && results.deep.json.includes("#abcdef") && results.deep.elements >= 41,
    `depth 40 must convert without truncation: ${JSON.stringify({ t: results.deep.truncated, e: results.deep.elements })}`);

  // Whole-page capture = viewport frame + overflowing children + scroll flag.
  {
    const vf = results.bodyView.scene.elements[0].frame;
    const vp = results.bodyView.vp;
    assert(vp.sh > vp.ch, `fixture page must overflow the headless viewport: ${JSON.stringify(vp)}`);
    assert(vf.width === vp.cw && vf.height === vp.ch,
      `viewport frame must be clientWidth x clientHeight: ${JSON.stringify({ w: vf.width, h: vf.height, vp })}`);
    const expectScroll = vp.sw > vp.cw ? "both" : "vertical";
    assert(vf.scroll === expectScroll && vf.clip === true, `viewport frame scroll/clip wrong: ${JSON.stringify({ scroll: vf.scroll, clip: vf.clip, vp })}`);
    assert(Array.isArray(vf.children) && vf.children.length > 0, "viewport frame lost its children");
    const last = vf.children[vf.children.length - 1];
    const fixed = last && (last.rect || last.frame);
    assert(fixed && fixed.name === "div#fixedbar" && fixed.scrollBehavior === "fixed",
      `fixed bar must be hoisted to the LAST child with scrollBehavior fixed: ${JSON.stringify(fixed)}`);
    assert(fixed.x === 0 && fixed.y === 0 && fixed.width === vp.cw && fixed.height === 40,
      `fixed bar keeps viewport coordinates: ${JSON.stringify(fixed)}`);
    const sticky = vf.children.map((c) => c.rect || c.frame).find((n) => n && n.name === "div#stickyhead");
    assert(sticky && sticky.scrollBehavior === "sticky", `sticky subheader must be flagged sticky: ${JSON.stringify(sticky)}`);
    assert(vf.children.filter((c) => (c.rect || c.frame || c.text || {}).scrollBehavior).length === 2,
      "only the fixed and sticky elements carry scrollBehavior");
    assert(results.bodyView.scene.elements[0].frame.fill === "#ffffff", `viewport fill = body background: ${vf.fill}`);
  }
  // viewport:false keeps the old single-frame body capture.
  assert(results.bodyOptOut.scroll === undefined && Math.abs(results.bodyOptOut.height - results.bodyOptOut.bodyH) < 0.01,
    `viewport:false must not frame the page: ${JSON.stringify(results.bodyOptOut)}`);
  // Short page: viewport frame, no scroll, no clip.
  assert(results.smallPage.width === 300 && results.smallPage.height === 150 && results.smallPage.scroll === undefined && results.smallPage.clip === undefined,
    `short page must be a plain viewport frame: ${JSON.stringify({ w: results.smallPage.width, h: results.smallPage.height, s: results.smallPage.scroll, c: results.smallPage.clip })}`);
  assert(results.smallPage.fill === "#fafafa", `short page keeps body background: ${results.smallPage.fill}`);
  // Wider than the viewport: horizontal scroll; wider and taller: both.
  // A horizontal scrollbar eats 15px of the iframe's clientHeight, which is
  // exactly what a real browser viewport reports.
  assert(results.widePage.scroll === "horizontal" && results.widePage.clip === true && results.widePage.width === 300 && results.widePage.height >= 130 && results.widePage.height <= 150,
    `horizontal overflow wrong: ${JSON.stringify({ s: results.widePage.scroll, w: results.widePage.width, h: results.widePage.height, c: results.widePage.clip })}`);
  assert(results.bothPage.scroll === "both" && results.bothPage.clip === true,
    `two-axis overflow wrong: ${JSON.stringify({ s: results.bothPage.scroll, w: results.bothPage.width, h: results.bothPage.height })}`);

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

  // Shadow + linear gradient: CSS values become scene fields the engine turns
  // into DROP_SHADOW effects and GRADIENT_LINEAR paints.
  // grab() makes the element the root frame, so its own box styles live there.
  const grad = results.grad.elements[0].frame;
  assert(grad.fill === "#ff0000", `solid fill under gradient lost: ${grad.fill}`);
  assert(Array.isArray(grad.layers) && grad.layers.length === 1, `gradient layers wrong: ${JSON.stringify(grad.layers)}`);
  const g0 = grad.layers[0];
  assert(g0.kind === "linear" && g0.angle === 135, `gradient angle wrong: ${JSON.stringify(g0)}`);
  assert(g0.stops.length === 3, `gradient stops: ${JSON.stringify(g0.stops)}`);
  assert(g0.stops[0].color === "#ff000080" && g0.stops[0].position === 0.1, `stop 0: ${JSON.stringify(g0.stops[0])}`);
  assert(g0.stops[1].color === "#00ff00" && g0.stops[1].position === 0.5, `stop 1: ${JSON.stringify(g0.stops[1])}`);
  assert(g0.stops[2].position === 1, `stop 2: ${JSON.stringify(g0.stops[2])}`);
  assert(grad.shadows.length === 2, `shadows: ${JSON.stringify(grad.shadows)}`);
  const [s0, s1] = grad.shadows;
  assert(s0.x === 0 && s0.y === 4 && s0.blur === 6 && s0.spread === -1 && s0.color === "#0000001a" && !s0.inset, `shadow 0: ${JSON.stringify(s0)}`);
  assert(s1.x === 0 && s1.y === 2 && s1.blur === 4 && s1.spread === 0 && s1.inset === true, `shadow 1: ${JSON.stringify(s1)}`);

  const gc = results.gradcorner.elements[0].frame;
  const gc0 = gc.layers && gc.layers[0];
  assert(gc0 && gc0.kind === "linear" && Math.abs(gc0.angle - (180 - Math.atan2(100, 200) * 180 / Math.PI)) < 0.02,
    `corner gradient angle: ${JSON.stringify(gc.layers)}`);
  assert(gc0.stops.length === 3 && gc0.stops[1].position === 0.75, `corner stops: ${JSON.stringify(gc0.stops)}`);

  // Chrome serialises `to bottom` as a gradient with no direction token; it
  // must parse as the 180deg default rather than being mistaken for a stop.
  const gd = results.graddefault.elements[0].frame;
  const gd0 = gd.layers && gd.layers[0];
  assert(gd0 && gd0.kind === "linear" && gd0.angle === 180 && gd0.stops.length === 2,
    `default-direction gradient: ${JSON.stringify(gd.layers)}`);

  // radial-gradient(red, blue) on 100x40: default ellipse farthest-corner at
  // the centre -> radii 50*sqrt(2) x 20*sqrt(2).
  const near = (a, b, eps = 0.02) => Math.abs(a - b) <= eps;
  const radial = results.radial.elements[0].frame;
  const r0 = radial.layers && radial.layers[0];
  assert(r0 && r0.kind === "radial" && r0.cx === 50 && r0.cy === 20, `radial default centre: ${JSON.stringify(radial.layers)}`);
  assert(near(r0.rx, 70.71) && near(r0.ry, 28.28), `radial default farthest-corner radii: ${JSON.stringify(r0)}`);
  assert(r0.stops.length === 2 && r0.stops[0].color === "#ff0000" && r0.stops[1].color === "#0000ff" &&
    r0.stops[0].position === 0 && r0.stops[1].position === 1, `radial stops: ${JSON.stringify(r0.stops)}`);

  const ro = results.radialoff.elements[0].frame.layers[0];
  assert(ro.kind === "radial" && ro.cx === 30 && ro.cy === 20 && ro.rx === 40 && ro.ry === 40,
    `explicit circle radius + position: ${JSON.stringify(ro)}`);

  const re = results.radialell.elements[0].frame.layers[0];
  assert(re.kind === "radial" && re.cx === 20 && re.cy === 30 && re.rx === 20 && re.ry === 30,
    `ellipse closest-side radii per axis: ${JSON.stringify(re)}`);
  assert(re.stops.length === 3 && re.stops[1].color === "#ffff00" && re.stops[1].position === 0.5 && re.stops[2].position === 1,
    `ellipse stops: ${JSON.stringify(re.stops)}`);

  const rc = results.radialcorner.elements[0].frame.layers[0];
  assert(rc.kind === "radial" && near(rc.rx, Math.hypot(30, 20)) && near(rc.ry, Math.hypot(30, 20)),
    `circle closest-corner radius: ${JSON.stringify(rc)}`);

  const conic = results.conic.elements[0].frame.layers[0];
  assert(conic.kind === "conic" && conic.cx === 30 && conic.cy === 90 && conic.from === 45,
    `conic prelude: ${JSON.stringify(conic)}`);
  assert(conic.stops.length === 3 && conic.stops[0].color === "#ff0000" && conic.stops[0].position === 0 &&
    conic.stops[1].color === "#0000ff" && near(conic.stops[1].position, 0.25) && conic.stops[2].color === "#008000" &&
    conic.stops[2].position === 1, `conic stops in turns: ${JSON.stringify(conic.stops)}`);

  // Repeating gradients expand their pattern across the box (0..1) with
  // explicit boundary stops; the pattern here is 0.4 of the radius. A
  // repeating radial keeps tiling to the farthest corner (sqrt(2) radii for a
  // centred circle closest-side), so the radii are scaled by sqrt(2) -> 70.71
  // and 16 stops cover the whole box; the last (corner, 0.9899..1.0) is blue.
  const rr = results.repradial.elements[0].frame.layers[0];
  assert(rr.kind === "radial" && rr.rx === 70.71 && rr.ry === 70.71, `repeating radial shape: ${JSON.stringify(rr)}`);
  const rrPos = rr.stops.map((s) => s.position).join(",");
  assert(rrPos === "0,0.1414,0.1414,0.2828,0.2828,0.4243,0.4243,0.5657,0.5657,0.7071,0.7071,0.8485,0.8485,0.9899,0.9899,1",
    `repeating radial stops (hard stops kept twice): ${rrPos}`);
  assert(rr.stops.length === 16 && rr.stops[0].color === "#ff0000" && rr.stops[1].color === "#ff0000" &&
    rr.stops[2].color === "#0000ff" && rr.stops[4].color === "#ff0000" && rr.stops[14].color === "#0000ff" &&
    rr.stops[15].color === "#0000ff", `repeating radial colours: ${JSON.stringify(rr.stops)}`);

  const rl = results.replinear.elements[0].frame.layers[0];
  assert(rl.kind === "linear" && rl.angle === 45, `repeating linear angle: ${JSON.stringify(rl)}`);
  const rlPos = rl.stops.map((s) => s.position);
  assert(rl.stops.length >= 28 && rlPos[0] === 0 && rlPos[rlPos.length - 1] === 1 &&
    rlPos.every((p, i) => p >= 0 && p <= 1 && (i === 0 || p >= rlPos[i - 1])),
    `repeating linear stops must cover 0..1 in order: ${JSON.stringify(rl.stops.slice(0, 6))}...${rlPos.length}`);
  assert(rl.stops.some((s) => s.color === "#ff0000") && rl.stops.some((s) => s.color === "#0000ff"),
    `repeating linear must alternate both colours: ${JSON.stringify(rl.stops.slice(0, 6))}`);

  // Colour hints expand into ordinary stops the way Blink draws them (9 stops
  // per hint, weight P^(ln 0.5 / ln H)). `red 10%, 30%, blue 90%`: the hint
  // sits at H = 0.25 of the 0.1..0.9 segment, so 2 samples go before it
  // (0.1667, 0.2333) and 7 after (0.3 .. 0.5769), with the halfway colour
  // #800080 exactly at the hint.
  const hint = results.hint.elements[0].frame.layers[0];
  assert(hint && hint.kind === "linear" && hint.angle === 180 && hint.stops.length === 11,
    `colour hint expands to 11 stops: ${JSON.stringify(hint)}`);
  const hintPos = hint.stops.map((s) => s.position).join(",");
  assert(hintPos === "0.1,0.1667,0.2333,0.3,0.3462,0.3923,0.4385,0.4846,0.5308,0.5769,0.9",
    `colour hint stop positions: ${hintPos}`);
  assert(hint.stops[0].color === "#ff0000" && hint.stops[10].color === "#0000ff" &&
    hint.stops[1].color === "#b5004a" && hint.stops[2].color === "#970068" &&
    hint.stops[3].color === "#800080" && hint.stops[4].color === "#72008d" &&
    hint.stops[9].color === "#3a00c5",
    `colour hint stop colours: ${JSON.stringify(hint.stops)}`);

  // Hints at or beyond the stops: `red, 120%, blue` fixes up to blue at 1.2,
  // so the box is solid red (cropped, not squashed); `red, -20%, blue` fixes
  // the hint to 0 and is solid blue after the first pixel.
  const hintout = results.hintout.elements[0].frame.layers[0];
  const hintoutPos = (hintout?.stops || []).map((s) => s.position).join(",");
  assert(hintout && hintoutPos === "0,1" && hintout.stops.every((s) => s.color === "#ff0000"),
    `hint past the right stop holds the left colour: ${JSON.stringify(hintout)}`);
  const hintlow = results.hintlow.elements[0].frame.layers[0];
  const hintlowPos = (hintlow?.stops || []).map((s) => s.position).join(",");
  assert(hintlow && hintlowPos === "0,0,1" && hintlow.stops[0].color === "#ff0000" &&
    hintlow.stops[1].color === "#0000ff" && hintlow.stops[2].color === "#0000ff",
    `hint before the left stop switches immediately: ${JSON.stringify(hintlow)}`);

  // A hint inside a repeating pattern: 10px red / 5px blend / 5px blue per
  // 20px period across 120px. H = 0.5 is a plain linear blend (9 samples per
  // period), so the pattern tiles 6 times with no jump at the period seams.
  const hintrep = results.hintrep.elements[0].frame.layers[0];
  assert(hintrep && hintrep.kind === "linear" && hintrep.angle === 90 &&
    hintrep.stops.length >= 40 && hintrep.stops[0].position === 0 &&
    hintrep.stops[hintrep.stops.length - 1].position === 1,
    `repeating gradient with hint: ${JSON.stringify(hintrep && { n: hintrep.stops.length })}`);
  assert(hintrep.stops.some((s) => s.color === "#800080" && near(s.position, 15 / 120)),
    `repeating hint keeps the halfway colour at 15px: ${JSON.stringify(hintrep.stops.slice(0, 12))}`);

  // Colour interpolation methods (`in <space> [<hue> hue]`): the blend is
  // resampled into plain sRGB stops Figma can paint. Expected stop lists were
  // checked against Chrome's own rendering pixel by pixel (see README).
  const layerOf = (key) => results[key].elements[0].frame.layers?.[0];
  const stopStr = (layer) => (layer?.stops || []).map((s) => `${s.color}@${s.position}`).join(",");
  const ordered = (layer) => (layer?.stops || []).every((s, i) => i === 0 || s.position > layer.stops[i - 1].position);

  const csOklab = layerOf("csOklab");
  assert(csOklab && csOklab.kind === "linear" && csOklab.angle === 180 && csOklab.stops.length === 16,
    `in oklab resamples to 16 stops: ${JSON.stringify(csOklab)}`);
  assert(csOklab.stops[0].color === "#ff0000" && csOklab.stops[0].position === 0 &&
    csOklab.stops[15].color === "#0000ff" && csOklab.stops[15].position === 1 &&
    csOklab.stops[8].color === "#8c53a2" && csOklab.stops[8].position === 0.5,
    `in oklab stops (midpoint is OKLab #8c53a2, not sRGB #800080): ${JSON.stringify(csOklab.stops)}`);
  assert(ordered(csOklab), `in oklab stops must be strictly ordered: ${JSON.stringify(csOklab.stops)}`);

  // oklch red -> green longer hue sweeps through magenta/blue/cyan; increasing
  // and decreasing red -> blue go through orange/yellow vs magenta.
  const csLonger = layerOf("csOklchLonger");
  assert(csLonger && csLonger.angle === 90 && csLonger.stops.length === 34 &&
    csLonger.stops.some((s) => s.color === "#e14eff" && s.position === 0.2813) &&
    csLonger.stops.some((s) => s.color === "#00ff00" && s.position === 1) && ordered(csLonger),
    `oklch longer hue: ${JSON.stringify(csLonger && csLonger.stops)}`);
  const csInc = layerOf("csOklchInc");
  assert(csInc && csInc.stops.length === 32 && ordered(csInc) &&
    csInc.stops.some((s) => s.color === "#ea3800" && s.position === 0.125) &&
    csInc.stops.some((s) => s.color === "#0000ff" && s.position === 1),
    `oklch increasing hue: ${JSON.stringify(csInc && csInc.stops)}`);
  const csDec = layerOf("csOklchDec");
  assert(csDec && csDec.stops.length === 18 && ordered(csDec) &&
    csDec.stops.some((s) => s.color === "#d400a0" && s.position === 0.375) &&
    csDec.stops.some((s) => s.color === "#0000ff" && s.position === 1),
    `oklch decreasing hue: ${JSON.stringify(csDec && csDec.stops)}`);

  // Polar spaces with constant S/L (or W/B): hsl/hwb red -> blue shorter is
  // linear in RGB through magenta, so only the 3 primaries + 2 midpoints are
  // needed; hsl longer hue goes the other way round through yellow/cyan.
  const hslStops = "#ff0000@0,#ff0080@0.25,#ff00ff@0.5,#8000ff@0.75,#0000ff@1";
  assert(stopStr(layerOf("csHsl")) === hslStops, `in hsl: ${stopStr(layerOf("csHsl"))}`);
  assert(stopStr(layerOf("csHslLonger")) === "#ff0000@0,#ffff00@0.25,#00ff00@0.5,#00ffff@0.75,#0000ff@1",
    `in hsl longer hue: ${stopStr(layerOf("csHslLonger"))}`);
  assert(stopStr(layerOf("csHwb")) === hslStops, `in hwb: ${stopStr(layerOf("csHwb"))}`);

  const expectMid = (key, n, mid) => {
    const l = layerOf(key);
    const midStop = l?.stops?.find((s) => s.position === 0.5);
    assert(l && l.kind === "linear" && l.stops.length === n && ordered(l) &&
      l.stops[0].color === "#ff0000" && l.stops[n - 1].color === "#0000ff" &&
      midStop && midStop.color === mid,
      `${key}: expected ${n} stops with midpoint ${mid}: ${JSON.stringify(l && l.stops)}`);
  };
  expectMid("csLab", 15, "#c10088");
  expectMid("csLch", 17, "#f50086");
  expectMid("csSrgbLinear", 19, "#bc00bc");
  expectMid("csP3", 8, "#800a91");
  expectMid("csA98", 11, "#810081");
  expectMid("csProphoto", 16, "#ba039d");
  expectMid("csRec2020", 12, "#a21393");
  expectMid("csXyz", 19, "#bc00bc");
  assert(stopStr(layerOf("csXyz")) === stopStr(layerOf("csSrgbLinear")), "`in xyz` aliases xyz-d65");

  // A hint in a non-sRGB space uses Blink's 9-stop expansion with colours
  // mixed in that space: red, 25%, blue in oklab puts the halfway colour at
  // 25% and samples 2 points before it / 7 after it.
  const csHint = layerOf("csHint");
  assert(csHint && csHint.stops.length === 46 && ordered(csHint) &&
    csHint.stops[15].color === "#8c53a2" && csHint.stops[15].position === 0.25 &&
    csHint.stops[0].position === 0 && csHint.stops[45].position === 1,
    `in oklab hint: ${JSON.stringify(csHint && csHint.stops)}`);

  // Premultiplied alpha in the interpolation space: alpha blends 0.2 -> 0.8
  // linearly and the midpoint carries alpha 0.5 (0x80).
  const csAlpha = layerOf("csAlpha");
  assert(csAlpha && csAlpha.stops.length === 15 && ordered(csAlpha) &&
    csAlpha.stops[0].color === "#ff000033" && csAlpha.stops[14].color === "#0000ffcc" &&
    csAlpha.stops.some((s) => s.color === "#4441db80" && s.position === 0.5),
    `in oklab alpha: ${JSON.stringify(csAlpha && csAlpha.stops)}`);

  // Refused rather than guessed: grey -> colour in oklch/lch (Chrome's
  // float-noise hue for greys is not reproducible), and a hint with a
  // non-default hue method (Chrome re-applies the hue method to the generated
  // stops and paints rainbow artefacts).
  for (const key of ["csGray", "csLchGray", "csHslLongerHint"]) {
    assert(!results[key].elements[0].frame.layers, `${key} must be skipped: ${JSON.stringify(results[key].elements[0].frame.layers)}`);
  }

  // The same interpolation works on radial and conic gradients.
  const oklab = results.oklab.elements[0].frame.layers[0];
  assert(oklab && oklab.kind === "radial" && oklab.stops.length === 16 &&
    oklab.stops[8].color === "#8c53a2" && oklab.stops[8].position === 0.5 && ordered(oklab),
    `radial in oklab: ${JSON.stringify(oklab)}`);
  const csRadial = layerOf("csRadial");
  assert(csRadial && csRadial.kind === "radial" && csRadial.stops.length === 18 &&
    csRadial.stops[0].color === "#ff0000" && csRadial.stops[17].color === "#0000ff" && ordered(csRadial),
    `radial in oklch: ${JSON.stringify(csRadial)}`);
  const csConic = layerOf("csConic");
  assert(csConic && csConic.kind === "conic" && csConic.from === 90 && csConic.stops.length === 16 &&
    csConic.stops[8].color === "#8c53a2" && csConic.stops[8].position === 0.5 && ordered(csConic),
    `conic in oklab: ${JSON.stringify(csConic)}`);

  // Multiple gradients in one background-image keep CSS order (first = topmost).
  const gm = results.gradmulti.elements[0].frame;
  const gmKinds = (gm.layers || []).map((l) => l.kind).join(",");
  assert(gmKinds === "radial,conic,linear", `multi gradient layers: ${gmKinds}`);

  // Images: SHA-1 hashing matches the known "abc" vector; <img> and CSS url()
  // layers resolve to image layers carrying the hash + intrinsic size, and the
  // bytes travel once in scene.images keyed by that hash.
  assert(results.sha1abc === "a9993e364706816aba3e25717850c26c9cd0d89d", `sha1("abc") = ${results.sha1abc}`);
  const pixelHash = crypto.createHash("sha1").update(PIXEL_PNG).digest("hex");
  const imgKids = results.imgs.elements[0].frame.children;
  const byChildName = (name) => (imgKids.map((c) => c.rect || c.frame).find((n) => n && n.name === name));
  const img1 = byChildName("img#img1");
  assert(img1 && img1.layers && img1.layers.length === 1, `img#img1 missing image layer: ${JSON.stringify(img1)}`);
  assert(img1.layers[0].kind === "image" && img1.layers[0].hash === pixelHash && img1.layers[0].width === 1 && img1.layers[0].height === 1,
    `img#img1 layer: ${JSON.stringify(img1.layers)}`);
  assert(img1.layers[0].mode === "FIT", `object-fit: contain must be FIT, got ${img1.layers[0].mode}`);
  const img2 = byChildName("img#img2");
  assert(img2.layers[0].mode === "STRETCH", `object-fit: fill (default) must be STRETCH, got ${img2.layers[0].mode}`);
  assert(!byChildName("img#imgbroken"), `broken <img> with no box styling should be skipped: ${JSON.stringify(byChildName("img#imgbroken"))}`);
  const imgbg = byChildName("img#imgbg");
  assert(imgbg && imgbg.fill === "#ff0000" && imgbg.layers[0].hash === pixelHash, `styled broken/valid img box: ${JSON.stringify(imgbg)}`);
  const bgcover = byChildName("div#bgcover");
  assert(bgcover && bgcover.layers[0].kind === "image" && bgcover.layers[0].mode === "FILL" && bgcover.layers[0].hash === pixelHash,
    `background cover layer: ${JSON.stringify(bgcover)}`);
  const bgtile = byChildName("div#bgtile");
  assert(bgtile && bgtile.layers[0].mode === "TILE", `default repeat must be TILE, got ${JSON.stringify(bgtile && bgtile.layers)}`);
  const bgstretch = byChildName("div#bgstretch");
  assert(bgstretch && bgstretch.layers[0].mode === "STRETCH", `100% 100% must be STRETCH, got ${JSON.stringify(bgstretch && bgstretch.layers)}`);
  const bgstack = byChildName("div#bgstack");
  assert(bgstack && bgstack.fill === "#102030" && bgstack.layers.length === 2 &&
    bgstack.layers[0].kind === "linear" && bgstack.layers[1].kind === "image" && bgstack.layers[1].mode === "FIT",
    `multi-layer background (CSS order kept): ${JSON.stringify(bgstack)}`);
  // Positioned sprites are cut out of the sheet (background-position), not
  // stretched as a whole: #sprite shows the right (blue) half of /sprite.png.
  const spriteHash = crypto.createHash("sha1").update(SPRITE_PNG).digest("hex");
  const stripHash = crypto.createHash("sha1").update(STRIP_PNG).digest("hex");
  const ex = results.imgExtra;
  assert(ex.spriteRect && ex.spriteRect.width === 10 && ex.spriteRect.height === 10 &&
    ex.spriteRect.layers[0].kind === "image" && ex.spriteRect.layers[0].width === 10 && ex.spriteRect.layers[0].height === 10 &&
    ex.spriteRect.layers[0].mode === "FILL" && ex.spriteRect.layers[0].hash !== spriteHash,
    `sprite crop rect: ${JSON.stringify(ex.spriteRect)}`);
  assert(ex.spriteSample && ex.spriteSample.w === 10 && ex.spriteSample.h === 10 &&
    ex.spriteSample.rgba[0] === 0 && ex.spriteSample.rgba[2] === 255,
    `sprite crop must show the right (blue) half: ${JSON.stringify(ex.spriteSample)}`);
  // repeat-x with a pinned position becomes a strip rect along the bottom edge.
  assert(ex.stripRect && ex.stripRect.x === 0 && ex.stripRect.y === 16 && ex.stripRect.width === 60 && ex.stripRect.height === 4 &&
    ex.stripRect.layers[0].hash === stripHash && ex.stripRect.layers[0].width === 1 && ex.stripRect.layers[0].height === 4 &&
    ex.stripRect.layers[0].mode === "TILE",
    `repeat-x strip rect: ${JSON.stringify(ex.stripRect)}`);
  // <input type=image> paints its src like an <img>.
  assert(ex.goimgLayer && ex.goimgLayer.kind === "image" && ex.goimgLayer.hash === spriteHash &&
    ex.goimgLayer.width === 20 && ex.goimgLayer.height === 10 && ex.goimgLayer.mode === "STRETCH",
    `input[type=image] layer: ${JSON.stringify(ex.goimgLayer)}`);
  assert(ex.goimgSample && ex.goimgSample.w === 20 && ex.goimgSample.rgba[0] === 255 && ex.goimgSample.rgba[2] === 0,
    `input[type=image] must be the whole red/blue sheet: ${JSON.stringify(ex.goimgSample)}`);
  // <input> placeholder is painted as a text node at the padding box.
  const searchinp = byChildName("input#searchinp");
  const ph = searchinp && searchinp.children && searchinp.children[0] && searchinp.children[0].text;
  assert(ph && ph.characters === "Search this site" && ph.size === 10 && ph.x === 12 && ph.y === 10,
    `input placeholder text: ${JSON.stringify(ph)}`);
  // Password inputs mask their value as bullets and never ship the characters.
  const pwinp = byChildName("input#pwinp");
  const pw = pwinp && pwinp.children && pwinp.children[0] && pwinp.children[0].text;
  assert(pw && pw.characters === "\u2022\u2022\u2022\u2022\u2022\u2022\u2022" && pw.size === 10,
    `password input must be masked: ${JSON.stringify(pw)}`);
  assert(!JSON.stringify(results.imgs).includes("hunter2"),
    "password value must not appear in the scene");
  assert(results.imgStats.images === 10 && results.imgStats.imagesSkipped === 1,
    `image stats: ${JSON.stringify(results.imgStats)}`);
  assert(results.imgs.images[pixelHash] === PIXEL_PNG.toString("base64") &&
    results.imgs.images[spriteHash] === SPRITE_PNG.toString("base64") &&
    results.imgs.images[stripHash] === STRIP_PNG.toString("base64") &&
    Object.keys(results.imgs.images || {}).length === 4,
    `scene.images must carry the source PNGs once plus the sprite crop: ${Object.keys(results.imgs.images || {})}`);

  // CSS letter-spacing / text-decoration travel to the TEXT node.
  const lsdecoText = (() => {
    const walk = (el) => (el.text ? el.text : el.frame ? (el.frame.children || []).map(walk).find(Boolean) : null);
    return results.lsdeco.elements.map(walk).find(Boolean);
  })();
  assert(lsdecoText && lsdecoText.letterSpacing === 1.5 && lsdecoText.underline === true,
    `letter-spacing / underline not forwarded: ${JSON.stringify(lsdecoText)}`);

  // Page fonts: @font-face rules (same-origin CSSOM and a cross-origin sheet)
  // are matched by family, weight, style and unicode-range; only referenced
  // files travel, once, in the top-level `fonts` bank, and nodes point at them.
  const firstText = (cap) => {
    const walk = (el) => (el.text ? el.text : el.frame ? (el.frame.children || []).map(walk).find(Boolean) : null);
    return cap.scene.elements.map(walk).find(Boolean);
  };
  const refKeys = (cap) => firstText(cap).fontRefs || [];
  const fams = (cap) => refKeys(cap).map((k) => cap.scene.fonts[k].family);
  const sha = {
    var: fontSha("sans-var.woff2"),
    w400woff: fontSha("sans-400.woff"),
    w700: fontSha("sans-700.ttf"),
    w400: fontSha("sans-400.ttf"),
    cross400: fontSha("cross-400.woff2"),
    cross700: fontSha("cross-700.otf"),
  };

  // Inline <style> rules: variable range matches both 400 and 700 with the
  // same file; the engine instances it per node weight.
  assert(JSON.stringify(refKeys(results.fvar400)) === JSON.stringify([sha.var]) &&
    JSON.stringify(fams(results.fvar400)) === JSON.stringify(["PageVar"]),
    `variable @font-face rule not matched: ${JSON.stringify(results.fvar400.scene)}`);
  assert(JSON.stringify(refKeys(results.fvar700)) === JSON.stringify([sha.var]) &&
    firstText(results.fvar700).weight === 700 && firstText(results.fvar700).italic === undefined,
    `variable 700 should reuse the same file: ${JSON.stringify(firstText(results.fvar700))}`);
  assert(results.fvar400.stats.fonts === 1 && Object.keys(results.fvar400.scene.fonts).length === 1,
    `only referenced fonts travel: ${JSON.stringify(results.fvar400.stats)}`);

  // Two static weights: the matching 700 file comes first, the family's 400
  // file follows as a glyph fallback for characters the 700 face lacks.
  assert(refKeys(results.fstatic)[0] === sha.w700 &&
    JSON.stringify(refKeys(results.fstatic)) === JSON.stringify([sha.w700, sha.w400woff]) &&
    fams(results.fstatic).every((f) => f === "PageStatic") && results.fstatic.stats.fonts === 2,
    `static 700 rule wrong: ${JSON.stringify(fams(results.fstatic))} ${JSON.stringify(refKeys(results.fstatic))}`);

  // Family stack order: the first declared family wins, later ones follow as
  // fallbacks (400 rule before 700 for weight 400).
  const fb = refKeys(results.ffallback);
  assert(fb[0] === sha.w400woff && fams(results.ffallback)[0] === "PageStatic" && fb.includes(sha.var),
    `family fallback order wrong: ${JSON.stringify(fb)} ${JSON.stringify(fams(results.ffallback))}`);

  // Italic: a declared italic face is sent with `italic: true`; when the family
  // has no italic face the run falls back (no upright glyphs labelled Italic).
  assert(JSON.stringify(refKeys(results.fitalic)) === JSON.stringify([sha.w400]) &&
    firstText(results.fitalic).italic === true && fams(results.fitalic)[0] === "PageItalic",
    `italic face wrong: ${JSON.stringify(firstText(results.fitalic))}`);
  assert(refKeys(results.fitalicfake).length === 0 && firstText(results.fitalicfake).italic === true &&
    results.fitalicfake.scene.fonts === undefined && results.fitalicfake.stats.fonts === 0,
    `synthesized italic must fall back: ${JSON.stringify(firstText(results.fitalicfake))}`);

  // Cross-origin stylesheet: fetched as text, parsed, matched (including the
  // @media-nested 700 rule) and fetched with CORS.
  assert(JSON.stringify(refKeys(results.fcross)) === JSON.stringify([sha.cross400, sha.cross700]) &&
    JSON.stringify(fams(results.fcross)) === JSON.stringify(["CrossFont", "CrossFont"]) &&
    refKeys(results.fcross700)[0] === sha.cross700 && fams(results.fcross700)[0] === "CrossFont",
    `cross-origin faces wrong: ${JSON.stringify(results.fcross.scene.fonts && Object.values(results.fcross.scene.fonts).map((f) => f.family))} ${JSON.stringify(refKeys(results.fcross))} ${JSON.stringify(refKeys(results.fcross700))}`);

  // Unknown families send nothing and stay on bundled Inter.
  assert(refKeys(results.fmissing).length === 0 && firstText(results.fmissing).italic === undefined &&
    results.fmissing.scene.fonts === undefined,
    `missing family should not attach fonts: ${JSON.stringify(results.fmissing.scene)}`);

  const faceSummary = results.fontFaces.map((f) => `${f.family}/${f.style}/${f.weightMin}-${f.weightMax}/${f.urls.length}`);
  assert(faceSummary.includes("PageVar/normal/200-900/1") && faceSummary.includes("CrossFont/normal/400-400/1") &&
    faceSummary.includes("CrossFont/normal/700-700/1") && faceSummary.includes("PageItalic/italic/400-400/1"),
    `font face inventory wrong: ${faceSummary.join(", ")}`);
  assert(results.fontFaces.some((f) => f.family === "CrossFont" && f.urls[0].endsWith("/fonts/cross-400.woff2")),
    `cross-origin relative url must resolve against the stylesheet: ${JSON.stringify(results.fontFaces)}`);

  console.log("PASS dom-convert-test: inline text kept once, nested list kept, badge centered, baseline measured, shadows + linear gradients + background layers + images parsed, sprite crops + repeat strips + input placeholder/image + letter-spacing, page @font-face matched (variable, static weights, italic, fallback, cross-origin), inline SVG rasterised (currentColor, <use> sprite, gradients), pseudo-elements, border bars/double/outline, <br> and pre text, 2000-node / 48-level limits");
  code = 0;
} catch (e) {
  console.error("FAIL:", e.message);
} finally {
  try { ws?.close(); } catch {}
  proc.kill();
  server.close();
  crossServer.close();
}
process.exit(code);

