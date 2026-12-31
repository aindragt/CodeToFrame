// Popup controller: satu tombol capture, empat state yang jelas
// (idle, mengambil, sukses, error). Semua teks dari halaman ditulis lewat
// textContent; innerHTML hanya dipakai untuk ikon SVG statis di bawah.

const button = document.getElementById("capture");
const buttonLabel = button.querySelector(".btn-label");
const status = document.getElementById("status");
const idle = document.getElementById("idle");
const versionEl = document.getElementById("version");

const LABEL_IDLE = "Capture this page";
const LABEL_BUSY = "Capturing…";

// Glyph ikon memakai currentColor; warna tile diatur lewat CSS (.icon-ok,
// .icon-bad, .icon-warn) supaya ikut tema terang/gelap.
const ICONS = {
  ok:
    '<svg viewBox="0 0 16 16" aria-hidden="true">' +
    '<path d="M3.8 8.6l2.7 2.7 5.7-6.3" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>' +
    "</svg>",
  bad:
    '<svg viewBox="0 0 16 16" aria-hidden="true">' +
    '<path d="M8 4.2v4.6" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"/>' +
    '<circle cx="8" cy="11.7" r="1.15" fill="currentColor"/>' +
    "</svg>",
  warn:
    '<svg viewBox="0 0 16 16" aria-hidden="true">' +
    '<path d="M8 4.2v4.6" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"/>' +
    '<circle cx="8" cy="11.7" r="1.15" fill="currentColor"/>' +
    "</svg>",
};

// Versi selalu diambil dari manifest.json; teks di HTML hanya fallback.
try {
  const manifest = chrome.runtime.getManifest();
  if (manifest.version) {
    versionEl.textContent = `v${manifest.version}`;
    versionEl.title = `Version ${manifest.version}`;
  }
} catch {
  // Biarkan fallback statis.
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function iconEl(kind) {
  const span = el("span", `icon icon-${kind}`);
  span.innerHTML = ICONS[kind];
  return span;
}

/** Chip <kbd> berurutan dengan "+" di antaranya: keys("Ctrl", "V") -> Ctrl+V. */
function keys(...names) {
  const frag = document.createDocumentFragment();
  names.forEach((name, i) => {
    if (i > 0) frag.append(el("span", "plus", "+"));
    frag.append(el("kbd", null, name));
  });
  return frag;
}

function stopBusy() {
  button.disabled = false;
  button.classList.remove("is-busy");
  button.removeAttribute("aria-busy");
  buttonLabel.textContent = LABEL_IDLE;
}

/** Kosongkan panel status lalu siapkan kelasnya ("is-busy", "is-ok", "bad"). */
function openStatus(kind, state) {
  idle.hidden = true;
  status.hidden = false;
  status.className = kind ? `panel ${kind}` : "panel";
  status.dataset.state = state;
  status.setAttribute("role", state === "error" ? "alert" : "status");
  status.replaceChildren();
}

function showBusy() {
  openStatus("is-busy", "busy");
  button.disabled = true;
  button.classList.add("is-busy");
  button.setAttribute("aria-busy", "true");
  buttonLabel.textContent = LABEL_BUSY;

  const pixels = el("span", "pixels");
  pixels.setAttribute("aria-hidden", "true");
  for (let i = 0; i < 4; i++) pixels.append(el("i"));

  const head = el("div", "panel-head");
  head.append(pixels, el("span", "panel-title", "Capturing page…"));
  status.append(
    head,
    el(
      "p",
      "panel-body",
      "Laying out text and encoding the Figma layers. The result lands in your clipboard."
    )
  );
}

function stat(value, unit) {
  const cell = el("div", "stat");
  cell.append(el("span", "stat-num", String(value ?? 0)), el("span", "stat-label", unit));
  return cell;
}

function showSuccess(result) {
  openStatus("is-ok", "ok");
  stopBusy();

  const head = el("div", "panel-head");
  head.append(iconEl("ok"), el("span", "panel-title", "Page copied to clipboard"));

  const stats = el("div", "stats");
  stats.append(
    stat(result.elements, "elements"),
    stat(result.text, "text layers"),
    stat(result.rects, "boxes")
  );

  const next = el("p", "panel-next");
  next.append("Open Figma and press ", keys("Ctrl", "V"), ".");

  status.append(head, stats, next);

  if (result.truncated) {
    const warn = el("div", "warn");
    const text = el("p", "warn-text");
    text.append(
      el("strong", null, "Capture truncated."),
      " The page exceeds 2000 elements or 48 levels deep, so some content was left out."
    );
    warn.append(iconEl("warn"), text);
    status.append(warn);
  }
}

/** Ubah error mentah dari background/content script jadi judul + saran. */
function describeError(raw) {
  const text = String(raw ?? "").trim();
  if (/can't be accessed|cannot access|chrome:\/\/|web ?store|bisa diakses|tidak bisa/i.test(text)) {
    return {
      title: "This page can't be captured",
      body:
        "Chrome doesn't let extensions run on internal pages like chrome:// or the Web Store. " +
        "Switch to a normal web page, then try again.",
    };
  }
  if (/no active tab|tidak ada tab aktif/i.test(text)) {
    return {
      title: "No active tab",
      body: "Open a web page in this window, then try again.",
    };
  }
  if (/didn't respond|no reply|tidak ada balasan/i.test(text)) {
    return {
      title: "The page didn't respond",
      body: "Reload the page, then try again.",
    };
  }
  return {
    title: "Capture failed",
    body: text || "Something went wrong while capturing this page. Try again.",
  };
}

function showError(raw) {
  openStatus("bad", "error");
  stopBusy();

  const { title, body } = describeError(raw);
  const head = el("div", "panel-head");
  head.append(iconEl("bad"), el("span", "panel-title", title));
  status.append(head, el("p", "panel-body", body));
}

button.addEventListener("click", async () => {
  if (button.disabled) return;
  showBusy();
  try {
    const response = await chrome.runtime.sendMessage({
      type: "capture-request",
      options: {},
    });

    if (!response) {
      showError("no reply from the page");
      return;
    }
    if (!response.ok) {
      showError(response.error ?? "");
      return;
    }
    showSuccess(response);
  } catch (e) {
    showError(String(e?.message ?? e));
  } finally {
    // Jaring pengaman kalau render sukses/error gagal di tengah jalan.
    if (button.disabled) stopBusy();
  }
});
