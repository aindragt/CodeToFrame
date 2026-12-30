// Popup controller: satu tombol capture, empat state yang jelas
// (idle, mengambil, sukses, error). Semua teks dari halaman ditulis lewat
// textContent; innerHTML hanya dipakai untuk ikon SVG statis di bawah.

const button = document.getElementById("capture");
const buttonLabel = button.querySelector(".btn-label");
const status = document.getElementById("status");
const idle = document.getElementById("idle");
const versionEl = document.getElementById("version");

const LABEL_IDLE = "Capture this page";
const LABEL_BUSY = "Mengambil halaman…";

// Ikon SVG statis (warna brand, bukan emoji): lingkaran hijau + centang,
// lingkaran merah + tanda seru, kotak amber + tanda seru.
const ICONS = {
  ok:
    '<svg class="ico" viewBox="0 0 16 16" aria-hidden="true">' +
    '<circle cx="8" cy="8" r="8" fill="#1e6f50"/>' +
    '<path d="M4.6 8.4l2.2 2.2 4.6-4.9" fill="none" stroke="#ffffff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>' +
    "</svg>",
  bad:
    '<svg class="ico" viewBox="0 0 16 16" aria-hidden="true">' +
    '<circle cx="8" cy="8" r="8" fill="#b3261e"/>' +
    '<path d="M8 4.2v4.4" fill="none" stroke="#ffffff" stroke-width="1.8" stroke-linecap="round"/>' +
    '<circle cx="8" cy="11.5" r="1.05" fill="#ffffff"/>' +
    "</svg>",
  warn:
    '<svg class="ico" viewBox="0 0 16 16" aria-hidden="true">' +
    '<rect width="16" height="16" rx="4" fill="#f0a63a"/>' +
    '<path d="M8 4.2v4.6" fill="none" stroke="#16181d" stroke-width="1.8" stroke-linecap="round"/>' +
    '<circle cx="8" cy="11.6" r="1.05" fill="#16181d"/>' +
    "</svg>",
};

// Versi selalu diambil dari manifest.json; teks di HTML hanya fallback.
try {
  const manifest = chrome.runtime.getManifest();
  if (manifest.version) {
    versionEl.textContent = `v${manifest.version}`;
    versionEl.title = `Versi ${manifest.version}`;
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
  const span = el("span", "icon");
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
  button.removeAttribute("aria-busy");
  buttonLabel.textContent = LABEL_IDLE;
}

/** Kosongkan panel status lalu siapkan kelasnya ("is-busy", "is-ok", "bad"). */
function openStatus(kind) {
  idle.hidden = true;
  status.hidden = false;
  status.className = kind ? `panel ${kind}` : "panel";
  status.setAttribute("role", kind === "bad" ? "alert" : "status");
  status.replaceChildren();
}

function showBusy() {
  openStatus("is-busy");
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  buttonLabel.textContent = LABEL_BUSY;

  const spinner = el("span", "spinner");
  spinner.setAttribute("aria-hidden", "true");
  const head = el("div", "panel-head");
  head.append(spinner, el("span", "panel-title", "Sedang mengambil halaman…"));
  status.append(
    head,
    el("p", "panel-body", "Tunggu sebentar, hasilnya segera masuk clipboard.")
  );
}

function stat(value, unit) {
  const cell = el("div", "stat");
  cell.append(el("span", "stat-num", String(value ?? 0)), el("span", "stat-label", unit));
  return cell;
}

function showSuccess(result) {
  openStatus("is-ok");
  stopBusy();

  const head = el("div", "panel-head");
  head.append(iconEl("ok"), el("span", "panel-title", "Halaman siap di clipboard"));

  const stats = el("div", "stats");
  stats.append(
    stat(result.elements, "elemen"),
    stat(result.text, "teks"),
    stat(result.rects, "kotak")
  );

  const next = el("p", "panel-next");
  next.append("Sekarang buka Figma dan tekan ", keys("Ctrl", "V"), ".");

  status.append(head, stats, next);

  if (result.truncated) {
    const warn = el("div", "warn");
    const text = el("p", "warn-text");
    text.append(
      el("strong", null, "Hasil terpotong."),
      " Halaman melewati batas 2000 elemen atau 48 level, jadi sebagian isi mungkin tidak ikut."
    );
    warn.append(iconEl("warn"), text);
    status.append(warn);
  }
}

/** Ubah error mentah dari background/content script jadi judul + saran. */
function describeError(raw) {
  const text = String(raw ?? "").trim();
  if (/tidak bisa diakses|chrome:\/\/|web ?store/i.test(text)) {
    return {
      title: "Halaman ini tidak didukung",
      body:
        "Halaman internal Chrome (chrome://, Web Store) tidak bisa diambil. " +
        "Buka halaman web biasa, lalu coba lagi.",
    };
  }
  if (/tidak ada tab aktif/i.test(text)) {
    return {
      title: "Tidak ada tab aktif",
      body: "Buka halaman web di jendela ini, lalu coba lagi.",
    };
  }
  if (/tidak ada balasan/i.test(text)) {
    return {
      title: "Halaman tidak menjawab",
      body: "Muat ulang halaman ini, lalu coba lagi.",
    };
  }
  return {
    title: "Gagal mengambil halaman",
    body: text || "Terjadi kesalahan saat mengambil halaman. Coba lagi.",
  };
}

function showError(raw) {
  openStatus("bad");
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
      showError("tidak ada balasan dari halaman");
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
