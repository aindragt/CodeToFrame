# Temuan Spike: Figma Clipboard (fig-kiwi)

Tanggal: 2026-12-21
Dump sumber: `out/20261221-004941/` (copy dari Figma Desktop, format versi 110)

## Struktur clipboard

Windows format: `HTML Format` (CF_HTML) saja. Tidak ada custom MIME.

```
Version:0.9
StartHTML / EndHTML / StartFragment / EndFragment
<html><body><!--StartFragment-->
  <meta charset="utf-8">
  <span data-metadata="<!--(figmeta)BASE64_JSON(/figmeta)-->"></span>
  <span data-buffer="<!--(figma)BASE64_FIGKIWI(/figma)-->"></span>
<!--EndFragment--></body></html>
```

`figmeta` (JSON):
```json
{ "fileKey": "...", "pasteID": 1063226622, "dataType": "scene", "editorType": "design",
  "environment": "www.figma.com", "selectedNodeData": "5326:590|4|0|0", "imageHashes": {} }
```

`figma` = payload fig-kiwi:
- offset 0: `"fig-kiwi"` (8 byte)
- offset 8: u32 LE versi (di dump ini **110**)
- lalu blok berulang: u32 LE panjang + byte
  - chunk 0 = Kiwi **binary schema** (raw deflate di dump ini) → 680 definisi
  - chunk 1 = Kiwi **Message** (zstd, magic `28 B5 2F FD`) → nodeChanges

Schema ikut di dalam payload, jadi reader tidak perlu hardcode field. Codec per chunk harus di-sniff
(`28 B5 2F FD` = zstd, selain itu coba raw deflate).

## Roundtrip

- decode → encode ulang dengan `kiwi-schema` menghasilkan panjang identik (40006 byte), byte tidak identik.
- Figma menerima payload hasil re-encode.

## Hasil uji varian

| Varian | Isi | Hasil |
|---|---|---|
| roundtrip `--rename` | payload asli, satu FRAME di-rename | Muncul, nama berubah → **re-encode valid** |
| v2 | payload asli + 1 FRAME baru | Login Page + node baru muncul (geometri node baru tidak sesuai) |
| v4 | 4 node saja (doc, canvas, Login Page, frame baru), blobs kosong | Login Page **muncul lengkap dengan isinya** → data bukan dari payload |
| v5 | 3 node (doc, canvas, frame baru), tanpa Login Page | Login Page tetap muncul → konfirmasi di atas |
| **v11** | 3 node + **pasteID & fileKey diacak** | **Hanya frame sintetis kita yang muncul** |

### Kesimpulan kunci (v11)

`pasteID` / `fileKey` asli bertindak sebagai **kunci registry di sisi Figma**. Selama nilainya cocok dengan
sesi copy yang pernah ada, Figma me-resolve scene asli dari registry dan mengabaikan tree kita.
Dengan pasteID + fileKey baru yang tidak terdaftar, Figma memakai isi clipboard apa adanya.

**Konsekuensi untuk produk:** scene harus ditulis 100% oleh kita, dengan `pasteID` unik per operasi copy.
Ini justru kondisi yang kita inginkan — tidak ada ketergantungan ke server Figma, tidak perlu browsing
session, tidak butuh akun.

### Aturan node untuk scene mandiri (dari v13–v18)

- `DOCUMENT` dan `CANVAS` **tidak boleh** dibuat dengan sessionID baru; pakai guid `0:0` dan `0:1`
  (seperti v11/v14 yang berhasil; v13 yang memakai sessionID baru untuk keduanya gagal total).
- Node lain (FRAME/RECTANGLE/TEXT) memakai sessionID file asal (mis. 5326); sessionID baru untuk
  node anak belum diuji ulang setelah temuan DOCUMENT/CANVAS.
- `parentIndex.position` = `"!"`, `"\""`, dst. untuk urutan anak.
- v18: TEKS 100% SINTETIS (glyph garis buatan tangan "HELLO", derivedTextData dihitung manual,
  tanpa font/blob asli) **berhasil tampil** di Figma setelah kontur ditutup eksplisit.
  → Figma tidak memvalidasi teks terhadap font yang ter-install; cukup outline + metrik.

Catatan: node tambahan pada v2 tampil sebagai placeholder (geometri diabaikan) karena tree-nya
tidak konsisten dengan registry; pada payload mandiri geometri dibaca normal.

## Format node (dari schema 680 definisi)

`Message`: `type`, `sessionID`, `nodeChanges[]`, `blobs[]`, `pasteID`, `pasteFileKey`, ...
`NodeChange`: `guid`, `phase`, `parentIndex{guid,position}`, `type`, `name`, `visible`, `opacity`,
`size`, `transform{m00,m01,m02,m10,m11,m12}`, `fillPaints[]`, `strokeWeight`, `strokeAlign`, ...

Paint SOLID membawa `color{r,g,b,a}` + `authoredColor{space:"DEFAULT",c0..c3}`.

`position` pada `parentIndex` adalah string urutan anak (`!` = pertama, `"` = berikutnya, dst.).

## Teks: derivedTextData + glyph outline wajib

Percobaan v14 (frame + card + TEXT tanpa `derivedTextData`, `blobs` kosong) → frame & card muncul,
**teks tidak muncul**. Artinya Figma pada jalur paste **tidak menghitung layout teks sendiri**;
ia menggambar dari data glyph yang dibawa payload.

v16 (node TEXT template utuh, `derivedTextData` + 86 blob dibiarkan) → teks muncul normal warna hitam.
Jadi `derivedTextData` + blob adalah syarat tampilnya teks.

### Struktur derivedTextData

```
layoutSize                      Vector     ukuran hasil layout
baselines[]                     { position, width, lineY, lineHeight, lineAscent,
                                  firstCharacter, endCharacter }
glyphs[]                        { commandsBlob, position, fontSize, firstCharacter,
                                  advance, rotation }
fontMetaData[]                  { key{family,style,postscript}, fontLineHeight,
                                  fontStyle, fontWeight }
truncationStartIndex, truncatedHeight     (-1 bila tidak terpotong)
logicalIndexToCharacterOffsetMap[]        posisi x kumulatif per karakter
```

Catatan: `position` glyph/baseline relatif terhadap origin node teks dan **sudah termasuk
offset horizontal dari text-align**. `advance` dalam em (dikalikan fontSize untuk dapat px).
Koordinat glyph dalam em juga, **y naik ke atas**, origin di baseline.

### Format blob glyph (commandsBlob)

Stream opcode + float32 LE, terverifikasi 85 dari 86 blob:

| opcode | arti | titik |
|---|---|---|
| `0x00` | tutup / akhir subpath | – |
| `0x01` | moveTo | 1 |
| `0x02` | lineTo | 1 |
| `0x03` | quadratic bezier | 2 (kontrol, akhir) |

Titik = `(x, y)` float32. Contoh "H": bbox y `[0, 0.700]` (cap height), "e": y `[-0.012, 0.512]`
(x-height). Blob 85 (744 byte) bukan glyph — format lain, tidak dirujuk glyph mana pun.

Dua aturan tambahan yang terverifikasi dari 85 blob (re-encode byte-identik):

1. **Kontur selalu ditutup eksplisit**: titik terakhir tiap subpath sama dengan titik pertama
   (ada `lineTo`/kurva kembali ke awal), baru kemudian `0x00`. Tanpa ini Figma menggambar
   bentuk rusak.
2. **Arah winding**: subpath luar berlawanan arah jarum jam di ruang em (signed area negatif,
   y naik ke atas), lubang searah jarum jam (area positif). Fill rule = nonzero.
   Contoh: "e" = kontur luar area `-0.154`, lubang `+0.021`.

Blob per glyph independen: satu glyph = satu stream, dirujuk `glyphs[].commandsBlob`.


## Teks dari font sungguhan (v19)

`tools/ttf.mjs` membaca TTF langsung (head/hhea/maxp/hmtx/cmap format 4/loca/glyf) dan mengubah
kontur TrueType menjadi blob Figma. `tools/make-text-font.mjs` menyusun scene dengan teks
"Hello Figma" 40px dari `C:\Windows\Fonts\segoeui.ttf`.

Hasil di Figma: teks terbaca jelas, kurva halus (tidak patah), spasi antar huruf normal.

Artinya rantai lengkap sudah terbukti: **font file → outline → blob → clipboard → Figma**, tanpa
font perlu ter-install dengan nama tertentu dan tanpa data dari dump Figma (selain schema).

Catatan implementasi:
- Kurva TrueType (quadratic) dipetakan langsung ke opcode `0x03`; CFF/cubic (OpenType `.otf`)
  belum ditangani.
- Glyph komposit (`numberOfContours < 0`, mis. huruf beraksen) belum ditangani.
- `advance` per glyph diambil dari `hmtx`; kerning (`GPOS`/`kern`) belum diterapkan.
- Koordinat dinormalisasi dengan `unitsPerEm`, jadi ukuran font bebas.

## Tool yang dibuat

- `tools/clipboard-dump.ps1` / `clipboard-watch.ps1` — dump semua format clipboard
- `tools/set-clipboard-html.ps1` — set CF_HTML dari file (butuh `powershell -STA`)
- `tools/make-scene.mjs`, `make-scene2.mjs`, `make-variants*.mjs` — generator varian uji
- `tools/figma-clipboard.mjs` — decode → modifikasi → encode ulang
- `tools/dump-message.mjs` — dump payload ke JSON
- `tools/inspect-schema.mjs` — cetak definisi schema kiwi
