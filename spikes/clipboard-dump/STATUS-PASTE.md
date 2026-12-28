# Status paste: apa yang terbukti dan apa yang belum

Terakhir diukur: 2026-12-26, Figma Desktop, file `PBL`
(`7SbVzZW5DbizeLLBGejpCl`), page `Page 1`.

## Ringkasan

**Paste sudah berhasil.** Payload yang dibuat 100% oleh Rust diterima Figma dan
node-nya mendarat di canvas. Penyebab kegagalan sebelumnya sudah ditemukan dan
diperbaiki, bukan ditebak: **format frame zstd pada message chunk**.

## Akar masalah: frame zstd

Container `fig-kiwi` punya dua chunk terkompresi:

| chunk | isi | codec |
|---|---|---|
| schema | schema kiwi (78287 B) | raw deflate |
| message | `Message` kiwi (mis. 3002 B) | **zstd** |

Isi pesan hasil Rust sudah byte-identik dengan capture asli sejak awal. Yang beda
adalah **byte frame zstd-nya**:

```
asli / Figma : 28 b5 2f fd  60 ba 0a 8d 2d 00 da 49   fhd=0x60  single-segment
Rust (lama)  : 28 b5 2f fd  00 68 3d 2a 00 b6 71 b0   fhd=0x00  streaming frame
```

`0x60` = single-segment frame: header menyimpan content size, seluruh input satu
window. Encoder streaming Rust tidak tahu panjang total saat mulai menulis, jadi
ia menulis frame streaming (`0x00`) — dan Figma menolaknya, walaupun hasil
dekompresinya identik byte per byte.

Perbaikannya ada di `crates/core/src/kiwi/media.rs`: pakai
`zstd::bulk::Compressor` (one-shot, `ZSTD_compress2`, tahu ukuran total) pada
level 3, bukan `zstd::stream::Encoder`.

Bukti bahwa level 3 adalah level yang benar: rekompresi pesan capture asli dengan
zstd level 3 menghasilkan chunk **byte-identik** dengan chunk Figma (1467 B,
`fhd=0x60`). Node's zlib dan Rust `bulk` sama-sama cocok.

## Cara mengukur (harness yang dipakai)

`tools/figma-trial.ps1` / `tools/figma-verify.ps1` mengukur isi file **sebelum**
dan **sesudah** paste:

1. `Ctrl+A` + `Ctrl+C` → dump seluruh file, hitung jumlah node
2. paste payload dari clipboard
3. `Ctrl+A` + `Ctrl+C` lagi → hitung jumlah node
4. PASS hanya kalau jumlah node **bertambah**

Clipboard **dikosongkan** sebelum setiap `Ctrl+C`. Tanpa itu, kalau Figma tidak
menyeleksi apa pun, `Ctrl+C` mengembalikan HTML clipboard kita sendiri dan
hasilnya terlihat seperti PASS palsu. Jebakan ini sudah terbukti menghasilkan
verdict palsu sebelumnya; jangan dihapus.

Karena `Ctrl+C` sering gagal setelah paste di Figma, screenshot (`PW_RENDERFULLCONTENT`
lewat `tools/figma-shot.ps1`) dipakai sebagai bukti visual pendamping.

## Hasil pengukuran (window yang sama, berurutan)

| Payload | base node | after node | delta | Verdict |
|---|---|---|---|---|
| v19 asli (capture pengguna) | 3737 | 3739 | +2 | **PASS** |
| v19 + BOM saja | 3739 | 3741 | +2 | **PASS** |
| v19 ditulis ulang Rust, zstd lama | 3741 | 3741 | 0 | FAIL |
| **v19 ditulis ulang Rust, zstd bulk** | 3741 | 3743 | +2 | **PASS** |
| **`codeframe demo` (100% Rust)** | 3743 | 3746 | +3 | **PASS** |
| **WASM (`tools/wasm-smoke.mjs`)** | — | — | — | payload lengkap, 5 node |
| **Extension → Chrome → Figma** | 3766 | 3770 | +4 | **PASS** |
| teks biasa `ZZPLAINTEST` (kontrol input) | 3735 | 3736 | +1 | **PASS** |
| **Extension, badge + bold** (`ext-badge-bold`) | 3777 | 3782 | +5 | **PASS** |
| **Extension, paragraf wrap** (`ext-wrap`) | 3784 | 3789 | +5 | **PASS** |

Baris `ext-wrap`: paragraf `.body` di kartu Test Card dibuat panjang supaya wrap
di lebar konten 372 px. Converter mengirim `width: 372`, `lineHeight: 1.5`,
`height: 42.5`. Di Figma paragraf tampil dua baris di posisi yang benar (di bawah
judul bold, di atas badge) — diverifikasi lewat zoom screenshot, bukan hanya
delta node. Bukti: `rust/rounds/ext-wrap.after.png`. Sampel ground truth bentuk
multi-baris Figma: dump `out/20261228-125133` (2 `baselines`, spasi pembungkus di
akhir baris pertama, x glyph mulai dari 0 lagi di baris kedua).

Kontrol input membuktikan fokus + `Ctrl+V` + `Ctrl+A`/`Ctrl+C` benar-benar sampai
ke Figma, sehingga delta 0 sebelumnya adalah kegagalan payload yang nyata, bukan
kegagalan input.

Catatan dari baris terakhir: paste extension yang pertama (+4) tetap PASS menurut
hitungan node, padahal **dua hal salah**: label `span.badge` hilang (badge jadi
pill kosong) dan judul `font-weight: 700` tampil regular. Hitungan node tidak
melihat isi. Itu diperbaiki — badge sekarang FRAME ber-radius dengan anak TEXT,
dan bobot font dikirim ke engine (Inter Regular/Medium/SemiBold/Bold statis).
Delta naik ke +5 karena badge kini dua node. Bukti visual:
`rust/rounds/ext-badge-bold.after.png`.

## Jalur extension (diukur, bukan diasumsikan)

`tools/extension-e2e.mjs` menjalankan file yang dikirim ke pengguna di Chrome
sungguhan, membaca clipboard Windows sebagai ground truth, lalu paste ke Figma.

Yang terbukti:

- DOM + computed style → scene JSON benar (3 elemen: 2 teks, 1 kotak).
- WASM menghasilkan payload lengkap dari scene itu.
- `navigator.clipboard.write` menaruh payload di clipboard Windows.
- Figma menerimanya: frame "Test Card" 420×172, dengan judul, paragraf, dan badge.

Penting: Chrome **meng-escape** marker di atribut (`<!--(figma)` menjadi
`&lt;!--(figma)`), jadi clipboard mentah tidak berisi marker. Figma tetap
membacanya karena ia mem-parse HTML lebih dulu, sehingga entitas escape sudah
dibuka kembali. Artinya:

- Jangan menganggap "marker tidak ada di string clipboard" sebagai kegagalan.
- Yang menentukan hanya apakah Figma menambah node setelah `Ctrl+V`.

Karena itu extension mengirim **fragment** saja, bukan dokumen CF_HTML lengkap.
Chrome selalu menulis header CF_HTML-nya sendiri; kalau diberi dokumen lengkap,
dokumen itu dibungkus jadi halaman di dalam halaman.

## Dua bug yang ditemukan lewat pengukuran

1. **`pack()` menulis panjang satu byte lebih besar dari datanya** di ABI wasm.
   Akibatnya setiap buffer hasil menulis melewati alokasinya dan merusak heap.
   Gejalanya trap yang tergantung pada ukuran total payload, bukan isinya — itu
   yang menunjukkan arahnya. Diperbaiki; `tools/sweep-text.mjs` sekarang bersih.
2. **Node rect menghapus field `strokePaints` dan `effects`** yang ada di template
   Figma. Field set yang berkurang membuat pembaca Figma menolak node. Diperbaiki
   dengan mempertahankan field template apa adanya.


## Yang sudah terbukti benar (jangan diubah tanpa alasan)

- Isi `Message` kiwi: urutan field, `nodeChanges`, `blobs`, semuanya byte-identik
  dengan Figma setelah diperbaiki.
- Schema chunk: raw deflate, isi inflated identik dengan Figma. Ukuran berbeda
  dari Figma hanya soal rasio kompresi, dan itu tidak memengaruhi paste.
- **Wajib**: BOM UTF-8 di awal dokumen.
- **Wajib**: fallback teks `<span style="...">` setelah blok `data-buffer`.
- **Wajib**: `figmeta` dengan `selectedNodeData` menunjuk guid FRAME root.
- **Wajib**: guid `DOCUMENT` = `0:0`, `CANVAS` = `0:1`.
- Offset header CF_HTML: `declared = actual byte offset − 3` (BOM dikecualikan).

## Catatan keselamatan

Skrip otomasi mengendalikan Figma lewat keyboard dan mouse, dan hanya boleh jalan
kalau pengguna memberi izin saat itu juga. Bersihkan hasil percobaan dengan
`tools/figma-undo.ps1` (Ctrl+Z berulang) setelah selesai.
