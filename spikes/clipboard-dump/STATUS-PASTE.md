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

## 2026-13:28 - Pengukuran penempatan teks (baseline + pusat badge)

- Sebab geser lama: rect Range adalah content area font (sudah termasuk half-leading),
  lalu converter menambah +1 dan mesin menambah half-leading lagi. Baseline lama
  ~1-2px lebih turun dari browser.
- Perbaikan: TextSpec.baseline eksplisit (dari canvas ontBoundingBoxAscent), node
  y = top rect Range tanpa +1; 	extOrigin memilih rect teratas (bukan min-left).
- Ukur tinta glyph di screenshot Figma (scale 1.7738) vs screenshot browser 4x,
  dalam koordinat relatif kartu (420x194.5):
  - Judul CodeToFrame: baseline bawah tinta Figma 56.09 vs browser 56.25 (selisih -0.16px).
  - Body baris 1 top tinta 79.77 vs 80.0 (-0.23px); baris 2 top 102.32 vs 102.75 (-0.43px).
  - Left tinta judul 26.21 vs 25.0 (+1.2px karena side bearing Inter Bold vs Segoe UI).
  - Badge Extension: baseline bawah tinta 22.57 vs 23.25 rel badge, dan lebar tinta
    Inter 59.2 vs 54.5 membuat label tidak simetris di pil (lebar pil dari browser).
- Perbaikan label rapat: teks 1 baris dengan padding kiri/kanan sama dan contentWidth
  ~ lebar teks dirata tengah (lign=center, width=contentWidth). Offset rata tengah
  di 	ext.rs tidak lagi di-clamp .max(0.0). Hasil glyph di clipboard:
  Extension firstGlyphX=-2.60, glyph span rel badge 11.40..73.31, pusat=42.35 (pusat pil 42.355).
- Insiden kanvas: epaste-and-copy.ps1 menekan Ctrl+V saat clipboard masih berisi
  hasil Ctrl+A skrip pengukur node -> sejumlah frame besar ikut terduplikat di file PBL.
  Dibiarkan (tidak dihapus) sesuai aturan pengguna.

## Pembersihan duplikat insiden & paste konfirmasi (lanjutan)

- File PBL (Page 1) berhasil dikembalikan ke jumlah node persis sebelum insiden: 3794
  (dari 7593), diverifikasi lewat Ctrl+A/Ctrl+C dan kiwi decode (count-nodes.mjs).
- Cara pembersihan: 43 anak langsung asli Page 1 (ord position !..K, terakhir ID 5447:16,
  total subtree 3789 node) dipertahankan utuh; tepat 44 anak langsung duplikat sesudahnya
  (ID 5447:22 s/d 5447:3812, total subtree 3799 node) dihapus berdasarkan ID persis lewat
  plugin development sekali jalan (bukan Undo berantai, karena Undo Figma tertahan di
  history non-node dengan delta=0). Internal Only Canvas (variabel warna) tidak disentuh.
- Enam frame Test Card asli (5442:266, 5442:271, 5443:280, 5446:2, 5447:10, 5447:16)
  tetap ada di koordinat semula. Tab UAS - Indra Pramudya tidak disentuh.
- Plugin sementara "CTF Cleanup Once" sudah dihapus dari daftar Development plugin
  Figma; plugin pengguna (SP-01, SP-05) tetap utuh.
- Paste konfirmasi payload Chrome terbaru (extension-clipboard.html, Extension align=CENTER
  x=14 w=56.71 y=8.8): Ctrl+V satu kali menambah tepat +5 node (3794 -> 3799), tanpa
  duplikasi kanvas. Penyebab insiden sebelumnya adalah clipboard berisi hasil Ctrl+A/C
  skrip pengukur dan seleksi frame yang tidak dilepas.
- Pengukuran tinta Figma (zoom screenshot confirm-paste-zoomed.png, scale ~2.04) vs
  browser 4x (relatif kartu/pill, satuan CSS px):
  - Center label Extension di pill: centerX label 42.15 = pillCenterX 42.15 (offset 0.00px).
  - Baseline bawah tinta label badge rel pill: Figma 23.04 vs browser 23.25 (selisih -0.21px).
  - Body baris 1 -> baris 2 spacing: 22.54px (top tinta 79.46 -> 102.00).
## 2026-12-28 - Verifikasi fixture v0.1.0 (border FRAME, alpha, opacity, inline text)

- Payload dihasilkan jalur asli ekstensi unpacked (popup click -> content.js -> WASM
  -> clipboard) lalu di-paste satu kali ke PBL (Page 1, node baseline 3799).
- Kartu Fixture Card berupa FRAME dengan strokePaints #d64545 dan strokeWeight 1.6
  (hasil snap Chrome dari border CSS 2px pada DPI 125%: 2 / 1.25 = 1.6). Border
  tergambar di Figma: scan piksel menemukan baris (214,69,69) = #d64545 di tepi kartu.
- Bug alpha ganda ditemukan & diperbaiki sebelum rilis: Rgba::to_paint mengisi
  color.a = alpha DAN opacity = alpha, padahal payload Figma asli selalu memakai
  color.a = 1 dengan alpha di paint.opacity dan authoredColor.c3. Akibatnya 0.4
  menjadi 0.16. Setelah color.a dipaksa 1.0, pengukuran piksel di Figma (rata-rata
  kotak 25x25) cocok persis dengan komposisi browser di atas putih:
  - rgba(...,0.4) -> Figma RGB (165,197,185), ekspektasi (165,197,185).
  - opacity:0.45  -> Figma RGB (167,181,239), ekspektasi (167,181,239).
- Inline <b> dan <a> tampil utuh sebagai satu blok teks tanpa pengulangan kata.
- Layer uji body fixture (id 5449:3830) dihapus lewat plugin guard-ID dan plugin
  sementara dihapus dari daftar Development. Node Page 1 kembali persis 3799.

## 2026-12-28 - Verifikasi gradient, shadow, multiple/inset shadow, dan bug titik huruf `i`

- Payload dihasilkan jalur asli ekstensi unpacked (popup click -> content.js -> WASM
  -> clipboard) dengan fixture e2e yang diperluas (swatch gradient `to right`,
  `to bottom`, 45 deg translucent, div.grad 135deg, Fancy frame 3-stop `to bottom right`
  + shadow, Pillow, Shadow Box, Multi Shadow 2 lapis, Inset Shadow) lalu di-paste
  satu kali ke PBL (Page 1). Payload: nodeChanges=22 (4 text, 2 stroke, 5 gradient
  paint, 7 effects).
- Pembanding: halaman fixture yang sama dirender di Chrome headless 1:1 (viewport
  1036x900, device-scale-factor=1). Screenshot Figma diambil pada zoom kanvas 71.62%
  (1 px layar = 1.396 px CSS). Kalibrasi dari tepi body frame: x0=439, y0=227,
  skala=742/1036 (cocok dengan bbox border merah kartu x=461..761, y=250..818).
  Sampel dibandingkan per titik (u,v) CSS -> piksel Figma terdekat.
- Hasil gradient (interior, jauh dari sudut membulat; selisih kanal maksimum /255):
  - Swatch to-right: n=338, rata-rata 3.11, maks 5 -> arah kiri(merah)->kanan(biru) benar.
  - Swatch to-bottom: n=338, rata-rata 2.56, maks 6 -> arah atas(merah)->bawah(biru) benar.
  - Swatch 45deg translucent (biru 50% di atas putih): n=338, selisih 0 (Figma identik).
  - div.grad 135deg (#1e6f50 -> #3b5bdb): n=423, rata-rata 0.87, maks 2.
  - Fancy (frame) 3-stop corner pada 200x56: n=381, rata-rata 2.06, maks 4
    (label putih dikecualikan dari sampel).
  -> Arah, urutan stop, posisi stop dan alpha terbawa benar; transform CSS->Figma cocok.
- Hasil shadow (selisih kanal maksimum /255):
  - Pillow `0 8px 24px -4px rgba(0,0,0,.35)` (rounded rect): n=438+176, rata-rata
    <=1.95, maks 5 -> radius=blur dan spread=-4 dipetakan benar.
  - Shadow Box `0 8px 24px -4px rgba(0,0,0,.35)` (rounded rect di dalam stage putih):
    n=2349+156+234, rata-rata <=1.35, maks 6.
  - Multi Shadow `0 2px 4px .35, 0 8px 16px .20`: bawah n=1160 rata-rata 3.10 maks 11;
    sisi kanan maks 16 di 1-2 px dekat tepi (sub-pixel/AA).
  - Inset Shadow `inset 0 3px 8px rgba(0,0,0,.45)`: pita atas n=648 rata-rata 6.06
    maks 14; interior n=690 rata-rata 0.58 maks 5; sisi kiri/kanan turun lebih cepat
    di Figma (maks 24 / 38 pada ~2 px dari tepi) -> falloff INNER_SHADOW Figma sedikit
    lebih sempit dari Chrome pada blur 8.
  - FRAME dengan spread negatif (Fixture Card `0 10px 30px -5px rgba(20,22,26,.3)`
    dan Gradient Frame `0 6px 18px -4px rgba(0,0,0,.3)`): profil di bawah frame cocok
    dengan model tanpa spread (tepi bayangan di bottom+offset, bukan bottom+offset-|spread|);
    mis. Fancy v=805.6 CSS: Chrome 228 vs Figma 212 (selisih 16-19), Fancy kanan maks 9.
    Jadi di Figma Desktop spread negatif pada DROP_SHADOW milik FRAME tampak diabaikan
    (rounded rect tetap menerapkan spread). Dicatat sebagai known limit di README.
- Bug huruf `i` (Inter adalah composite glyph: dotless-i + dot dengan offset byte -16):
  - Penyebab: argumen byte composite glyph dibaca `u8` sehingga -16 menjadi +240 dan
    titik dot melayang ~256 unit font ke kanan.
  - Perbaikan: `i8_at` (signed) di crates/core/src/font/mod.rs; unit test
    `inter_dotted_i_dot_sits_over_stem` lulus.
  - Terverifikasi di Figma: kata "Fixture" run `i` x=569..572; dot di baris y=334..335
    x=569..572, stem di baris y=338..348 x=569..572 -> titik tepat di atas stem.
- Pembersihan: layer uji body (id 5452:3873, 19 descendant) dihapus lewat plugin guard-ID
  (`CLEANUP_OK removed 5452:3873 before=45 after=44 removedNodes=20`), plugin sementara
  dihapus dari daftar Development (tersisa SP-05, SP-01). Node Page 1 kembali 3799
  (44 direct children) diverifikasi lewat Ctrl+A + Ctrl+C + kiwi decode.

## 2026-12-28 - Gambar bitmap di clipboard (`Image.dataBlob` + `Message.blobs`) dan multi-layer background

- Payload dihasilkan jalur asli ekstensi unpacked (popup click -> content.js ->
  `captureScene` async -> `scene.images` -> WASM -> clipboard) dengan fixture e2e
  yang diperluas: `<img>` swatch.png (32x20, `object-fit: cover`), `<img>` swatch
  yang sama dengan `object-fit: contain` + latar `#eef0f4`, `<img>` data URL PNG
  8x8 oranye, `<img>` badge.svg (24x24, dirasterisasi ke PNG), `div.bgphoto`
  dengan `background-image: url(swatch.png)` cover, dan `div.bgstack` dengan
  solid `#102030` + `url(swatch.png)` stretch + linear-gradient putih 0->0.6.
  Payload: nodeChanges=29, 4 text, 2 stroke, 6 gradient paint, 7 effects,
  6 IMAGE paint; `msg.blobs` total 74 (glyph + 3 blob gambar unik: swatch.png,
  PNG inline 8x8, PNG hasil raster SVG 24x24). Assertion e2e memeriksa setiap
  blob gambar: SHA-1(bytes) == image.hash, image.name == hash hex, dataBlob
  menunjuk indeks blob yang benar, dan swatch.png hanya muncul sekali di blobs
  meski dipakai 4 node.
- Paste satu kali ke PBL (Page 1): jumlah node naik 3794 -> 3821 subtree Page 1
  (nodeChanges 3799 -> 3826, direct children 44 -> 45). Subtree uji `body`
  (5454:3894) = 27 node (1 FRAME + 26 descendant) dan dirender lengkap.
- Decode ulang Ctrl+A+C setelah paste: 6 paint IMAGE membawa hash + name yang
  sama dengan hash payload (swatch 5230acc9..., inline aa38045c..., SVG
  raster 6ef16fb8...), mode FILL/FIT/STRETCH sesuai, dan `dataBlob` sudah
  di-resolve Figma (tidak ada lagi di node hasil decode) -> Figma menyerap blob
  gambar saat paste, bukan sekadar menyimpan referensi.
  Node hasil decode: Img Cover [IMAGE FILL], Img Contain [SOLID, IMAGE FIT],
  Img Inline [IMAGE STRETCH], Img SVG [IMAGE STRETCH], BG Photo [IMAGE FILL],
  BG Stack [SOLID, IMAGE FILL, GRADIENT_LINEAR].
- Pengukuran piksel screenshot Figma (kalibrasi tepi body 1020.8 px CSS = 731 px
  layar, skala 0.7161, origin (439, 172.1)), rata-rata 5x5 di titik tengah
  kuadran sumber:
  - Img Cover (cover) 4 kuadran: RGB persis (230,60,60), (40,110,220),
    (245,200,60), (40,160,90) -> selisih 0.
  - Img Contain (contain) 4 kuadran: selisih 0; bar letterbox atas/bawah
    (574,756) (608,756) (574,801) (608,801) = (238,240,244) = #eef0f4 persis,
    tinggi gambar 44 px layar vs cover 46 px (60 CSS vs 64 CSS).
  - Img Inline (data URL): (255,136,0) persis.
  - Img SVG: sudut (124,58,237) persis, tengah putih; peta ASCII blok ungu
    menunjukkan lingkaran putih utuh di tengah -> rasterisasi SVG benar.
  - BG Photo (CSS background url, cover, radius 8): 4 kuadran selisih 0.
  - BG Stack (solid + gambar stretch + gradasi putih 0->0.6 ke kanan):
    4 sampel pada x=30/90 CSS: ekspektasi (234,89,89), (137,175,236),
    (246,208,89), (137,203,164) vs Figma (234,90.7,90.7), (138.2,176.1,236),
    (246.6,208.6,90.6), (138,203.4,165.3) -> selisih maks 1.5/255.
  - Ringkasan 21 sampel: 17 selisih 0, 4 sampel gradasi di atas bitmap maks 1.5.
- Pembersihan: layer uji `body` 5454:3894 dihapus lewat plugin guard-ID
  (`CLEANUP_OK removed 5454:3894 before=45 after=44 removedNodes=27`), plugin
  sementara dihapus lewat Manage plugins in development (tersisa SP-05, SP-01).
  Page 1 kembali 3794 node subtree (44 direct children) / 3799 nodeChanges total,
  diverifikasi lewat Ctrl+A + Ctrl+C + kiwi decode.
- Catatan: Figma sempat ditutup/dibuka ulang saat pembersihan (PID baru 8376,
  window baru 67382; zoom kanvas kini 57%). Satu klik nyasar sempat membuat
  `Frame 1` (5462:2) dan langsung dihapus lewat plugin guard-ID yang sama
  (`CLEANUP_OK removed 5462:2 ... removedNodes=1`); Page 1 terverifikasi bersih
  3794/44 sebelum commit.

## 2026-12-29 - Border dashed, dotted, dan per-side (`dashPattern`, `strokeCap`, `borderStrokeWeightsIndependent`)

- Payload dihasilkan jalur asli ekstensi unpacked (popup click -> content.js ->
  WASM -> clipboard) dengan fixture e2e yang diperluas: `.b-dash` (2px dashed
  #111111), `.b-dot` (3px dotted #1e6f50), `.b-sides` (2px solid #d64545,
  border-left-width 6px, border-bottom 0), `.b-double` (4px double #111111,
  latar #f0f0f0). `getComputedStyle` di Chrome headed (dpr 1.25) melaporkan
  border ter-snap device px: dash [1.6,1.6,1.6,1.6], dot [2.4,2.4,2.4,2.4],
  sides [1.6,1.6,0,5.6]; converter memakai angka computed itu.
- Payload final: `border-clip2.html` (57.387 B), nodeChanges=34 (4 text,
  5 stroke, 6 gradient, 7 effects, 6 IMAGE paint, 74 blob).
- Paste ke PBL (Page 1, zoom 60%) menghasilkan FRAME `body` (5472:2,
  1020.8 x 1071.7, 47 direct children sementara / nodeChanges 3831).
  Copy-back Ctrl+A+C node border:
  - Border Dashed (5472:30): strokePaints SOLID(17,17,17), strokeWeight 1.6,
    strokeAlign INSIDE, dashPattern [4.8000002, 3.2000000], tanpa strokeCap.
  - Border Dotted (5472:31): strokePaints SOLID(30,111,80), strokeWeight 2.4,
    strokeAlign INSIDE, dashPattern [0.0099999998, 4.8000002], strokeCap ROUND.
  - Border Sides (5472:32): strokePaints SOLID(214,69,69), strokeWeight 5.6,
    borderStrokeWeightsIndependent true, borderTopWeight 1.6,
    borderRightWeight 1.6, borderLeftWeight 5.6; field borderBottomWeight dan
    borderBottomHidden tidak ikut di copy-back (sisi bawah tidak digambar).
  - Border Double (5472:33): tanpa strokePaints, hanya fillPaints SOLID abu-abu.
- Temuan penting soal dotted (probe terpisah 3 rect 140x56, border 2.4px,
  `strokeCap ROUND`, di-paste lewat `wasm-build-scene.mjs`, diukur di zoom
  200% = 2.5 px layar per doc px, `dotted-probe-zoom2.png` + copy-back):
  - `dashPattern [0, 4.8]`: Figma TIDAK menggambar titik bulat; pada zoom 200%
    terlihat sebagai dash membulat (bukan lingkaran), dan pada paste pertama
    (zoom 57%, `border-paste-raw.png`) terukur periode ~9.6 doc px dengan dash
    ~7.2 px dan celah ~2.4 px. Jadi `[0, 2w]` bukan dotted.
  - `dashPattern [0.01, 4.8]`: titik bulat, periode 12.08 px layar = 4.83 doc
    px, tebal 2.4 px, lebar titik 8.57 px layar = 3.43 px, celah ~1.4 px.
  - `dashPattern [1, 4.8]`: titik lebih gemuk, periode 14.09 px layar = 5.64
    doc px, lebar titik 4.25 px, celah ~1.4 px.
  -> Engine diubah ke `[0.01, 2w]` + round cap (bukan `[0, 2w]`).
- Pengukuran piksel `border2-paste-raw.png` (zoom 60%, skala dari lebar body:
  766 px layar / 1020.8 doc px = 0.7504; kotak di x 713/784/855/926, y 837..872):
  - Dashed: tebal garis di 9 titik tengah dash = 1.66 doc px (ekspektasi 1.6);
    periode tepi atas/bawah 6.00 px layar = 8.00 doc px (ekspektasi 8.0),
    span dash >=50% coverage ~4.0-4.15 px; tepi kiri/kanan periode 5.5 px
    layar = 7.33 doc px (kuantisasi 1 px layar = 1.33 doc px).
  - Dotted: tebal puncak 2.33 doc px (ekspektasi 2.4); pada zoom 60% titik
    hanya ~1.8 px layar sehingga ukuran titik diambil dari probe 200% di atas;
    crop 5x `border2-crop-5x.png` menunjukkan titik bulat terpisah.
  - Sides: lebar kiri 5.50 doc px (ekspektasi 5.6), kanan 1.66 (1.6), atas
    1.66 (1.6); pita bawah y 866..879 rata-rata coverage merah 0.000 (tidak
    ada garis bawah).
  - Double: fill #f0f0f0 82.62 x 46.64 doc px; 0 dari 404 piksel di ring 2 px
    sekeliling fill yang non-abu (border tidak digambar sama sekali).
- Pembersihan: 3 node probe (`Dot Zero`, `Dot 001`, `Dot One` di x 5258,
  y 5419/5499/5579) dihapus lewat plugin guard-ID
  (`PROBE_CLEANUP removed=3 before=47 after=44`); plugin sementara dihapus
  dari dialog Plugins & widgets (Development) dan entri `ctf-*` di
  `%APPDATA%\Figma\settings.json` dibersihkan (26 entri, 0 entri temp; manifest
  tersisa hanya SP-01 dan SP-05 milik user). Figma ditutup/dibuka ulang saat
  pembersihan (PID 1584 -> 13588, HWND 66994 -> 263668; zoom view kini 200%).
- Copy-back pasca-bersih (`canvas-probe-clean.html`): 44 direct children,
  subtree Page 1 = 3794, nodeChanges = 3799; dibanding snapshot posisi asli
  (`nodecount-after-remove.html`): 44 sama, 0 bergeser, 0 hilang/ekstra.
  Paste tidak menggeser frame user.

## 2026-12-29 - Gradient radial, conic, dan repeating (`GRADIENT_RADIAL`, `GRADIENT_ANGULAR`, ekspansi stop)

- Konverter (`extension/dom-to-scene.js`): `parseLinearLayer` diganti
  `parseGradientLayer` generik untuk `linear|radial|conic-gradient()` dan
  ketiga bentuk `repeating-*`. Prelude radial (bentuk, ukuran eksplisit `px/%`,
  `closest|farthest-side|corner`, `at <position>`) di-resolve ke `rx/ry` px
  mengikuti CSS Images 3; conic membaca `from <angle>` dan `at <position>`;
  stop menerima `%`, `px`, dan sudut (`deg/grad/rad/turn`). Layer JSON:
  `{kind:"radial",cx,cy,rx,ry,stops}` dan `{kind:"conic",cx,cy,from,stops}`.
  Repeating diekspansi ke stop datar 0..1; untuk repeating radial pola
  dilanjutkan sampai sudut kotak terjauh lalu `rx/ry` diskalakan dengan faktor
  yang sama (lihat temuan di bawah). Colour hint (`red 10%, 30%, blue`) dan
  `in oklab` tetap di-skip.
- Engine (`crates/core/src/scene/mod.rs`, `wasm.rs`): `BackgroundLayer::Radial`
  / `Conic`; `css_radial_transform(W,H,cx,cy,rx,ry)` =
  `[0.5W/rx, 0, 0.5 - 0.5W·cx/W, 0, 0.5H/ry, 0.5 - 0.5H·cy/H]` (identity untuk
  ellipse setengah kotak di tengah); `css_conic_transform` =
  rotasi `phi = 90 - from` di sekitar pusat; paint `GRADIENT_RADIAL` (2) dan
  `GRADIENT_ANGULAR` (3) memakai `gradient_paint` bersama (stops, transform,
  authoredStops, interpolationColorSpace).
- E2E (Chrome headed dpr 1.25, `--save-clip grad-clip.html`, payload final
  58.116 B): fixture baru `.g-radial` (circle 40px di 30,20 pada kotak 120x80),
  `.g-conic` (from 45deg, 4 stop, 96x96), `.g-rep` (repeating-linear 90deg
  garis 10px/10px pada 120px). Payload: nodeChanges=38, gradient paint=7
  (linear+radial+angular+repeat). Transform terverifikasi: radial
  `[1.5,0,0.125,0,1.5,0.25]`, angular `[67.882, -67.882, 0.5, 67.882, 67.882,
  -67.382]` (k = 96/√2), repeat-linear 25 stop dengan posisi 0, 1/12, 1/12,
  1/6, ... 1.
- Kalibrasi Figma Desktop (PBL, Page 1): Figma ditutup/dibuka ulang untuk
  menambah plugin guard-ID sementara (PID 18948, HWND 394664, zoom awal 41%).
  Payload probe 9 rect 120x120 (`grad-probe.html` dari `wasm-build-scene.mjs`,
  `grad-probe-scene.json`): radial circle r60 di tengah, radial offset circle
  r40 di (30,20), ellipse rx90 ry40, circle farthest-corner r127.28 di (30,30),
  conic from 0deg kuadran, conic from 45deg di (36,84), repeating-linear
  merah/biru 20px, repeating-radial circle closest-side (merah 0-15px, biru
  15-30px), repeating-conic 30deg. Paste mendarat di body pada posisi
  (5185,5307) dst. `Shift+0` -> zoom 100% (1 doc px = 1.25 px layar; kotak
  120 doc px = 150 px layar di x 802/977/1152, y 304/479/654).
- Copy-back (`canvas-grad2.html`, 3.840 nodeChanges termasuk 9 probe): Figma
  MENYIMPAN transform persis seperti yang dikirim: G1 radial `[1,0,0,0,1,0]`,
  G2 `[1.5,0,0.125,0,1.5,0.25]`, G3 `[0.6667,0,0.1667,0,1.5,-0.25]`,
  G4 `[0.4714,0,0.3821,0,0.4714,0.3821]`, G5 angular `[0,-120,60.5,120,0,-59.5]`,
  G6 `[84.8528,-84.8528,34.4411,84.8528,84.8528,-84.3528]`, G7 linear
  `[1,0,0,0,1,0]` 12 stop, G8 radial `[0.7071,0,0.1464,0,0.7071,0.1464]` 12
  stop, G9 angular 25 stop. Semua stop & authoredStops ikut tersimpan.
- Pengukuran piksel `grad2-100-clean.png` (zoom 100%, `measure-grad.py`,
  sampling rata-rata 3x3 di koordinat doc): 60/60 cek lulus (toleransi 28/255,
  sudut keras 40/255):
  - Radial: G1 pusat (250,0,5), r=30 (126,0,129)/(128,0,127) vs (128,0,128),
    r=45 (61,0,193) vs (64,0,191), sudut clamp biru; G2 pusat (30,20)
    (248,0,7), r=20 (124,0,131) & (129,0,126), r=40 (1,0,254) & (3,0,252),
    luar clamp biru; G3 ellipse rx90 ry40: (105,60) (127,0,128), (60,80)
    (129,0,126), (60,100) (3,0,252); G4 farthest-corner: pusat (253,0,2),
    (75,75) 50% (128,0,128), (110,110) 89% (28,1,227), sudut (117.5,117.5)
    (13,8,249).
  - Conic: G5 from 0deg -> NE merah (255,0,0), SE hijau (1,255,1), SW biru
    (0,0,255), NW kuning (255,255,0); G6 from 45deg di (36,84) -> E merah,
    S hijau, W biru, N kuning (sesuai arah jarum jam dari utara).
  - Repeating: G7 6 garis (255,0,0)/(0,0,255) bergantian; G9 12 sektor 30deg
    merah/biru bergantian di 12 sudut uji.
  - Temuan G8: pada paste pertama (stop sampai 1.0 dengan dua stop di 1.0)
    Figma menampilkan BIRU di luar radius 1.0 (stop kedua-dari-terakhir),
    bukan merah seperti clamp biasa, sehingga sudut kotak (r 75..84.85 doc px)
    salah (merah vs CSS biru). Perbaikan: ekspansi repeating radial sampai
    sudut terjauh (limit = √2 untuk circle closest-side di tengah) dan radius
    dikali limit -> rx=ry=84.85, 12 stop (0, 0.1768, 0.1768, 0.3536, ... 1.0).
    Probe ulang: (110,110) r70.7 merah (255,0,0), (115,115) r77.8 biru
    (0,0,255), (118,118) r82 biru (12,12,254) -> cocok CSS.
- Pembersihan: probe G1..G9 dihapus via plugin guard-ID
  (`PROBE_CLEANUP removed=9 parent=body before=45 after=45`, posisi
  G1@5185,5307 ... G9@5465,5587). Saat paste probe ditemukan bahwa clipboard
  masih membawa format native Figma dari sesi sebelumnya (copy-back border),
  sehingga Ctrl+V menyisipkan FRAME `body` (5472:2, 1020.8x1071.7, 32 node
  termasuk Fixture Card 5472:3) di Page 1; node itu dihapus lewat guard-ID
  kedua (`PROBE_CLEANUP removed=1 (desc 31) before=45 after=44`). Pelajaran:
  kosongkan clipboard sebelum set payload (atau pakai paste yang men-deselect
  dulu) supaya format native lama tidak ikut ter-paste.
- Copy-back pasca-bersih (`canvas-grad-after2.html`): 44 direct children,
  nodeChanges 3799; dibanding `nodecount-after-remove.html`: 44 sama, 0
  bergeser, 0 hilang/ekstra. Figma ditutup, entri plugin `ctf-*` di
  `%APPDATA%\Figma\settings.json` dibersihkan (26 entri, hanya manifest SP-01
  dan SP-05). View terakhir 100%.

## 2026-12-29 - Colour hints (ekspansi 9 stop ala Blink)

- Computed style Chrome mempertahankan hint: `linear-gradient(to right,
  rgb(255, 0, 0), 120%, rgb(0, 0, 255))` dan `-20%` tetap ada; `in oklab`
  diserialisasi `linear-gradient(to right in oklab, ...)` sehingga tetap
  di-skip parser.
- Perilaku render Chrome dicocokkan dengan algoritma Blink
  `ReplaceColorHintsWithColorStops`: hint relatif `H` di antara stop A (p0) dan
  B (p1), bobot `C(P) = P^(ln 0.5 / ln H)`. Hint diganti 9 stop: jika `H > 0.5`
  -> `h(7+y)/13` untuk y=0..6 lalu `h+(1-h)/3`, `h+2(1-h)/3`; jika `H <= 0.5`
  -> `h/3`, `2h/3`, lalu `h+(1-h)y/13` untuk y=0..6. Di konverter hint
  di-expand ke stop biasa (`expandHints` di akhir `parseStops`), jadi engine
  Rust/WASM tidak berubah.
- Fix-up CSS pada stop+hint: stop pertama null -> 0, terakhir null -> 1,
  posisi monotonik (hint ikut); gap stop tanpa posisi diisi rata tanpa
  menghitung hint. `H <= 0` -> stop B disisipkan di posisi A (hard switch);
  `H >= 1` -> stop A disisipkan di posisi B. Hint di ujung, dua hint
  berurutan, atau part tanpa warna dengan >1 token -> layer di-skip. Stop di
  luar 0..1 di-crop: stop di dalam dibiarkan, stop batas 0/1 ditambah dengan
  warna hasil `gradientColorAt`; semua di luar -> dua stop datar.
- Bukti model vs Chrome (`hint-probe.png`, headless 400x120 DPR 1,
  `verify-hint.py`): `red,25%,blue`, `red,75%,blue`, dan
  `red,20%,green60,80%,blue` maxdiff 1.3-1.4/255 di 400 piksel per baris;
  `red,-20%,blue` dan `red,120%,blue` maxdiff 0.0.
- Unit test (`node tools/dom-convert-test.mjs`): fixture `#hint`
  (`red 10%, 30%, blue 90%` -> 11 stop posisi 0.1, 0.1667, 0.2333, 0.3,
  0.3462, 0.3923, 0.4385, 0.4846, 0.5308, 0.5769, 0.9; warna `#ff0000`,
  `#b5004a`, `#970068`, `#800080`, `#72008d`, `#65009a`, `#5900a6`, `#4e00b1`,
  `#4400bb`, `#3a00c5`, `#0000ff`), `#hintout` (0,1 semua merah), `#hintlow`
  (0,0,1 merah lalu biru), `#hintrep` (>=40 stop, `#800080` di 15/120);
  `#oklab` tetap skip. PASS.
- E2E extension (`node tools/extension-manifest-e2e.mjs`, Chrome headed
  dpr 1.25): fixture `.g-hint` 120x40 `linear-gradient(to right, #ff0000, 25%,
  #0000ff)` di `.grads` (kini `flex-wrap: wrap`). Payload final:
  nodeChanges=39, gradient paint=8, `Grad Hint` 11 stop posisi 0, 0.0833,
  0.1667, 0.25, 0.3077, 0.3654, 0.4231, 0.4808, 0.5385, 0.5962, 1; stop 0.25
  = (0.5, 0, 0.5); transform linear identitas. PASS.
- Bukti Figma Desktop (PBL, Page 1, zoom 100%, DPR layar 1.25): 8 probe rect
  120x120 (`hint-probe.html` via `wasm-build-scene.mjs`): H1 linear hint 25%,
  H2 linear hint 75%, H3 hint ganda (20% dan 80%), H4 radial circle
  closest-side hint 20%, H5 conic from 0deg hint 30%, H6 hint 120% (merah
  solid), H7 hint -20% (hard switch di x=0), H8 repeating-linear 90deg
  `red 0 10px, 15px, blue 20px` (73 stop).
- Pengukuran piksel (`hint-clean.png`, `measure-hint.py`, rata-rata 3x3):
  H1-H7 58/58 sampel lulus, diff maksimum 3/255 dari model CSS (toleransi
  28/255), termasuk pusat radial dan 8 arah conic + dua sisi seam utara.
  H8: 25/29 sampel lulus; 4 meleset di dekat batas periode (x=39, 59, 61, 99)
  karena artefak render Figma di sekitar x=50% (pita biru/merah lokal pada
  pola 73 stop), bukan salah stop. `red,25%,blue` H1 di y=30 -> (129,0,127)
  vs model (128,0,128); H2 di y=75 -> (173,0,81) vs (173,0,82).
- Copy-back (`hint-copyback.html`, 3.807 nodeChanges = baseline 3.799 + 8
  probe): kedelapan node menyimpan stop list persis seperti scene JSON
  (H1/H2/H4/H5 11 stop, H3 21, H6 2, H7 3, H8 73; maxPosDiff 0.0000,
  maxColorDiff 0.000; `authoredStops` sama banyak), paint GRADIENT_LINEAR /
  RADIAL / ANGULAR sesuai. Bukti baseline saat probe ter-paste: 3.807 node.
- Pembersihan: probe dihapus plugin guard-ID sementara (lewat Actions
  `Ctrl+/` -> "CTF Hint Cleanup"; `Ctrl+Alt+P` tidak menjalankan plugin di
  sesi baru karena belum ada "last run"). Copy-back pasca-bersih
  (`baseline-after.html`): nodeChanges 3.799, Page 1 direct children 44,
  0 node "Hint". Figma ditutup, registry dibersihkan: 26 entri, manifest
  hanya SP-01 (id 1) dan SP-05 (id 24).

## 2026-12-29 - Colour interpolation methods (`in <space>`)

- Computed style Chrome 159.0.8154.113 mempertahankan metode interpolasi apa
  adanya: `linear-gradient(to right in oklab, rgb(255, 0, 0), rgb(0, 0, 255))`,
  `in oklch longer hue`, `in display-p3`, dst. `in bogus` dan
  `in oklab longer hue` (hue method di ruang non-polar) tidak valid -> computed
  `background-image: none`. Endpoint literal `oklch(...)`/`lab()`/`color()`
  tetap literal di computed style (tidak dinormalisasi ke rgb) -> layer di-skip
  parser warna.
- Semua konversi warna CSS Color 4 dikerjakan di JS
  (`extension/dom-to-scene.js`); engine Rust/WASM tidak berubah. Matriks +
  transfer function untuk 16 ruang: srgb, srgb-linear, display-p3, a98-rgb,
  prophoto-rgb, rec2020, lab, lch, oklab, oklch, xyz/xyz-d65, xyz-d50, hsl,
  hwb. Interpolasi pakai alpha premultiplied (sudut hue tidak dipremultiply),
  hue method `shorter|longer|increasing|decreasing`, hue `none` di-carry dari
  endpoint lain, lalu clip per-kanal ke sRGB (Chrome teramati clip, bukan
  chroma-reduction). `finishStops` melakukan resampling adaptif rekursif
  (kedalaman <= 7, terima bila beda dengan interpolasi linear sRGB <= 1/255
  pada depth >= 2) menjadi stop sRGB biasa; stop di luar 0..1 tetap di-crop
  seperti sebelumnya.
- Hint di ruang non-sRGB: ekspansi 9 stop Blink yang sama (`expandHints`),
  tapi warna tiap stop dihitung dengan `mixInSpace` di ruang tersebut.
- Bukti piksel Chrome (headless, 400 px per baris, DPR 1; `space-verify-gen.mjs`
  + `compare-space.py`, 31 baris x 49 sampel, 2 baris di-skip): 29 baris lulus, worst 3/255
  (a98-rgb), baris lain <= 2/255. Dua baris sengaja di-skip: `oklch` gray ->
  biru dan `hsl longer hue` + hint.
- Bukti 2D Chrome (`space-verify2d.mjs` + `compare-space2d.py`, 16 kasus
  radial/conic/repeating): radial oklab circle 2/255, radial oklab hint 2,
  radial oklch default 2, radial oklch px center 2, conic oklch 3 stop 2,
  conic hsl increasing/longer 0, linear 45deg oklab 2, linear oklab alpha 1,
  linear hsl hint 1, repeating conic oklab 0-1, radial oklch longer 18/255
  (158/5148 piksel > 4), linear corner oklch longer 8/255 (35/5148), conic
  oklch longer 7/255 (3/5148). Selisih besar hanya di sapuan hue OKLCH yang
  sangat curam: warna stop dibulatkan ke hex 8-bit, sehingga pergeseran posisi
  kecil menghasilkan beda beberapa langkah RGB; rata-rata < 1/255.
- Temuan gray endpoint di oklch/lch: computed style Chrome
  `oklch(from rgb(128,128,128) l c h)` = `oklch(0.599867 0.0000298394 none)`;
  hue dianggap powerless untuk C <= ~0.02 (`rgb(144,128,128)` C=0.0196 none,
  `rgb(148,128,128)` C=0.0246 hue 17.84; `lch` ambang 0.02, konstanta Blink
  `kAchromaticChromaThresholdLch=0.02`). Untuk abu-abu hampir netral
  (`rgb(129,128,128)` C=0.0012) model carry-hue cocok dengan Chrome (worst
  3-5/255). Untuk abu-abu tepat, render gradient Chrome tidak carry: hue awal
  efektif bergeser mengikuti hue target (oklch gray->biru worst 66/255, lch
  116/255), jadi layer polar oklch/lch dengan endpoint netral (C <= 1e-4) ke
  warna kromatik di-skip, bukan ditebak. Abu-abu di hsl/hwb tetap didukung
  (carry hue, hsl-gray worst 1/255).
- Hint + hue method non-default (mis. `in hsl longer hue, red, 70%, blue`):
  piksel Chrome melompat-lompat pelangi di sepanjang baris (255/255) ->
  layer di-skip.
- Unit test (`node tools/dom-convert-test.mjs`): 22 fixture baru (`cs-oklab`,
  `cs-oklch-longer/inc/dec`, `cs-hsl`, `cs-hsl-longer`, `cs-hwb`, `cs-lab`,
  `cs-lch`, `cs-srgb-linear`, `cs-p3`, `cs-a98`, `cs-prophoto`, `cs-rec2020`,
  `cs-xyz`, `cs-hint`, `cs-alpha`, `cs-gray`, `cs-lch-gray`,
  `cs-hsl-longer-hint`, `cs-radial`, `cs-conic`, `#oklab` kini dikonversi):
  jumlah stop dan warna kunci (mis. oklab red->blue 16 stop, midpoint `#8c53a2`
  di 0.5; hsl longer 5 stop merah/kuning/hijau/cyan/biru; hint oklab 46 stop
  dengan `#8c53a2` di 0.25; alpha `#4441db80` di 0.5; xyz identik srgb-linear)
  serta 3 kasus skip. PASS.
- E2E extension (`node tools/extension-manifest-e2e.mjs`): fixture
  `.g-oklab` (16 stop, midpoint (140,83,162)/255) dan `.g-oklch` (34 stop,
  `#e14eff` di 0.2813, akhir hijau). Payload final: nodeChanges=41,
  gradient paint=10, textNodes=4, PASS.
- Bukti Figma Desktop (PBL, Page 1, zoom 100%, DPR layar 1.25, 1 doc px =
  1.25 px layar): 8 probe rect 120x120 (`space-probe-scene.json` via
  `wasm-build-scene.mjs`), grid 2 kolom x 4 baris: S1 OKLab linear (16 stop),
  S2 OKLCH longer linear (34), S3 HSL longer linear (5), S4 Lab linear (15),
  S5 Display-P3 linear (8), S6 OKLab radial circle closest-side (16), S7 OKLab
  hint 25% (46), S8 OKLab alpha 0.2->0.8 (15). Koordinat kotak di screenshot:
  x0 = 686.6 (kiri) / 911.6 (kanan), y0 = 146.5 + 212.5*baris.
- Pengukuran piksel (`sp-clean.png`, `measure-space.py`, rata-rata 3x3, 174
  sampel): S1 worst 1.3/255, S2 7.2 (mean 2.22), S3 4.3, S4 4.3, S5 1.0,
  S6 2.5, S7 1.9, S8 0.9. 172/174 sampel <= 8/255; dua outlier S2 (7.2 dan
  6.8) di sapuan curam, konsisten dengan pembulatan stop 8-bit. S8 tidak punya
  fill opaque sehingga gradient alpha ter-composite di atas kanvas hitam
  Figma; model di atas hitam cocok 0.9/255.
- Copy-back (`sp-copyback.html`, Ctrl+C tepat setelah paste): 11 nodeChanges
  (DOCUMENT, 2 CANVAS, 8 ROUNDED_RECTANGLE). Kedelapan node menyimpan stop
  list persis seperti scene JSON: jumlah stop sama (16/34/5/15/8/16/46/15),
  `authoredStops` sama banyak, maxPosDiff 0.0000, maxColorDiff 0.000; paint
  GRADIENT_LINEAR untuk S1-S5/S7/S8 dan GRADIENT_RADIAL untuk S6, transform
  identitas.
- Pembersihan: probe dihapus plugin guard-ID sementara "CTF Space Cleanup"
  (Ctrl+/ -> nama plugin -> Enter; hanya RECTANGLE 120x120 bernama S1..S8
  dengan fill gradient). Copy-back pasca-bersih (`sp-baseline-after.html`):
  nodeChanges 3.799, Page 1 direct children 44, 0 node probe tersisa. Figma
  ditutup, registry dibersihkan: 26 entri, manifest hanya SP-01 (id 1) dan
  SP-05 (id 24).

## 2026-12-29 - GPOS kerning (PairPos, kelas, extension lookup)

- Font Inter bawaan (`crates/core/assets/fonts/Inter-*.ttf`) tidak punya tabel
  `kern` sama sekali; semua kerning ada di `GPOS` (feature `kern`, lookup 2, 3,
  1: lookup 1 = extension type 9 -> PairPos format 1 + format 2, lookup 2 =
  PairPos format 1 + format 2, lookup 3 = PairPos format 1). Sebelum ini teks
  Inter di Figma memakai advance polos tanpa kerning.
- `crates/core/src/font/mod.rs`: `TrueType::parse` membaca `GPOS` dan
  mengumpulkan subtable PairPos dari semua lookup yang dirujuk feature `kern`
  (lookup type 2 langsung atau lewat type 9; format 1 dan 2). `kern(left,
  right)` menjumlahkan nilai XAdvance antar-lookup; di dalam satu lookup
  subtable pertama yang cocok yang dipakai (format 1: coverage + pasangan ada;
  format 2: glyph kiri ada di coverage, kelas kiri/kanan di dalam batas).
  Hanya field XAdvance yang dibaca. Font tanpa `GPOS` `kern` tetap jatuh ke
  tabel `kern` lama.
- Referensi shaper: Chrome headless 159, Inter-Regular.ttf lewat `@font-face`
  pada kanvas 2048px (1 unit font = 1 px), 30 pasangan: 29/30 cocok dengan
  model. Bukti aturan "subtable pertama menang": `Tä` = -81 (format 1
  exception, bukan -150 dari kelas), `µ‘` = -104 (bukan -81 dari subtable
  kelas di lookup yang sama). Pasangan kelas
  Yunani/Kiril cocok: ΑΤ -174, Τα -160, ΓА -174, То -160, Ра 0. Satu-satunya
  beda: `Aτ` (Latin + Yunani) = 0 di Chrome karena HarfBuzz memecah run per
  skrip, sedangkan tabel font punya pasangan -197 (didokumentasikan sebagai
  limit). Nilai positif juga terbaca: AA +30.
- `crates/core/tests/kerning.rs`: 4 test baru (nilai Latin, nilai
  Yunani/Kiril, aturan subtable pertama + lookup 3 koma+combining grave -279,
  lebar layout "AVATAR To" = 10630/2048*100 = 519.04 px sama dengan Chrome).
  `cargo test` semua lulus (7 test di kerning.rs). WASM di-build ulang
  (1951.4 KB), `node tools/extension-manifest-e2e.mjs` PASS.
- Bukti Figma Desktop (PBL, Page 1, zoom 100%, DPR 1.25): halaman live
  `kern-probe-live.html` memuat Inter lewat `@font-face`, menunggu
  `document.fonts.ready`, lalu converter asli menghasilkan frame putih
  `div#p1` 560x300 dengan `div#t1` 520x97 (teks "AVATAR To" 80px, baseline 78)
  dan `div#t2` 520x68 (teks "Tä To AV" 56px, baseline 54). Scene di-paste via
  `wasm-build-scene.mjs`.
- Copy-back (`kp2-copyback.html`, Ctrl+C tepat setelah paste): 8 nodeChanges;
  posisi x glyph di `derivedTextData.glyphs` persis sama dengan keluaran
  engine/Chrome: baris 1 = 0, 49.727, 99.453, 147.852, 192.695, 247.891,
  321.875, 367.266 (tanpa kerning: V 55.195, T 165.586, o 401.602, lebar
  443.672); baris 2 = 0, 33.934, 81.129, 112.902, 162.230, 197.039. layoutSize
  width 415.234375 dan 235.67578125 = lebar Chrome dengan kerning.
- Pengukuran piksel (`kp2-clean.png` vs `kern-ref-kerned.png` /
  `kern-ref-unkerned.png`, Chrome headless DPR 1.25, `measure-kern.py`): frame
  Figma 699x374 px layar (x 530..1228, y 354..727). Baris 1: tinta Figma
  x 33..542 lebar 510, y 49..122 tinggi 74; Chrome kerned lebar 511
  (x 33..543, y 50..122); Chrome unkerned lebar 549. MAD Figma vs Chrome
  kerned 2.91/255 (shift terbaik dx=0, dy=1; 1515/90870 piksel >64) vs
  unkerned 39.08/255 (15286/90870). Baris 2: tinta Figma lebar 289 vs kerned
  290 vs unkerned 303; MAD 1.59/255 vs 11.01/255. Chrome kerned vs unkerned:
  38.43/255 dan 13.09/255.
- Pembersihan: plugin guard-ID sementara "CTF Kern Cleanup" (hanya menghapus
  FRAME `div#p1` 560x300 dengan dua anak `div#t1` 520x97 "AVATAR To" dan
  `div#t2` 520x68 "Tä To AV") dijalankan lewat Ctrl+/ -> nama plugin -> Enter.
  Copy-back pasca-bersih (`kp-baseline-after.html`): nodeChanges 3.799, Page 1
  direct children 44, 0 node probe tersisa. Figma ditutup, registry
  dibersihkan: 26 entri (SP-01 id 1, SP-05 id 24).

## 2026-12-29 - Font collections (.ttc) and non-Inter fonts in Figma

- `crates/core/src/font/mod.rs`: `TrueType::parse` accepts a `.ttc` (`ttcf`)
  collection and reads its first face: the header's face offset is the base of
  the sfnt table directory, and table offsets inside the collection stay
  absolute from the start of the file. Empty collections and face offsets
  outside the file are rejected. GPOS kerning and `glyf` outlines work on the
  selected face unchanged.
- Unit tests (in `font` module): a synthetic TTC built from Inter Regular
  (face 0) + Bold (face 1) resolves Regular's advances, GPOS kerning and
  outlines (and differs from Bold); swapping the order resolves Bold; empty and
  truncated collections error; plus a real `C:\Windows\Fonts\cambria.ttc` test
  when present (family Cambria, outlines and accented composite). `cargo test`
  font module: 7/7 pass. WASM rebuilt (1951.5 KB).
- No extension change: the engine already accepts explicit `font` bytes as
  base64 in the scene JSON (`text.font`), so `.ttc` and non-Inter TrueType
  fonts can be embedded. The Chrome extension still always sends bundled Inter.
- Probe scene (`ttc-probe-scene.json`, 28.7 MB because it carries the two font
  files; paste payload only 50,651 chars):
  - `div#t1` 512x67 -> text "Kerning AVATAR To", 56 px, weight 400, Cambria
    from `cambria.ttc` (1,792,664 bytes). Layout 463.996 x 67.2, baseline 53.98,
    15 glyphs at x = 0, 34.02, 61.33, 84.49, 115.75, 131.30, 162.56, 202.56,
    234.14, 263.24, 294.85, 323.61, 358.50, 405.62, 434.27.
  - `div#t2` 512x53 -> text "设计 CodeToFrame 你好", 44 px, weight 400,
    Microsoft YaHei from `msyh.ttc` (19,704,352 bytes). Layout 491.541 x 52.8,
    baseline 43.92, 15 glyphs at x = 0, 44.00, 101.02, 130.45, 158.43, 186.57,
    211.54, 231.86, 259.83, 283.21, 300.01, 324.33, 365.56, 403.54, 447.54.
- Chrome reference (`ttc-ref.png`): the same page in headless Chrome 159 at DPR
  1.25 with `@font-face` pointing at the two `.ttc` files: ink rows
  y 44..106 and y 184..236 (700x375).
- Figma Desktop (PBL, Page 1, white frame `div#p1` 560x300): pasted at 100%
  zoom. Copy-back (`tc-copyback.html`, Ctrl+C right after paste): 8
  nodeChanges; glyph x arrays equal the engine output exactly; layoutSize
  463.99609375 x 67.20000457763672 and 491.541015625 x 52.80000305175781;
  fontName family "Cambria" (postscript "Cambria") and "Microsoft YaHei"
  (postscript "MicrosoftYaHei"); fontMetaData carries the same families. So
  Figma renders the glyph blobs of both fonts, including CJK.
- Pixel measurement (`tc-clean.png` vs `ttc-ref.png`, `measure-ttc.py`, DPR
  1.25): Figma white frame at x 533..1231, y 354..727 (699x374 px screen).
  Row 1 Cambria: Figma ink x 34..605 width 572, y 45..106 (height 62); Chrome
  x 34..605 width 572, y 44..106 (63). MAD 7.02/255 over 43,338 px (best shift
  dx=1, dy=0; 1,897 px >64). Ink runs 10 vs 11: the 1-px gap between T and o
  (Chrome 539-575 | 577-605) closes in Figma (539-605); all other run starts
  and ends agree within 1 px.
  Row 2 Microsoft YaHei: Figma ink x 31..642 width 612, y 184..235 (52);
  Chrome x 31..643 width 613, y 184..236 (53). MAD 8.86/255 over 36,348 px
  (best shift dx=1, dy=1; 2,316 px >64). Both have 14 ink runs; per-run
  start/end differences are 0 or +1 px. The higher MAD than Inter vs Chrome
  (2.91/255) is rasteriser difference on hinted system fonts, not placement:
  the right edges and every run boundary line up within one screen pixel.
- Cleanup: plugin guard-ID sementara "CTF TTC Cleanup" (hanya menghapus FRAME
  `div#p1` 560x300 berisi dua anak `div#t1` 512x67 "Kerning AVATAR To" dan
  `div#t2` 512x53 "设计 CodeToFrame 你好"). Catatan: percobaan pertama
  menjalankan Quick Actions terlalu cepat (Enter sebelum hasil filter selesai)
  menjalankan plugin lain dari daftar Recents yang meninggalkan FRAME 1x1
  bernama "Frame 1" di (2603, -203) pada Page 1; plugin guard yang sama
  ditambah aturan ketat (FRAME "Frame 1", 1x1, posisi 2603,-203, tanpa anak)
  menghapusnya, lalu copy-back pasca-bersih (`tc-baseline-after.html`):
  nodeChanges 3.799, Page 1 direct children 44, 0 node probe/stray tersisa.
  Dibanding `kp-baseline-after.html` (baseline bersih sebelumnya): identik
  kecuali sessionID sementara CANVAS "Internal Only Canvas" (20005479 ->
  20005480) dan dua node yang parentIndex-nya menunjuk canvas itu. Figma
  ditutup, registry dibersihkan: 26 entri (SP-01 id 1, SP-05 id 24).

## 2026-12-29 - CFF/OTF outlines (Type 2 charstrings) in Figma

- `crates/core/src/font/cff.rs` (new): reads the `CFF ` table of `OTTO`
  fonts — CFF 1 INDEX structures, Top DICT, Private DICT and local `Subrs`,
  CID-keyed `FDArray`/`FDSelect` (formats 0 and 3), Global Subrs — and runs
  Type 2 charstrings: stems and hintmask/cntrmask, moveto/lineto families,
  rrcurveto, rcurveline/rlinecurve, vvcurveto/hhcurveto, vhcurveto/hvcurveto
  with the optional final operand, flex/hflex/hflex1/flex1, callsubr/callgsubr
  with the 107/1131/32768 bias, arithmetic, `trans` array and `ifelse`.
  Cubic curves are converted to quadratic segments (the only curve kind the
  Figma glyph blob format has) by recursive subdivision with the error bound
  sqrt(3)/36 * |third difference| at tolerance 0.0003 em.
- `TrueType::parse`: accepts an `OTTO` file with a `CFF ` table (needs `head`,
  `hhea`, `maxp`, `hmtx`, `cmap`, `CFF `; no `glyf`/`loca`); `glyph_contours`
  dispatches to the CFF interpreter. A `CFF2` table is rejected with "this is a
  CFF2 (variable) OpenType font; variable fonts are not supported yet".
  Limits: `seac` (four-argument `endchar`) accents are not composed; CFF2
  variable fonts are rejected.
- Validation against fontTools on the whole fonts (temporary integration test,
  removed after the run; fontTools BoundsPen with cubics vs our quadratic chain):
  - Source Sans 3 Regular OTF (334,924 bytes, 1000 upm, 2478 glyphs): every
    glyph, 2469 with outlines (9 empty), advances equal `hmtx` exactly, worst
    exact bounds difference 0.078 font units (gid 1851). Release timing: parse
    0.18 ms, all glyphs 20.5 ms.
  - Noto Sans JP Regular, CID-keyed OTF (4,533,028 bytes, 1000 upm, 17,936
    glyphs, 18 FDArray font dicts, FDSelect format 3, up to 8827 local subrs):
    every glyph, 17,932 with outlines, advances exact, worst bounds difference
    0.272 units (gid 9694). Release timing: parse 1.16 ms, all glyphs 433 ms
    (debug test harness).
  - The comparison caught a real bug: in `vhcurveto`/`hvcurveto` the optional
    fifth operand belongs to the axis of the last control point (dy3 for
    vhcurveto, dx3 for hvcurveto); it had been placed on the other axis, which
    moved Source Sans `omega` (gid 852) bounds by 694 units. After the fix:
    0.078 units.
- Permanent tests: `font::cff::tests` (INDEX parsing, DICT numbers, cubic to
  quad deviation under 0.06 units on a quarter circle) and
  `cff_otf_reads_outlines_subroutines_and_kerning` in `font::tests`, using a
  new 2,296-byte asset `crates/core/assets/fonts/SourceSans3-Regular-subset.otf`
  (Source Sans 3 Regular subset to `.notdef A T V o eacute`, OFL 1.1, license
  in `LICENSE-SourceSans.txt`). The subset's charstrings call global and local
  subroutines; the test checks family "Source Sans 3" / "Regular", 6 glyphs,
  advances, exact bounds of A/V/T/o/eacute within 1 unit of fontTools, GPOS
  kern values (A/V -14, A/T -55, T/o -66, V/V +10, o/A zero), and that
  renaming the table record to `CFF2` is rejected. `cargo test --lib font`:
  11 passed. WASM rebuilt: 1997.8 KB (2,045,765 bytes).
- Probe scene `cff-probe-scene.json` (6,491,176 bytes with the two fonts):
  - `div#t1` 512x67 -> "Kerning AVATAR To", 56 px, Source Sans 3 Regular from
    `SourceSans3-Regular.otf` (334,924 bytes). Layout 436.8 x 67.2, baseline y
    52.472, 15 glyphs at x = 0, 32.03, 59.81, 79.24, 109.87, 123.65, 154.28,
    193.70, 223.38, 251.44, 278.82, 306.60, 337.06, 380.13, 406.45; advances
    (em) 0.579, 0.496, 0.347, 0.547, 0.246, 0.547, 0.504, 0.544, 0.515, 0.544,
    0.536, 0.544, 0.569, 0.536, 0.542.
  - `div#t2` 512x53 -> "設計 CodeToFrame 你好", 44 px, Noto Sans JP Regular
    from `NotoSansJP-Regular.otf` (4,533,028 bytes, CID-keyed). Layout
    479.776 x 52.8, baseline y 45.584, 15 glyphs at x = 0, 44.00, 97.86,
    125.93, 152.59, 179.87, 203.06, 226.16, 252.82, 276.14, 292.03, 316.80,
    357.54, 391.78, 435.78; advances 1.000, 1.000, 0.638, 0.606, 0.620, 0.554,
    0.599, 0.606, 0.552, 0.388, 0.563, 0.926, 0.554, 1.000, 1.000.
  - Paste payload `cff-probe.html` 53,307 chars, 7 nodeChanges, 30 blobs.
  - First run used "设计"; Noto Sans JP has no cmap entry for those simplified
    characters (U+8BBE / U+8BA1), so Chrome fell back to a system CJK font and
    the engine dropped them. Re-ran with "設計" (U+8A2D / U+8A08, both in the
    font: cid37635 / cid37558).
- Chrome reference `cff-ref.png` (700x375 at DPR 1.25): ink row bands y 41..105
  and y 186..236.
- Figma Desktop (PBL, Page 1, zoom 100%): pasted `div#p1` 560x300; copy-back
  (`cf-copyback.html`) 8 nodeChanges, 24 blobs. Glyph x, glyph y, advances and
  layoutSize of both texts equal the payload arrays exactly; fontName and
  fontMetaData family "Source Sans 3" / "Noto Sans JP", style "Regular";
  lineHeight 1.326 and 1.448. So Figma renders the quadratic chains converted
  from CFF cubics, including the CID-keyed CJK font.
- Pixel measurement (`cf-clean.png` vs `cff-ref.png`, `measure-cff.py`): Figma
  white frame at x 535..1233, y 354..727 (699x374 px screen).
  - Row 1 Source Sans 3: Figma ink x 36..571 width 536, y 41..104 (64);
    Chrome x 36..572 width 537, y 41..105 (65). MAD 6.71/255 over 44,736 px
    (best shift dx=0, dy=1; 1,771 px >64). 10 ink runs in both; per-run
    start/end differences are 0 or -1 px.
  - Row 2 Noto Sans JP (CID): Figma ink x 32..626 width 595, y 186..235 (50);
    Chrome x 32..627 width 596, y 186..236 (51). MAD 10.30/255 over 34,950 px
    (best shift dx=1, dy=0; 2,151 px >64). Ink runs 14 vs 15: Chrome splits
    "Co" (286-314 | 316-342) where a 1-px gap closes in Figma (285-342); every
    other run start/end agrees within 1 px. The larger MAD than Inter is
    system-font rasterisation (CJK hinted strokes), not placement.
- Cleanup: temporary guard plugin "CTF CFF Cleanup" removes only a direct page
  child FRAME `div#p1` 560x300 whose two children are `div#t1` 512x67
  "Kerning AVATAR To" and `div#t2` 512x53 "設計 CodeToFrame 你好". Both the
  first-run probe and the final probe were removed through Quick Actions
  (Ctrl+/ -> type -> wait -> screenshot -> Enter; once Enter was ignored
  because another window took the foreground, refocusing Figma and pressing
  Enter again worked). Post-clean copy-back (`cf-baseline-after.html`):
  3,799 nodeChanges, Page 1 direct children 44, 0 probe-like nodes; identical
  to `kp-baseline-after.html` except the temporary canvas sessionID
  (20005479 -> 20005481) and two parentIndex references to it. Figma closed,
  registry cleaned back to 26 entries (SP-01 id 1, SP-05 id 24).

## 2026-12-29 - Page fonts (WOFF/WOFF2, variable) and alignment in Figma

- Web font decoding: `crates/core/src/font/webfont.rs` (new) unwraps WOFF 1
  (per-table zlib, sfnt rebuilt) and WOFF 2 (brotli + `glyf`/`loca`
  reconstruction via `woff2-patched`) before the sfnt parser. Test
  `woff_and_woff2_unwrap_to_the_same_font` parses the same Source Sans 3
  subset as OTF, WOFF and WOFF2 and gets identical outlines, advances and kern
  values. New OFL subsets under `crates/core/assets/fonts/`:
  `SourceSans3-Regular-subset.{woff,woff2}` (glyphs `.notdef A T V o eacute`)
  and `SourceSans3-Variable-subset.woff2` + `SourceSans3-Wght400-subset.ttf` /
  `SourceSans3-Wght700-subset.ttf` (nine glyphs `.notdef space A T V a e o
  period`, `wght` 200..900 default 200, generated by fontTools from Google's
  files; see `LICENSE-SourceSans.txt`).
- Variable fonts: `crates/core/src/font/variable.rs` (new) uses `skrifa` 0.50
  to instance a TrueType `wght` axis at the requested CSS weight (clamped to
  the axis range) whenever the request differs from the axis default; outlines
  are drawn unhinted, advances are rounded `hmtx` values. Variable GPOS kerning
  adds the `ItemVariationStore` delta of the `XAdvDevice` VariationIndex at the
  instance's normalized coordinates (`item_delta`; PairPos formats 1 and 2,
  extension lookups). `variable_font_instances_match_static_weight_files`
  compares the variable subset instanced at 400 and 700 with Google's static
  files: `structure_mismatches=0`, `worst_shape_diff=0.000u`,
  `worst_advance_diff=0.000u`, `all_kern_mismatches=0/104976` (the whole GPOS
  pair matrix, including variation deltas).
- Engine font bank (`wasm.rs`): top-level `fonts: { "<key>": { family,
  data (base64) } }` plus per-text `fontRefs: ["key", ...]`; inline `fonts` on
  a text node still works for probes. Precedence is inline `fonts` ->
  `fontRefs` -> bundled Inter by weight. Candidate choice: first candidate
  covering all non-whitespace characters, else bundled Inter if it covers all,
  else the best-covering candidate (a page candidate wins ties); malformed
  bank entries are skipped, never fatal. Page matches are labelled with the
  CSS family, style (`Regular`/`Bold`/`Italic`/`Bold Italic`) and weight;
  `axis_weight` is the node's CSS weight. Test
  `wasm::tests::json_font_bank_labels_page_fonts_and_falls_back_to_inter`
  passes (variable subset selected for `AVToea.` at 700 "Bold Italic",
  `Zebr` at 600 falls back to Inter SemiBold, plain text to Inter Regular, a
  tie with U+4E00 still picks the page candidate).
- Extension page font bank (`extension/dom-to-scene.js`): collects `@font-face`
  rules from same-origin `<style>`/`<link>` CSSOM, follows `@import`, walks
  nested `@media`/`@supports` groups, and fetches the CSS text of cross-origin
  sheets (cached in `cssTextCache`). Matching uses computed `font-family` stack
  order, weight distance to the rule's range, exact style (italic/oblique only
  match non-normal faces; synthesized italics fall back to Inter) and
  `unicode-range` coverage; at most 2 faces per family and
  `MAX_FONT_CANDIDATES=4` candidates per text node, `MAX_FONT_COUNT=40`,
  `MAX_FONT_BYTES=2_500_000`, `MAX_TOTAL_FONT_BYTES=8_000_000`. `src` prefers
  woff2 -> woff -> sfnt and skips `local()`, EOT and SVG; fetches use
  `credentials: "omit"`, a magic-byte check, and a URL cache (`fontUrlCache`);
  fonts are keyed by SHA-1 of their bytes and only fonts referenced by a text
  node are copied into `scene.fonts` (`stats.fonts`). Images and fonts load in
  parallel in `captureScene`; the capture toast appends `, N font halaman`
  when fonts > 0 (working tree; committed together with this proof).
- Converter tests (`tools/dom-convert-test.mjs`): new per-origin fixture
  (`CROSS_PORT=8797`) serves a cross-origin stylesheet with CORS font files to
  exercise fetched-CSS parsing, nested `@media` and relative URL resolution.
  Assertions cover variable weight 400/700 reusing one file, static 700 primary
  plus 400 fallback order, family fallback order, declared italic, synthesized
  italic fallback, cross-origin 400/700, missing-family fallback, face
  inventory and relative URL resolution. `node tools/dom-convert-test.mjs`
  PASSES with `..., page @font-face matched (variable, static weights, italic,
  fallback, cross-origin)`.
- WASM rebuilt with WOFF2 + skrifa deps: `extension/codeframe_core.wasm`
  2,844.7 KB (2,912,945 bytes), up from 1,997.8 KB. `cargo test -p
  codeframe-core --lib --features wasm,no-zstd`: 32 passed; `npm test` passes
  (wasm-feature unit tests + workspace tests + DOM converter). E2E
  (`tools/extension-manifest-e2e.mjs`) PASSES: its fixture serves
  `SourceSans3-Variable-subset.woff2` as `@font-face "Fixture Sans"` with
  `font-weight: 200 900`; the `AVToea.` line at weight 700 is captured as
  `Fixture Sans` Bold, weight 700, 7 glyphs, `A` advance 0.573 em (the static
  weight-700 value; the variable file's default is 200 and Inter Bold is
  0.747 em), through both the OS Ctrl+Shift+E shortcut and the popup button.
- Figma proof (`pagefont-proof.mjs`): a local page with Google Fonts CSS
  (`Source Sans 3` 400/700/italic and `Playfair Display` 400/700), a fallback
  line in `sans-serif`, and two 512 px-wide 24 px alignment paragraphs
  (`text-align: center` and `right`, two lines each), captured with the real
  unpacked extension via OS Ctrl+Shift+E. Toast: `9 elemen, 4 font halaman siap`.
  CF_HTML 70,491 chars, 1 page CSS request + Google Fonts files; the payload
  has 4 bank fonts (Source Sans 3 variable once for 400/700, its italic face,
  Playfair 700, Playfair 400) and 8 text nodes:
  - font rows (payload, 44 px): `Kerning AVATAR To` Source Sans 3 Regular 15
    glyphs layout 343.07x55, baseline 45, first x 0, last x 319.22, `A` adv
    0.579; `Bold AVATAR Wave` Source Sans 3 Bold 14 glyphs 355.30x55, `A` adv
    0.605; `Italic AVATAR To` Source Sans 3 Italic 14 glyphs 274.21x55, `I`
    adv 0.249; `Playfair Bold 700` Playfair Display Bold 15 glyphs 348.66x55,
    baseline 48, `P` adv 0.641; `Playfair Regular 400` Playfair Display
    Regular 18 glyphs 397.72x55, baseline 48; `Inter fallback line` Inter
    Regular 17 glyphs 354.69x55 (no page face declared).
  - alignment paragraphs (payload): centered 48 glyphs in 2 baselines, first
    glyph x 26.72 and line 2 x 166.60; right 52 glyphs in 2 baselines, first
    glyph x 10.61 and line 2 x 333.21, last glyph x 503.12.
- Figma Desktop (file PBL, Page 1, 100% canvas zoom, DPI-aware screenshot
  1611x1033): pasted `body` at (2613, -278) with child `div#p1` 560x548; the
  full 699x684 physical-pixel white frame was brought into view with mouse
  wheel panning (no nodes selected, no clicks). Copy-back
  (`pf-copyback.html`) contains 3,815 nodeChanges (baseline 3,799 + 16 probe
  nodes) and the probe; every probe TEXT keeps the payload glyph x, glyph y
  (45/48/40/22/55.6), advances and layoutSize exactly. `fontName`/`fontMetaData`
  are Source Sans 3 Regular/Bold/Italic (400/700/400), Playfair Display
  Bold/Regular (700/400), Inter Regular; Figma omits `textAlignHorizontal`
  for LEFT rows, and stores CENTER/RIGHT for the two paragraphs.
- Pixel measurement (`measure-pagefont.py`, Chrome reference 700x685 at DPR
  1.25 vs Figma frame cropped at screen x 493..1191, y 249..932, 699x684):
  - Row 1 Source Sans 3 Regular: Figma ink x 35..455, width 421, y 33..82;
    Chrome identical bbox; MAD 5.56/255, 11 ink runs, every run within 1 px.
  - Row 2 Source Sans 3 Bold: width 437 vs 438, y 107..145/146; MAD 6.23,
    10 runs, every run within 1 px.
  - Row 3 Source Sans 3 Italic: width 338 vs 339, y 182..220/221; MAD 5.84;
    Figma 11 runs vs Chrome 10 because Chrome closes a 1-px gap between `t`
    and `A` (47..61 + 63..87 vs 47..88); every other run within 1 px.
  - Row 4 Playfair Display Bold: width 431 both, height 53 both; MAD 6.37,
    13 runs, every run within 1 px.
  - Row 5 Playfair Display Regular: width 491 vs 492, height 53 both; MAD
    8.07, 16 runs, every run within 1 px.
  - Row 6 fallback contrast: no `@font-face` was declared, so Chrome renders
    Arial (`sans-serif`) width 406 px while CodeToFrame substitutes bundled
    Inter width 435 px (MAD 43.68): expected fallback substitution, reported
    as a known limit, not a page-font result.
  - Alignment geometry (512 CSS px box at x 30..670, center 350, 1 CSS px =
    1.25 screen px): centered lines ink x 65..634 (center 349.5) and x 239..459
    (center 349.0) -> within 1.0 px of the box center and 0.5 px of each other
    (Chrome centers 350.5/350.5 with Arial widths). Right-aligned lines ink
    x 46..667 and x 447..667 -> both share the right edge 667, 3 px inside the
    box edge (right side bearing); Chrome right edges 669/670. So center and
    right alignment render as requested in Figma.
- Cleanup: temporary guard plugin "CTF PageFont Cleanup" removes only a direct
  page child FRAME `body` 560x1 whose single child is FRAME `div#p1` 560x548
  with exactly six `div#tN` 512x55 text frames (the exact six strings) and the
  two exact alignment paragraph texts. Run via Quick Actions (`^/` sent with
  SendKeys, typed name, 2 s wait, screenshot, Enter); notification:
  `PF_CLEANUP removed=1 page=Page 1 before=45 after=44 | body@2613,-278`.
  Post-clean copy-back (`pf-baseline-after.html`): 3,799 nodeChanges, Page 1
  direct children 44, 0 probe-like nodes; direct-child signatures identical to
  `cf-baseline-after.html`, all node signatures accounted for, the only
  difference is the temporary CANVAS sessionID `Internal Only Canvas`
  (20005481 -> 20005482). Figma closed, registry cleaned back to 26 entries
  (SP-01 id 1, SP-05 id 24).
- Tooling note: `figma-do.ps1` now calls `SetProcessDPIAware()` so screenshots
  capture the real 1611x1033 window (125% scaling) instead of a scaled,
  clipped image, and has a `wheel` action for safe canvas panning. The
  temporary plugin folder is under `%TEMP%\opencode\ctf-restore-plugin`
  (renamed, removed from the registry afterwards).

## 2026-12-30 - Paste di Figma Web (figma.com, Chrome 159, file Drafts baru)

Tujuan: menguji apakah payload clipboard CodeToFrame yang sama juga ditempel
oleh Figma di browser, bukan hanya Figma Desktop.

- Lingkungan: Chrome 159.0.8154.113, profil terisolasi berisi salinan sesi
  login Figma (akun Free); ekstensi unpacked `extension/` (v0.3.1, mesin sama
  dengan v0.3.0) dimuat lewat `Extensions.loadUnpacked`. Halaman uji: fixture
  lokal `http://127.0.0.1:8137/index.html` (h1, 2 paragraf dengan
  `<b>`/`<i>`/`<a>`, kartu gradien 135deg + shadow, tombol `Capture page`,
  titik oranye 48px). File tujuan: file Drafts baru `Untitled`
  (`figma.com/design/MtFiIcW4XiEKZVY8UUM9Es`); tidak ada file lain disentuh.
- Capture: clipboard dikosongkan, `Ctrl+Shift+E` ditekan di jendela uji,
  payload dibaca lewat `tools/read-clipboard.ps1` (60.686 char) lalu
  di-unescape. figmeta: `pasteID 785411795`, `environment www.figma.com`,
  `selectedNodeData 9746480:1|4|0|0`. fig-kiwi v110, 44.227 byte,
  14 nodeChanges: DOCUMENT 1, CANVAS 1, FRAME 5, TEXT 6, ROUNDED_RECTANGLE 1.
  (Chunk pesan dikompresi deflate, bukan zstd; decoder memakai fallback
  `inflateRawSync`.)
- Paste: kanvas diklik di file Drafts baru, `Ctrl+V` ditekan lewat input
  keyboard Windows. Event `paste` di halaman menerima `text/html` 60.537 char
  dengan marker `<!--(figma)` ter-escape (`&lt;!--(figma)`), persis seperti di
  Desktop. Tidak ada dialog error; 13 layer muncul di panel Layers.
- Copy-back: `Ctrl+A`, `Ctrl+C`; clipboard berisi HTML Format 65.197 char
  dengan marker Figma. figmeta: `fileKey MtFiIcW4XiEKZVY8UUM9Es`,
  `pasteID 195944826`, `selectedNodeData 1:2|4|0|0`. fig-kiwi v110,
  47.997 byte, 15 nodeChanges = 13 layer yang sama + `DOCUMENT` + CANVAS
  `Internal Only Canvas` milik Figma.
- Perbandingan per nama node (13 vs 13): tipe, ukuran, fill, efek, corner
  radius, string teks, font, fontSize, lineHeight, letterSpacing, dan
  alignment identik. `body` FRAME 1486x376 fill putih; `main` 640x376;
  `div.card` 560x105 dengan `GRADIENT_LINEAR` 3 stop (30/111/80@0.00,
  53/153/106@0.55, 240/166/58@1.00, dengan transform), `DROP_SHADOW` radius 24
  offset 0,10, radius sudut 16; `button` 121x34 fill rgb(30,111,80) radius 8;
  `div.dot` ROUNDED_RECTANGLE 48x48 fill rgb(217,115,13) radius 24; keenam
  TEXT cocok (Inter Regular/SemiBold/Bold 14/16/22/34 px; `Capture page`
  tetap `textAlignHorizontal CENTER`). Satu-satunya beda di payload copy-back:
  field enum yang bernilai default (`textAutoResize NONE`, alignment kiri)
  tidak ditulis Figma, jadi decoder membacanya `undefined` (nilai default) -
  nilai sebenarnya sama.
- Bukti UI: `docs/assets/figma-web-paste.png` (layer TEXT terpilih, panel
  Typography Inter Regular 16, line-height 24, letter-spacing -1.8px, fill
  #344054) dan `docs/assets/figma-web-paste-card.png` (`div.card` terpilih:
  frame 560x104.6, corner radius 16, Fill Linear, Effects Drop shadow).
- Catatan visual: label tombol `Capture page` terpotong dua baris di dalam
  kotak 121x34. Penyebabnya batas mesin yang sudah terdokumentasi, bukan
  paste: tombol memakai font sistem `Segoe UI` tanpa `@font-face` sehingga
  jatuh ke Inter SemiBold yang lebih lebar dan teks terbungkus (payload sudah
  membawa 2 baseline). Kata `<b>`/`<i>`/`<a>` di paragraf tetap satu blok
  teks dengan satu gaya paragraf (batas *Text* yang sudah ada).
- Kesimpulan: jalur paste bekerja di Figma Web (`figma.com`) dengan payload
  yang sama; klaim "Figma in the browser is untested" di README, VERIFICATION,
  dan catatan rilis v0.3.1 sudah diperbarui. Matriks lengkap tetap diukur di
  Figma Desktop; Figma Web baru diuji dengan satu fixture.

## 2026-12-30 - Bukti situs nyata: github.com/aindragt/CodeToFrame (Figma Desktop, file baru `Untitled`)

Tujuan: membuktikan alur penuh (ekstensi unpacked -> clipboard -> Ctrl+V) pada
situs nyata yang berat skrip, bukan fixture. File tim `PBL` tidak disentuh;
paste dilakukan di file Figma Desktop baru `Untitled`.

- **Lingkungan:** Chrome uji terpisah (profil `iconcheck`, CDP 9344) berisi
  ekstensi unpacked `extension/`; tab `https://github.com/aindragt/CodeToFrame`
  (tema gelap, 1386 x 788 @ DPR 1.25, halaman 1371 x 7221 px). Capture lewat
  tombol popup asli (`popup.html` -> `Capture this page`) sehingga jalur
  `activeTab` ikut teruji; payload dibaca dari clipboard Windows lalu
  di-unescape (`tools/unescape-chrome.mjs`) dan di-decode (`kiwi-schema`).
- **Paste pertama (konverter v0.3.1, SEBELUM perbaikan):** fig-kiwi v110,
  230 nodeChanges: DOCUMENT 1, CANVAS 1, FRAME 145, TEXT 76,
  ROUNDED_RECTANGLE 7 = 228 layer. Copy-back Figma (`Ctrl+A`, `Ctrl+C`)
  mengembalikan 228 layer yang sama, urutan, ukuran, fill dan font identik
  (Inter Regular 41 / SemiBold 32 / Medium 3). Tetapi 12 dari 76 layer teks
  (53.441 dari 54.379 karakter; 48.389 + 3.750 + 854 + 92 + 12 dari payload
  JSON `<script type="application/json">` seperti `codeViewRepoRoute` dan
  `docsUrl`, 240 karakter flash `display:none` `You signed in with another tab
  or window...`, 53 + 42 + 43 karakter pesan "You must be signed in..." /
  "You can't perform that action...", dan label `sr-only` 1 x 1 px: `Skip to
  content`, `Navigation Menu`, `Appearance settings`, `Repository navigation`,
  `Folders and files`, `Footer navigation`) adalah teks yang tidak pernah
  dilukis halaman. Di Figma teks ini tampil sebagai gumpalan teks sampah.
- **Akar masalah (di `extension/dom-to-scene.js`):** (1) `isInlineTextLike()`
  memperlakukan `display:none` dan `SKIP_TAGS` sebagai "inline", sehingga
  `collectText()` menelusuri `<script type="application/json">` dan flash
  tersembunyi lalu melipat kata-katanya ke text run induk; (2) `isVisible()`
  menerima kotak 1 x 1 px yang di-clip (`clip: rect(...)`,
  `clip-path: inset(50%)`, `overflow: hidden`) sebagai terlihat.
- **Perbaikan:** `isRendered(el, win)` (display, visibility, opacity,
  content-visibility), `isSrOnly(el, style)` (kotak <= 2 x 2 px dengan
  overflow hidden/clip, `clip: rect(...)`, atau `clip-path` apa pun),
  `isVisible()` memakai keduanya, `isInlineTextLike()` melipat elemen
  non-rendered tanpa teks, dan `collectText()` melewati `SKIP_TAGS`,
  anak non-rendered dan anak sr-only (serta tetap memberi spasi untuk `<br>`).
  Kasus uji baru di `tools/dom-convert-test.mjs`: `#hiddenwrap` (display:none,
  visibility:hidden, opacity:0, script JSON di dalam wrapper), `#hiddenblock`,
  `#partial` (`<react-partial>` dengan script JSON), `#srwrap` (clip-rect dan
  clip-path di sebelah teks terlihat). `npm test` dan `npm run test:e2e` PASS.
- **Capture ulang dengan perbaikan (halaman live yang sama):** 166 elemen
  terkonversi, 202 nodeChanges: DOCUMENT 1, CANVAS 1, FRAME 136, TEXT 56,
  ROUNDED_RECTANGLE 8 = 200 layer, 809 karakter teks. Semua penghitung bocor 0
  (`codeViewRepoRoute`, `You signed in`, `Skip to content`, `Folders and files`,
  `Navigation Menu`, `Repository navigation`, `Appearance settings`, `docsUrl`,
  `{"props"`). Contoh teks terlihat benar: `Products`, `Pricing`, `Sign in`,
  `aindragt`, `CodeToFrame`, `Issues`, `Topics`, `About`, `Readme`,
  `MIT license`, `Languages`, `© 2026 GitHub, Inc.`, `Do not share my personal
  information`.
- **Paste ulang + copy-back (konverter v0.3.2):** Figma mengembalikan 203
  nodeChanges: 200 layer yang sama di bawah `body.logged-out` (FRAME 136,
  TEXT 56, ROUNDED_RECTANGLE 8) + DOCUMENT, CANVAS halaman, dan `Internal Only
  Canvas` kosong milik Figma. Per node: tipe, ukuran, fill (termasuk alpha),
  corner radius dan transform identik; 56 dari 56 string teks identik; font
  Inter Regular 28 / Medium 3 / SemiBold 25 pada 14 / 16 / 12 / 11 px, multiset
  yang sama dengan payload. Semua penanda bocor 0 di copy-back. Frame
  `body.logged-out` di panel Figma: 1371.2 x 7221.19, fill `#0D1117`.
- **Bukti gambar:** `docs/assets/github-vs-figma.png` - halaman live (Chrome,
  gelap), hasil paste di Figma Desktop (frame terpilih), dan copy-back yang
  dirender sebagai layer (fill + teks).
- **Batas yang terlihat di halaman ini (bukan regresi):** ke-56 layer teks
  jatuh ke Inter bawaan karena file font halaman (`Mona Sans VF`) tidak diambil
  oleh capture; daftar file dan isi README berada di kedalaman > 24 sehingga
  tidak tertangkap (kotak `div.Box_2__zaRucd` 904 x 6078 px tetap ada sebagai
  rounded rectangle kosong); viewport yang tertangkap punya 0 paint `IMAGE`;
  semua teks yang tertangkap 11 / 12 / 14 / 16 px (Regular, Medium, SemiBold);
heading besar tidak termasuk node yang tertangkap. Pill `Sign up` adalah FRAME putih
  75 x 32 radius 6 dengan layer TEXT hitam `Sign up` di dalamnya.

## 2026-12-30 - Node VECTOR (v0.5.0): bukti paste di Figma Desktop (file scratch baru `Untitled`)

Tujuan: membuktikan payload `VECTOR` (`vectorData.vectorNetworkBlob`) untuk
ikon inline `<svg>` benar-benar masuk ke Figma Desktop. File tim `PBL` dan
`UAS - Indra Pramudya` tidak disentuh; semua paste di file scratch `Untitled`
(Drafts/Free).

- **Fixture:** halaman `#vecfig` 384 x 72 px (360 + padding 12) berisi judul
  dan 11 inline `<svg>`: sembilan sederhana (`icon1` path terisi, `sh-curve`
  stroke kubik dengan round cap, `sh-rect`, `sh-circle`, `sh-line`, `sh-poly`
  polygon, `sh-open` polyline terbuka, `sh-hole` donut even-odd, `sh-group`
  `<g translate>` dengan dua rect) dan dua fallback (`fb-opacity` opacity 0.5,
  `fb-rotate` rect dirotasi). Di-capture oleh `dom-to-scene.js` asli
  (`captureScene`), scene JSON dibangun jadi payload clipboard oleh wasm.
- **Payload:** 27 `nodeChanges` = 25 layer: FRAME 12, TEXT 1, VECTOR 10,
  ROUNDED_RECTANGLE 2; 33 blob. `stats`: elements 14, vectors 10, images 2.
- **Paste + copy-back:** `Ctrl+V` di file `Untitled` baru, lalu `Ctrl+A` +
  `Ctrl+C`: Figma mengembalikan 28 `nodeChanges` = 25 layer yang sama +
  DOCUMENT, CANVAS halaman, `Internal Only Canvas`. Dibanding per node: 0 beda
  pada tipe, nama, kedalaman, ukuran, fill paint, stroke paint, `strokeWeight`;
  ke-10 blob `VECTOR` kembali byte-identik (216 B `icon1`/`sh-rect`/`sh-circle`/
  `sh-group` x2, 68 B `sh-curve`/`sh-line`, 172 B `sh-poly`, 108 B `sh-open`,
  408 B `sh-hole`). Figma tidak me-refit ukuran/transform dan mempertahankan
  `normalizedSize {0,0}`.
- **Bukti gambar:** `docs/assets/vector-nodes-figma.png` (frame `div#vecfig`
  384 x 72 terpilih; judul, kotak biru, busur hitam round cap, rect hijau,
  circle biru, garis ungu, segitiga oranye, chevron biru, donut hitam, dua
  kotak merah, kotak abu 50 %, oktagon hitam hasil rotasi sebagai raster).
  Dump: `spikes/clipboard-dump/rust/rounds/vecnodes.html` (payload) dan
  `vecnodes.after.html` (copy-back), screenshot `vec-after23.png`.
- **Crash yang ditemukan lalu diperbaiki:** payload penuh pertama bikin Figma
  Desktop crash saat paste ("Something went wrong", Error ID
  `1ef9380127c6486497d3dec2071f2d5e`). Bisect dengan payload mini:
  - kotak biru terisi (`square`) PASS - copy-back memuat FRAME `svg#icon1` +
    VECTOR `svg#icon1` (screenshot `vec-after15.png`);
  - kurva + rect + circle (`shapes`) PASS - 19 node (screenshot
    `vec-after16.png`);
  - donut even-odd (`hole`) CRASH (Error ID `c44111175e4f477a99e944dd3c5178bb`).
  - Ground truth: SVG donut yang sama (`M3 3h18v18H3z M8 8v8h8V8z`,
    fill-rule evenodd) di-paste sebagai teks SVG polos ke Figma lalu di-copy
    balik (`svgtext-paste.ps1` -> `gthole.after.html`): VECTOR 18 x 18,
    nv=8 ns=8 nr=1, region word=0, loops `[[0,1,2,3],[4,5,6,7]]` - loop berisi
    INDEKS SEGMEN, bukan indeks vertex, dan bit winding di word region: 1 =
    NONZERO, 0 = EVENODD (kebalikan enum kiwi `WindingRule`).
  - Perbaikan: `opsToNetwork` mengeluarkan loop berisi indeks segmen,
    `vector.rs` mengemas word `styleID << 1 | windingBit` dan `validate()`
    menolak indeks segmen di luar jangkauan / loop yang bukan rantai segmen
    tertutup; `emit_vector` memanggil `validate()` sebelum blob dikirim.
  - Setelah perbaikan: donut mini PASS (copy-back VECTOR `svg#icon1`, blob
    408 B, word=0, loops `[[0,1,2,3],[4,5,6,7]]`, screenshot
    `vec-after19.png`), lalu payload penuh PASS - baik di file yang sama
    (34 node, screenshot `vec-after20.png`, zoom fit `vec-after21.png`) maupun
    di file `Untitled` baru (28 node, 0 diff, screenshot `vec-after23.png`).
- **Catatan kecil:** titik pink kecil di tengah frame anak pada screenshot
  adalah UI Figma sendiri (muncul juga di screenshot v0.4.0 `v40b-pasted.png`
  dan di paste kotak tunggal); copy-back tidak memuat node tambahan.
- **Belum dibuktikan (saat v0.5.0):** edit network vector langsung di UI
  Figma (drag vertex), paste VECTOR di Figma Web, dan capture ulang situs
  GitHub live dengan konverter v0.5.0 (angka live di VERIFICATION.md masih
  capture v0.4.0).

## 2026-12-31 - Capture ulang GitHub live dengan konverter v0.5.1: 53 VECTOR, 0 diff

Tujuan: capture ulang `github.com/aindragt/CodeToFrame` dengan konverter
vector (perbaikan v0.5.1), hitung berapa ikon jadi `VECTOR`, paste ke Figma
Desktop file scratch baru, copy-back. File tim `PBL` dan `UAS - Indra
Pramudya` tidak disentuh; paste di file scratch `Untitled` baru.

- **Temuan bug di v0.5.0:** capture live dengan v0.5.0 gagal dengan error
  `vector network loop is not a closed chain of segments`, tidak ada yang
  ter-paste. `VectorNetwork::validate` menolak loop.
  Diagnostik injeksi `dom-to-scene.js` di halaman: 67 `<svg>` -> 48 vector
  valid, 16 INVALID (14 `octicon-link`, 2 `octicon-book`), 3 raster.
  Penyebab: subpath kembali ke titik awal dalam jarak <1e-6 tetapi vertex
  terakhir dibulatkan beda dari vertex pertama di batas 0.005
  (`octicon-link` mulai `7.775, 3.275`, akhir `[7.78, 3.27]` vs start
  `[7.78, 3.28]`; `octicon-book` `[8.75, 4.75]` vs `[8.76, 4.75]`).
  Perbaikan: `finishRun` men-snap vertex terakhir ke koordinat vertex
  pertama saat loop tertutup-di-awal; `vectorLayerValid` meniru `validate()`
  di JS sehingga network yang tetap invalid jatuh ke raster (ikon itu saja),
  bukan menggagalkan seluruh halaman. Fixture unit: path asli `octicon-link`
  dan `octicon-book` di `#svgshapes` (`tools/dom-convert-test.mjs`, 11
  vector).
- **DOM (capture v0.5.1):** 1132 elemen terlihat, 67 `<svg>`, 12
  pseudo-element, 2 tabel (23 baris, 75 sel), 13 `<img>`, tinggi halaman
  9389 px; Chrome 159, 1280 x 900, shortcut asli `Ctrl+Shift+E`.
- **Klasifikasi SVG setelah fix:** 64 dari 67 SVG vector-eligible (0
  invalid), 3 raster fallback (`octicon-mark-github` 32 px dan 24 px,
  `octicon-release` 16 px). 14 `octicon-link` ada di `a.anchor` dengan
  `opacity: 0` (permalink hanya saat hover) dan dilewati walker scene (sama
  seperti v0.4.0); 50 SVG vektor yang terlihat menghasilkan 53 layer
  `VECTOR` (3 ikon punya dua shape: `octicon-issue-opened` sekali dan
  `octicon-copy` dua kali).
- **Payload (`gh50.html`, 2.096.062 karakter):** 1259 `nodeChanges` = 1257
  layer: FRAME 768, ROUNDED_RECTANGLE 41, VECTOR 53, TEXT 395; fill SOLID
  680 / IMAGE 14 (11 `<img>` + 3 raster SVG fallback; 14 hash unik), 95 node
  stroke, 14 efek, 16.050 karakter teks, font Inter Regular 322 / Medium 13
  / SemiBold 59 / Bold 1, 13.930 blob. Semua 53 network valid: 60.448 byte
  blob (216-3.944 B per blob), 35 region dengan lebih dari satu loop.
- **Paste + copy-back:** `Ctrl+V` di file `Untitled` baru, lalu `Ctrl+A` +
  `Ctrl+C` mengembalikan 1260 `nodeChanges` = 1257 layer yang sama + DOCUMENT,
  CANVAS halaman, `Internal Only Canvas`. Dibanding per node: **0 beda** pada
  tipe, nama, kedalaman, ukuran, transform, fill, stroke, `strokeWeight`,
  radius, teks, font, fontSize, lineHeight, efek dan `normalizedSize`;
  **53/53 blob `VECTOR` byte-identik** (SHA-1 sama dengan payload).
- **Bukti gambar:** `docs/assets/github-vector-figma.png` - file scratch di
  daftar file repo dengan octicon tab `<>` terpilih: panel Layers
  `svg.octicon` -> `svg.octicon`, panel Properties menampilkan **Vector
  path** yang bisa diedit (16 x 16, fill `#9198A1`). Dump:
  `review/live50/gh50.html` (payload), `review/live50/paste/gh50.after.html`
  (copy-back), `review/live50/gh50.vectors.json`.
- **Run ulang setelah bump versi (v0.5.1, `gh51.html`):** 1224 `nodeChanges`,
  tetap 53 `VECTOR` dan 14 image fill; selisih 35 node adalah kotak detail
  "latest commit" GitHub yang dirender asinkron dan belum muncul di run itu
  (DOM probe sama: 1132 elemen, 67 SVG, 9389 px). Waktu capture 12.244 ms.
- **Dibanding v0.4.0 di halaman yang sama:** dulu 63 image fill (53 ikon SVG +
  10 `<img>`) dan 0 `VECTOR`; sekarang 14 image fill (3 fallback SVG + 11
  `<img>`) dan 53 `VECTOR`. Konten halaman juga berubah di antara kedua
  capture (teks README, daftar file, penghitung commit).
- **Belum dibuktikan:** edit network vector langsung di UI Figma (drag
  vertex) dan paste payload `VECTOR` di Figma Web.

## 2026-12-31 - Frame viewport + prototype scroll + fixed/sticky (v0.6.0): 3 fixed, sticky flag, Present scroll

Tujuan: capture halaman penuh berakhir di Figma sebagai frame seukuran
viewport yang bisa di-scroll di Present, bukan satu frame sangat tinggi.
`position: fixed` jadi anak fixed Figma, `position: sticky` ditandai. Semua
paste di file scratch `Untitled` baru (Drafts/Free); file tim `PBL` dan
`UAS - Indra Pramudya` tidak disentuh. Tidak ada konten halaman yang disalin
ke catatan ini - hanya angka.

- **Fixture dashboard (headless Chrome, 1247 x 704 CSS, inner 1262 x 704,
  scrollHeight 1217):** 104 elemen, 70 teks, 172 `nodeChanges` (DOCUMENT 1,
  CANVAS 1, FRAME 100, TEXT 70), 1482 blob. Root `body` 1247 x 704, fill
  `#f3f5f8`, `scrollDirection` VERTICAL, `frameMaskDisabled` false
  (Clip content on). Anak: `div.main` (240,0 1007 x 1216.63; berisi
  `div#subhead` 0,56 1007 x 44 sticky + `div.content` 820 x 1116.63),
  `div#sidebar` (0,0 240 x 704), `div#topbar` (240,0 1007 x 56), `div#fab`
  (1159,616 56 x 56).
- **Paste pertama gagal (semua posisi `!`):** Figma me-re-index sibling yang
  posisinya sama dan memindahkan anak pertama (`div.main`) ke puncak
  tumpukan. Copy-back: posisi ` ~`, ` ~O`, ` ~f`, `!`; `div#sidebar`,
  `div#topbar`, `div#fab` kembali `SCROLLS`; sticky tetap
  `STICKY_SCROLLS`. Toggle manual "Fix position when scrolling" pada topbar
  memindahkannya ke posisi `"` dan menulis
  `FIXED_WHEN_CHILD_OF_SCROLLING_FRAME`; tidak ada `fixedChildrenDivider`
  yang ditulis Figma Desktop.
- **Perbaikan urutan:** `position_key(index, count)` di
  `crates/core/src/scene/mod.rs` - kunci sibling unik base 94 atas `!`..`~`,
  lebar tetap per parent (1 digit <= 94 anak, 2 digit di atasnya: indeks 0 ->
  `!!`, 93 -> `!~`, 94 -> `"!`, 95 -> `""`). Canvas tetap `"!"`.
- **Paste + copy-back setelah fix:** 173 `nodeChanges` (FRAME 100, TEXT 70,
  blob 69), posisi dipertahankan persis (`!!"`..`!!%` di root, `!!"`/`!!#` di
  `div.main`), root scroll VERTICAL + `frameMaskDisabled` false,
  `div#sidebar`/`div#topbar`/`div#fab` `FIXED_WHEN_CHILD_OF_SCROLLING_FRAME`,
  `div#subhead` `STICKY_SCROLLS`, tanpa `fixedChildrenDivider`.
- **UI:** panel Layers `body` menampilkan bagian FIXED (`div#fab`,
  `div#topbar`, `div#sidebar`) dan SCROLLS (`div.main`); panel Design
  menampilkan Clip content checked, W 1247, H 704, fill `F3F5F8`; tab
  Prototype Scroll overflow: Vertical. Bukti:
  `docs/assets/dashboard-viewport-figma.png`.
- **Present:** 12 tick roda mouse menggulir ke item 7-14 dan kartu penutup;
  sidebar, topbar dan tombol FAB tetap di tempat. Sticky subhead tidak
  terlihat di bawah topbar fixed (hanya flag; Figma tidak punya offset `top`
  untuk sticky). Bukti: `docs/assets/dashboard-viewport-proto.png`.
- **GitHub live (`github.com/aindragt/CodeToFrame`, Chrome 159, profil uji
  `iconcheck` `--force-device-scale-factor=1 --window-size=1280,900`,
  shortcut asli `Ctrl+Shift+E`):** viewport 1249 x 805 (inner 1264 x 805,
  scrollHeight 10014); 1236 `nodeChanges` = 1234 layer (FRAME 755,
  ROUNDED_RECTANGLE 31, VECTOR 54, TEXT 394), 15 fill IMAGE (15 hash unik),
  674 fill solid, 90 stroke, 12 efek, 16.195 karakter teks, font Inter
  Regular 324 / Medium 12 / SemiBold 57 / Bold 1, 14.063 blob; 54/54 network
  vector valid (61.120 byte blob, 36 region lebih dari satu loop). Root
  `body.logged-out` 1249 x 805, scroll VERTICAL, `frameMaskDisabled` false,
  satu anak `div.logged-out`; `div.Box_3__Na7qEQ` (kotak commit terbaru)
  `STICKY_SCROLLS`; tidak ada anak fixed. Paste scratch + copy-back: 1237
  `nodeChanges`, jumlah layer sama, scroll + sticky dipertahankan, tanpa
  `fixedChildrenDivider`. Bukti: `docs/assets/github-viewport-figma.png`.
  Chrome uji dimatikan; Chrome pengguna (pid 1924, "Mudra Router", profil
  "Profile 2") tidak disentuh.
- **Dokumentasi:** `docs/releases/v0.6.0.md`, `docs/VERIFICATION.md` (baris
  matriks + bagian "Viewport frame, scrolling, fixed and sticky (v0.6.0)"),
  `docs/ARCHITECTURE.md`, `docs/TODO.md`, `README.md`.
- **Belum dibuktikan:** offset sticky (Figma tidak punya CSS `top` untuk
  sticky), scroll horizontal / dua sumbu di Present (hanya tes konverter dan
  assertion payload), fixed di dalam ancestor ber-transform / filter /
  contain / `will-change` (tidak di-hoist), dan Figma Web dengan payload yang
  scroll.

## 2027-01-01 - Capture live indofood.com (v0.7.0): Chrome asli + paste ke figma.com

Tujuan: menutup selisih fidelity yang terlihat saat capture live
`https://www.indofood.com/` di Chrome asli pengguna (Profile 2, sudah login
figma.com, akun Starter; diizinkan pengguna untuk pemeriksaan ini). Halaman
di-capture dengan ekstensi unpacked dari `extension/` lalu ditempel ke file
`Untitled` di `figma.com` milik pengguna; tidak ada akun lain yang disentuh.
Tidak ada konten halaman yang disalin ke catatan ini - hanya angka.

- **Chrome asli:** Chrome 159, jendela 1936 x 1048 physical di DPR 1.25 ->
  viewport CSS 1524 x 756. Klik halaman sekali lalu `Ctrl+Shift+E`; toast
  `Page copied to clipboard` - `252 elements - 4 page fonts`.
- **Paste ke figma.com:** frame `body` 1524 x 756 di x -593 y -315; panel
  Layers menampilkan `body` dan anak `div#vecfig`. Dicocokkan dengan halaman
  asli: ikon bahasa home/ENG/IND, logo Indofood, placeholder kotak cari
  (`SEARCH THIS SITE`) + tombol cari biru, baris menu, satu strip nav biru,
  foto slider dengan 5 dot, dan strip division di dasar viewport.
- **Pemicu fix:** capture live halaman ini menunjukkan sprite ikon bahasa,
  strip nav, kotak cari (placeholder + tombol) dan tracking teks belum cocok
  dengan halaman asli.
- **Fix (commit 62d7bbe, 3bf6438):** sprite `background-position` dan strip
  `repeat-x`/`repeat-y` jadi child rect hasil crop bitmap (`planUrlLayer`,
  `prepareBackgroundCrops`); `<input type=image>` dan input teks paint
  bitmap / value / placeholder (`inputTextNode`), password di-mask jadi bullet
  U+2022; `letter-spacing` + underline/line-through diteruskan ke TEXT node;
  `emit_text` selalu menulis `letterSpacing`; `wasm.rs` menerima
  `letterSpacing`/`underline`/`strike`.
- **Harness headless di viewport yang sama (1524 x 756, setelah fix):** root
  `body` 1524 x 756, clip, scroll vertical; 344 layer (212 FRAME termasuk
  root, 51 RECTANGLE, 81 TEXT), 47 gambar, 4 font. Crop preview lokal
  (`preview.mjs`) untuk dot slider dan strip division byte-identik (SHA-256)
  dengan screenshot Chrome; crop header berbeda hash.
- **Tes:** 43 wasm-feature test lulus (termasuk
  `json_text_letter_spacing_and_decoration_reach_the_node`);
  `tools/dom-convert-test.mjs` dengan fixture `#sprite`, `#strip`,
  `#searchinp`, `#pwinp`, `#goimg`, `#lsdeco` (10 gambar, 1 dilewati, 4 hash di
  bank).
- **Belum dibuktikan:** konten di bawah lipatan viewport (Press Releases,
  konten utama, footer) tidak dibandingkan dengan Chrome; paste di figma.com
  dicek visual, bukan copy-back clipboard; `<select>`, `<textarea>`, dan
  input checkbox/radio/range/color/file/button tidak ada di halaman live.

## 2027-01-02 - Capture dari popup tanpa fokus halaman (v0.7.1)

Tujuan: memperbaiki bug "Capture failed - Clipboard was blocked: click the page
once, then run the capture again" saat capture lewat tombol popup; pengguna
harus cepat-cepat klik halaman dulu supaya berhasil. Semua pengukuran memakai
profil Chrome sementara (bukan profil asli pengguna) dan fixture lokal.

- **Reproduksi (Chrome 159.0.8154.113):** halaman fixture difokuskan, lalu
  `chrome.action.openPopup()` dari service worker membuka popup aksi asli.
  Selama popup terbuka: halaman `{"hasFocus":false,"vis":"visible"}`, popup
  `{"hasFocus":true,"vis":"visible"}`. Klik `#capture` menghasilkan status error
  `Clipboard was blocked: click the page once, then run the capture again` dan
  clipboard Windows tetap kosong. Tes e2e lama tidak menangkapnya karena
  membuka `popup.html` sebagai tab latar sehingga tab halaman tetap fokus.
- **Probe konteks ekstensi (Chrome yang sama):**
  - Service worker: `navigator.clipboard`, `write`, `writeText`, `ClipboardItem`,
    `Blob` semua ada, tetapi `navigator.clipboard.write` dengan `text/html`
    ditolak: `NotAllowedError: Failed to execute 'write' on 'Clipboard': Type
    text/html not supported on write.`
  - Offscreen document: `navigator.clipboard.write` ditolak: `NotAllowedError:
    Failed to execute 'write' on 'Clipboard': Document is not focused.`
  - Offscreen document + `document.execCommand("copy")` dengan listener `copy`
    yang memanggil `event.clipboardData.setData("text/html", ...)` dan
    `setData("text/plain", ...)`: `{"ok":true}`, clipboard Windows berisi
    `HTML Format`, `System.String`, `UnicodeText`, `Text`, `Chromium internal
    source RFH token`, `Chromium internal source URL`, `Locale`, `OEMText`,
    `HAS_BOM=True`, `HAS_FIGMA_MARKER=True`, 198 char.
- **Fix (commit 274384d):** `extension/content.js` `copyHtml()` mengirim
  `{type:"copy-html", html, plainText}` ke `extension/background.js`; background
  membuat/memakai satu offscreen document (`extension/offscreen.html` +
  `extension/offscreen.js`, `reasons:["CLIPBOARD"]`, izin baru `offscreen`,
  pembuatan dijaga promise bersama dan penolakan "single offscreen document"
  ditelan) lalu meneruskan payload; `offscreen.js` menulisnya di event `copy`.
  `navigator.clipboard.write` lokal di content script tetap ada sebagai
  cadangan saat jalur background gagal dan halaman fokus.
- **Probe setelah fix (fixture 3 elemen):** popup asli yang fokus, halaman
  `hasFocus:false`; status popup `{"text":"Page copied to clipboard3elements2text
  layers1boxesOpen Figma and press Ctrl+V.","state":"ok","bad":false}`;
  clipboard berisi payload Figma (49.093 char, marker `(figma)` ada, BOM ada).
  Diulang dua kali: offscreen document baru dibuat lalu yang sudah terbuka -
  keduanya sukses. Shortcut `Ctrl+Shift+E` sesudahnya juga sukses; konteks
  ekstensi: `["BACKGROUND:","OFFSCREEN_DOCUMENT:offscreen.html"]`.
- **Bentuk CF_HTML:** `execCommand("copy")` menulis fragmen verbatim:
  `Version:0.9`, `StartHTML:0000000105`, `StartFragment:0000000141`,
  `<html>\r\n<body>\r\n<!--StartFragment--><meta charset="utf-8"><span
  data-metadata="<!--(figmeta)...` - marker mentah, sama persis dengan bentuk
  yang ditulis Figma sendiri ke clipboard Windows
  (`spikes/clipboard-dump/out/20261221-004941/HTML_Format.txt`: `StartHTML`
  105, `StartFragment` 141, marker mentah) dan yang dicek
  `tools/verify-cf-html.mjs`. Jalur lama `navigator.clipboard.write` meminta
  Chrome mem-parse + serialisasi ulang fragmen sehingga marker ter-escape
  (`&lt;!--(figma)`) dan dibungkus `<html><head>...</head><body>`. Keduanya
  diterima decoder Rust (`extract_from_cf_html` / `unescape_html`) dan
  `decodePayload` e2e.
- **E2E (`npm run test:e2e`, lulus):** manifest
  `permissions:["clipboardWrite","activeTab","scripting","contextMenus","offscreen"]`,
  tanpa `host_permissions`/`content_scripts`/`tabs`. Test 2 sekarang memakai
  popup aksi asli: `popup focus : {"popup":{"hasFocus":true,"vis":"visible"},
  "page":{"hasFocus":false,"vis":"visible"}}`; `popup status : {"text":"Page
  copied to clipboard38elements5text layers25boxesOpen Figma and press Ctrl+V.",
  "state":"ok","bad":false}`; halaman tetap tidak fokus sesudah capture;
  clipboard 64.426 char ter-decode penuh (50 `nodeChanges`, viewport frame
  1021x703 scroll VERTICAL, 5 text nodes, 5 stroke nodes, 2 alpha fill, 10
  gradient, 7 efek, 6 gambar + 81 image blob).
- **Belum dibuktikan:** paste ulang CF_HTML marker-mentah ke Figma tidak
  diulang di rilis ini (bentuk byte-nya sama dengan yang ditulis Figma sendiri
  saat copy dan yang dipakai dump lama); Chrome < 109 tidak punya
  `chrome.offscreen` dan jatuh ke jalur cadangan content script yang masih butuh
  halaman fokus.
