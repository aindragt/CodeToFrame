# ROADMAP — CodeToFrame (Rust)

> **Catatan (arsip):** dokumen ini adalah rencana kerja awal (status per
> 2026-12-26) dan disimpan sebagai catatan sejarah. Sebagian besar poin di bawah
> sudah selesai sejak v0.3.0. Status terkini ada di [README](../README.md),
> [docs/VERIFICATION.md](VERIFICATION.md), dan
> [catatan rilis](releases/v0.3.0.md).

Status per 2026-12-26: **engine Rust sudah menghasilkan payload yang diterima Figma.**
Bukan prototipe lagi: `codeframe demo` (payload 100% buatan Rust) menambah node di Figma
Desktop, diukur dengan harness node-count (`+3 node`), dan terlihat di screenshot.
Rincian bukti: `spikes/clipboard-dump/STATUS-PASTE.md`.

## Yang sudah terbukti (jangan diulang)

| Bukti | Artefak |
|---|---|
| Payload `fig-kiwi` bisa di-decode & di-encode ulang, diterima Figma | `codeframe roundtrip` (byte-identik) |
| **Message chunk wajib zstd single-segment frame (`fhd=0x60`)**, bukan streaming (`0x00`) | `crates/core/src/kiwi/media.rs`, test `recompressed_figma_message_has_the_frame_figma_accepts` |
| Scene sintetis dari nol bisa di-paste, asal `pasteID`/`fileKey` baru | `codeframe demo` → +3 node di Figma |
| `DOCUMENT`/`CANVAS` harus pakai guid `0:0` dan `0:1`, bukan sessionID baru | v13 gagal, v14 berhasil |
| Teks wajib membawa `derivedTextData` + blob glyph (Figma tidak menghitung layout) | v16, v19 |
| Glyph blob = opcode (0x01 moveTo, 0x02 lineTo, 0x03 quad) + float32 em-unit; kontur wajib ditutup eksplisit; winding luar CW, lubang CCW | v18 ("HELLO" sintetis tampil) |
| Format teks tidak divalidasi terhadap font ter-install | v18 |
| BOM UTF-8 wajib; fallback teks wajib; offset CF_HTML = byte offset − 3 | `build_cf_html` + test `cf_html_offsets_are_consistent` |

## Yang belum ada (urut dampak)

1. **Kerning (`kern` / `GPOS`) dan CFF/OTF fonts** — teks sudah tampil, spasi antar
   huruf masih longgar karena advance diambil tanpa kerning.
2. **Multi-baris + wrap + alignment** — sekarang hanya satu baris per node teks.
3. **Gambar / gradient / efek (drop shadow)** — belum ada paint selain SOLID.
4. **Seleksi elemen, bukan seluruh halaman** — `selectionOnly` sudah ada di jalur
   kode, tapi pemilihan target dari klik belum dipakai di UI.


## Arsitektur target

```
Chrome Extension (JS, wajib — platform)
  ├─ content script: baca DOM terpilih + computed style
  ├─ konversi CSS → node model (JS tipis, atau panggil WASM)
  └─ navigator.clipboard.write([text/html])  → CF_HTML di Windows

codeframe-core (Rust)
  ├─ figkiwi: schema reader (chunk 0) + message encoder (chunk 1)
  ├─ glyph: font TTF/OTF → outline quad, metrics, advance
  ├─ scene: DOM model → nodeChanges (FRAME/TEXT/RECTANGLE/ELLIPSE, paint, effect)
  └─ html_clipboard: rakit CF_HTML (header offset, marker figmeta/figma)

Dua target build:
  ├─ cdylib → WASM  (dipakai extension, tanpa server, offline)
  └─ bin            (CLI untuk round-trip test & debugging)
```

Kenapa WASM: extension tidak boleh menjalankan binary native; Rust→WASM memberi satu engine yang
dipakai di browser dan di CLI. Tidak ada server, tidak ada upload desain.

## Urutan pengerjaan

### Tahap 0 — Lingkungan (½ hari)
1. Install Rust via rustup (profil default/MSVC) + `rustup target add wasm32-unknown-unknown`.
2. `cargo new --lib crates/core` + `cargo new --bin crates/cli`, workspace di root.
3. Pasang `wasm-pack` (atau `wasm-bindgen-cli`) untuk build WASM.

**Selesai bila:** `cargo test` dan `wasm-pack build` jalan, CLI mencetak versi.

### Tahap 1 — Encoder fig-kiwi tanpa dependensi JS (2–3 hari) — **SELESAI**

1. ~~Simpan schema dari dump sebagai fixture~~ → `fixtures/schema-v110.bin`, `fixtures/template/`.
2. ~~Reader schema~~ → `crates/core/src/kiwi/schema.rs`.
3. ~~Encoder message generik~~ → `crates/core/src/kiwi/mod.rs`.
4. ~~Parser CF_HTML + marker figmeta/figma~~ → `crates/core/src/kiwi/payload.rs`.
5. ~~Codec chunk: deflate + zstd~~ → `crates/core/src/kiwi/media.rs`.
   **Catatan penting:** zstd harus *single-segment frame* (`zstd::bulk`, bukan `zstd::stream`).

**Terbukti:** `codeframe roundtrip` byte-identik, dan `codeframe demo` (99% buatan sendiri)
menambah node di Figma.

### Tahap 2 — Scene builder minimal (2–3 hari) — **SELESAI**

1. ~~Model scene netral~~ → `crates/core/src/scene/mod.rs`.
2. ~~`build_paste_message(scene)` dengan guid 0:0/0:1, sessionID, pasteID acak~~.
3. ~~Shape: FRAME, RECTANGLE, ELLIPSE~~.
4. ~~Paint: SOLID + opacity~~.

**Terbukti:** `codeframe demo` → frame 480×260 + shapes + teks mendarat di canvas.
Teks asli juga sudah bekerja (`codeframe rename` pada v19 → PASS), termasuk glyph blob
dari `segoeui.ttf`.

**Selesai bila:** CLI bisa membuat scene contoh (frame + shapes) dari JSON dan hasil paste di Figma
sesuai koordinat.

### Tahap 3 — Teks sungguhan (4–6 hari, bagian tersulit) — **SELESAI untuk satu baris**

1. ~~Parser font TTF~~ → `crates/core/src/font/mod.rs` (TrueType `glyf`, compound, off-curve fix).
2. ~~Konversi kurva → format blob Figma, winding CW/CCW~~ → `crates/core/src/font/blob.rs`.
3. ~~Metrics: unitsPerEm, ascender/descender, advance; satu baris~~.
4. ~~Isi `derivedTextData` + blobs~~ → `crates/core/src/scene/text.rs`.
5. Font dari sistem Windows sudah dibaca (Segoe UI terbukti).

**Belum:** kerning (`kern`/`GPOS`), CFF/OTF, `.ttc`, multi-baris, wrap, alignment.

### Tahap 4 — Konverter DOM → scene (1–1,5 minggu)
Urutan sesuai kompleksitas dan dampak visual:
1. Box model: display block/flex sederhana, width/height, padding, margin, gap.
2. Background & border: warna, radius, border 1px, opacity.
3. Positioning: absolute/relative, transform dasar.
4. Text: font-size/weight/family/line-height/letter-spacing, warna, align.
5. Gambar: `<img>` → IMAGE paint (hash + blob); clip radius.
6. Efek: drop shadow, overflow hidden, clip.
7. Di luar cakupan awal: grid kompleks, sticky, animasi, pseudo-element, webfont dinamis.

**Selesai bila:** 3 halaman nyata (form login, landing sederhana, dashboard tabel) di-copy dari
Chrome dan hasil paste-nya bisa dipakai kerja di Figma tanpa perbaikan manual besar.

### Tahap 5 — Extension (3–5 hari) — **SELESAI, jalur inti terbukti**

1. ~~Manifest V3, context menu + shortcut `Ctrl+Shift+E`~~.
2. ~~Content script: seleksi elemen / seluruh halaman~~.
3. ~~Muat WASM, panggil `build_paste_html(dom)`, tulis `text/html` ke clipboard~~.
4. ~~Popup + service worker~~.

**Terbukti:** halaman web nyata → `Ctrl+Shift+E` → `Ctrl+V` di Figma = frame asli
dengan teks dan kotak (`tools/extension-e2e.mjs`, 3766 → 3770 node).

**Catatan platform:** Chrome meng-escape marker di atribut clipboard. Itu bukan
kegagalan; Figma mem-parse HTML dan entitasnya terbuka kembali. Karena itu yang
dikirim hanya fragment, bukan dokumen CF_HTML lengkap.

**Belum:** inject otomatis oleh manifest belum diuji otomatis (harness memuat
skrip yang sama secara manual karena Chrome otomatis menolak `--load-extension`).
Load unpacked manual sudah terbukti bekerja.

### Tahap 6 — Pengerasan (berkelanjutan)
- Tes round-trip otomatis terhadap 3 versi schema Figma (guard saat Figma update).
- Fuzz decoder payload asing supaya tidak crash di file rusak.
- Pengukuran: waktu konversi halaman 1000 node, ukuran payload.

## Risiko yang harus dijaga

| Risiko | Mitigasi |
|---|---|
| Figma update schema/versi (payload kita v110) | schema dibaca dari payload; encoder berbasis definisi, bukan struct hardcode. Tes round-trip masuk CI. |
| Ukuran teks tidak pas (font berbeda dengan browser) | kirim metrik dari font yang benar-benar dipakai; sediakan opsi "pakai font sistem vs font dari halaman (unduh)" |
| Chrome menormalkan `text/html` saat menulis clipboard | uji `navigator.clipboard.write([text/html])` di Tahap 5; bila marker terpotong, pakai pendekatan `document.execCommand('copy')` dengan seleksi tersembunyi yang sudah terbukti membawa HTML utuh |
| Halaman butuh webfont khusus | ambil font dari CSS `@font-face` danunduh saat capture (opsional, tahap akhir) |

## Di luar cakupan (sengaja)

- Bukan plugin Figma, bukan library, bukan SaaS. Ini alat untuk diri sendiri.
- Tidak mengejar paritas 100% dengan html.to.design.
- Tidak menyimpan/mengunggah desain user ke mana pun.
