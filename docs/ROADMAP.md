# ROADMAP — CodeToFrame (Rust)

Status per 2026-12-21: **jalur clipboard Figma sudah terbukti di prototipe.** Semua yang ada di
bawah ini dibangun di atas bukti di `spikes/clipboard-dump/FINDINGS.md`.

## Yang sudah terbukti (jangan diulang)

| Bukti | Artefak |
|---|---|
| Payload `fig-kiwi` bisa di-decode & di-encode ulang, diterima Figma | `tools/figma-clipboard.mjs` (rename frame → muncul di Figma) |
| Scene sintetis dari nol bisa di-paste, asal `pasteID`/`fileKey` baru | `variants/v11`, `v14` |
| `DOCUMENT`/`CANVAS` harus pakai guid `0:0` dan `0:1`, bukan sessionID baru | v13 gagal, v14 berhasil |
| Teks wajib membawa `derivedTextData` + blob glyph (Figma tidak menghitung layout) | v16 |
| Glyph blob = opcode (0x01 moveTo, 0x02 lineTo, 0x03 quad) + float32 em-unit; kontur wajib ditutup eksplisit; winding luar CW, lubang CCW | v18 ("HELLO" sintetis tampil) |
| Format teks tidak divalidasi terhadap font ter-install | v18 |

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

### Tahap 1 — Encoder fig-kiwi tanpa dependensi JS (2–3 hari)
1. Simpan schema dari dump sebagai fixture: `fixtures/schema-v110.bin` (hasil inflate chunk 0).
2. Tulis reader schema (decode binary schema → definisi tipe) di Rust.
3. Tulis encoder message generik (writer varint/float/string/array sesuai tipe schema).
4. Tulis parser CF_HTML + pembaca marker `figmeta`/`figma` + framing `fig-kiwi`.
5. Codec chunk: inflate (miniz/`flate2`) + zstd (`ruzstd` untuk decode, `zstd` untuk encode).

**Selesai bila:** CLI `codeframe roundtrip <dumpDir> out.html` menghasilkan HTML yang, saat di-paste
ke Figma, memunculkan frame yang sama (bandingkan dengan hasil Node).

### Tahap 2 — Scene builder minimal (2–3 hari)
1. Model scene netral: `Node { kind, name, rect, transform, fill, radius, children }`.
2. Fungsi `build_paste_message(scene) → Message` dengan semua aturan yang sudah terbukti
   (guid 0:0 / 0:1, sessionID, pasteID acak, nama field sesuai schema).
3. Shape: FRAME, RECTANGLE, ROUNDED_RECTANGLE, ELLIPSE, LINE.
4. Paint: SOLID (termasuk opacity), nanti gradient.

**Selesai bila:** CLI bisa membuat scene contoh (frame + shapes) dari JSON dan hasil paste di Figma
sesuai koordinat.

### Tahap 3 — Teks sungguhan (4–6 hari, bagian tersulit)
1. Parser font TTF/OTF (`ttf-parser` atau `skrifa`), ambil glyf/CFF outline.
2. Konversi kurva (TrueType quad, CFF cubic) → format blob Figma; perhatikan winding
   (luar CW di ruang em, lubang CCW) dan penutupan kontur.
3. Metrics: unitsPerEm, ascender/descender, advance; line layout sederhana
   (satu baris dulu, lalu wrap berdasarkan lebar).
4. Isi `derivedTextData` (baselines, glyphs, fontMetaData, logicalIndexToCharacterOffsetMap).
5. Font fallback: baca font sistem Windows (Segoe UI, Arial, Inter bila ada), cache.

**Selesai bila:** teks Latin panjang dengan 2–3 keluarga font tampil di Figma sama seperti browser
(perbandingan visual side-by-side), termasuk multi-baris dan align kiri/tengah/kanan.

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

### Tahap 5 — Extension (3–5 hari)
1. Manifest V3, context menu + shortcut `Ctrl+Shift+C`.
2. Content script: seleksi elemen / seluruh halaman + scroll capture (bila perlu).
3. Muat WASM, panggil `build_paste_html(dom)`, tulis `text/html` ke clipboard.
4. Popup: pilihan lebar viewport, skala, opsi font.

**Selesai bila:** dari browser, `Ctrl+Shift+C` lalu `Ctrl+V` di Figma langsung menempel.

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
