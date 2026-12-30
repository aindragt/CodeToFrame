// Pure-Rust design verifier for CodeToFrame paste payloads (no browser, no Figma).
// It decodes a CF_HTML payload with the REAL Rust decoder (crates/core),
// re-encodes it with the REAL encoder and checks what Figma's clipboard copy-back
// proved when the payload was pasted in Figma Desktop (docs/VERIFICATION.md,
// "Real site"):
//   * decode -> re-encode -> decode gives an identical Message (same types, names,
//     parents, sizes, transforms, fills, strokes, effects, text, fonts)
//   * every image paint carries the same SHA-1 name and its blob bytes hash to it
//   * totals: nodeChanges, layers, image fills, strokes, effects, characters, fonts
//
// Usage:
//   cargo run -p codeframe-core --example roundtrip -- <clipboard.html> [--json out.json]
use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write as _;
use std::fs;

use codeframe_core::{Codec, Payload, Value};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 2 {
        eprintln!("usage: roundtrip <clipboard.html> [--json out.json]");
        std::process::exit(2);
    }
    let html = fs::read_to_string(&args[1]).expect("read clipboard html");
    // Chromium hands the fragment over HTML-escaped (data-buffer="&lt;!--(figma)..."), so
    // unescape the attribute value before extracting the payload, the way a browser does.
    let html = html
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"");
    let raw = codeframe_core::extract_from_cf_html(&html).expect("extract fig-kiwi payload");
    let payload = Payload::decode(&raw).expect("decode fig-kiwi payload");
    let codec = Codec::new(&payload.schema);
    let original = payload.message_bytes().expect("decompress message");
    let msg = codec
        .decode_by_name("Message", &original)
        .expect("decode Message");

    // Re-encode the decoded Message and decode it again: the same values must come back.
    let reencoded = codec
        .encode_by_name("Message", &msg)
        .expect("re-encode Message");
    let msg2 = codec
        .decode_by_name("Message", &reencoded)
        .expect("decode re-encoded Message");
    let byte_identical = reencoded == original;
    let same_after_reencode = msg == msg2;

    // blobs[i] = byte array carried by the payload (one per image dataBlob index)
    // decodes as Value::Object (a byte map), so the fields are the bytes in order
    let mut blobs: Vec<Vec<u8>> = Vec::new();
    if let Some(Value::Array(list)) = msg.get("blobs") {
        for blob in list {
            let m = blob.as_message().and_then(|m| m.get("bytes"));
            let bytes = match m {
                Some(Value::Array(v)) => v.iter().map(value_to_u8).collect::<Vec<u8>>(),
                Some(Value::Object(m)) => m
                    .fields
                    .iter()
                    .map(|(_, v)| value_to_u8(v))
                    .collect::<Vec<u8>>(),
                other => panic!("unexpected blob bytes value: {other:?}"),
            };
            blobs.push(bytes);
        }
    }

    let mut types: BTreeMap<String, usize> = BTreeMap::new();
    let mut fills_solid = 0usize;
    let mut fills_image = 0usize;
    let mut strokes = 0usize;
    let mut effects = 0usize;
    let mut chars = 0usize;
    let mut fonts: BTreeMap<String, usize> = BTreeMap::new();
    let mut hashes: BTreeSet<String> = BTreeSet::new();
    let mut image_blob_ok = 0usize;
    let mut image_blob_bad: Vec<String> = Vec::new();
    let mut other_paints: BTreeMap<String, usize> = BTreeMap::new();
    let nodes = msg.array("nodeChanges").unwrap_or(&[]);
    for node in nodes {
        let Some(m) = node.as_message() else { continue };
        let ty = type_name(m.get("type"));
        *types.entry(ty.clone()).or_default() += 1;
        for field in ["fillPaints", "strokePaints"] {
            for p in m.array(field).unwrap_or(&[]) {
                let Some(p) = p.as_message() else { continue };
                let kind = p.get("type").and_then(|v| v.as_u32()).unwrap_or(u32::MAX);
                match kind {
                    0 => fills_solid += 1,
                    5 if field == "fillPaints" => {
                        fills_image += 1;
                        if let Some(img) = p.sub("image") {
                            let name = img.text("name").unwrap_or("").to_string();
                            let idx = img.uint("dataBlob").unwrap_or(u32::MAX);
                            hashes.insert(name.clone());
                            let ok = blobs
                                .get(idx as usize)
                                .map(|b| sha1_hex(b) == name)
                                .unwrap_or(false);
                            if ok {
                                image_blob_ok += 1;
                            } else if !image_blob_bad.contains(&name) {
                                image_blob_bad.push(name);
                            }
                        }
                    }
                    other => {
                        if other != 0 {
                            *other_paints
                                .entry(format!("{field}:type{other}"))
                                .or_default() += 1;
                        }
                    }
                }
            }
        }
        if !m.array("strokePaints").unwrap_or(&[]).is_empty() {
            strokes += 1;
        }
        if !m.array("effects").unwrap_or(&[]).is_empty() {
            effects += 1;
        }
        if ty == "TEXT" {
            if let Some(td) = m.sub("textData") {
                chars += td
                    .text("characters")
                    .map(|s| s.chars().count())
                    .unwrap_or(0);
            }
            let f = m.sub("fontName");
            let key = format!(
                "{}/{}",
                f.and_then(|f| f.text("family")).unwrap_or("?"),
                f.and_then(|f| f.text("style")).unwrap_or("?")
            );
            *fonts.entry(key).or_default() += 1;
        }
    }

    println!("file          {}", args[1]);
    println!(
        "payload       {} bytes, fig-kiwi v{}",
        raw.len(),
        payload.version
    );
    println!(
        "message       {} bytes -> re-encoded {} bytes, byte-identical: {}, re-decode equal: {}",
        original.len(),
        reencoded.len(),
        byte_identical,
        same_after_reencode
    );
    println!("nodeChanges   {}", nodes.len());
    for (k, v) in &types {
        println!("  type {k:<18} {v}");
    }
    println!("fills         SOLID {fills_solid}, IMAGE {fills_image}; stroke nodes {strokes}; effect nodes {effects}");
    println!("characters    {chars}");
    for (k, v) in &fonts {
        println!("  font {k:<18} {v}");
    }
    println!(
        "images        {} unique names, {} image fills whose blob hashes to the paint name, {} bad",
        hashes.len(),
        image_blob_ok,
        image_blob_bad.len()
    );
    for bad in &image_blob_bad {
        println!("  BAD {bad}");
    }
    for (k, v) in &other_paints {
        println!("  other paints {k}: {v}");
    }

    if let Some(i) = args.iter().position(|a| a == "--json") {
        let out = args.get(i + 1).expect("--json needs a path");
        let esc = |s: &str| s.replace('\\', "\\\\").replace('"', "\\\"");
        let mut js = String::from("{\n");
        let _ = writeln!(js, "  \"file\": \"{}\",", esc(&args[1]));
        let _ = writeln!(js, "  \"payloadBytes\": {},", raw.len());
        let _ = writeln!(js, "  \"version\": {},", payload.version);
        let _ = writeln!(js, "  \"messageBytes\": {},", original.len());
        let _ = writeln!(js, "  \"reencodedBytes\": {},", reencoded.len());
        let _ = writeln!(js, "  \"byteIdentical\": {},", byte_identical);
        let _ = writeln!(js, "  \"sameAfterReencode\": {},", same_after_reencode);
        let _ = writeln!(js, "  \"nodeChanges\": {},", nodes.len());
        let join = |m: &BTreeMap<String, usize>| {
            m.iter()
                .map(|(k, v)| format!("\"{}\": {}", esc(k), v))
                .collect::<Vec<_>>()
                .join(", ")
        };
        let _ = writeln!(js, "  \"types\": {{{}}},", join(&types));
        let _ = writeln!(js, "  \"fillsSolid\": {},", fills_solid);
        let _ = writeln!(js, "  \"fillsImage\": {},", fills_image);
        let _ = writeln!(js, "  \"strokeNodes\": {},", strokes);
        let _ = writeln!(js, "  \"effectNodes\": {},", effects);
        let _ = writeln!(js, "  \"characters\": {},", chars);
        let _ = writeln!(js, "  \"fonts\": {{{}}},", join(&fonts));
        let _ = writeln!(js, "  \"uniqueImages\": {},", hashes.len());
        let _ = writeln!(js, "  \"imageBlobOk\": {},", image_blob_ok);
        let _ = writeln!(js, "  \"imageBlobBad\": {}", image_blob_bad.len());
        js += "}\n";
        fs::write(out, js).expect("write json");
        println!("json          {out}");
    }
    if !same_after_reencode || !image_blob_bad.is_empty() {
        std::process::exit(1);
    }
}

/// Bytes may decode as Byte, Uint, Int or Enum depending on the schema definition.
fn value_to_u8(v: &Value) -> u8 {
    match v {
        Value::Byte(b) => *b,
        Value::Uint(u) => *u as u8,
        Value::Int(i) => *i as u8,
        Value::Enum(e) => *e as u8,
        _ => 0,
    }
}

fn type_name(v: Option<&Value>) -> String {
    const NAMES: [&str; 14] = [
        "NONE",
        "DOCUMENT",
        "CANVAS",
        "GROUP",
        "FRAME",
        "BOOLEAN_OPERATION",
        "VECTOR",
        "STAR",
        "LINE",
        "ELLIPSE",
        "RECTANGLE",
        "REGULAR_POLYGON",
        "ROUNDED_RECTANGLE",
        "TEXT",
    ];
    match v.and_then(|v| v.as_u32()) {
        Some(i) => NAMES
            .get(i as usize)
            .map(|s| s.to_string())
            .unwrap_or_else(|| format!("TYPE_{i}")),
        None => "?".into(),
    }
}

/// Minimal SHA-1 (FIPS 180-4) so the verifier needs no extra crate.
fn sha1_hex(data: &[u8]) -> String {
    let mut h: [u32; 5] = [0x67452301, 0xEFCDAB89, 0x98BADCFE, 0x10325476, 0xC3D2E1F0];
    let ml = (data.len() as u64) * 8;
    let mut msg = data.to_vec();
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&ml.to_be_bytes());
    for chunk in msg.chunks(64) {
        let mut w = [0u32; 80];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[4 * i],
                chunk[4 * i + 1],
                chunk[4 * i + 2],
                chunk[4 * i + 3],
            ]);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }
        let (mut a, mut b, mut c, mut d, mut e) = (h[0], h[1], h[2], h[3], h[4]);
        for (i, wi) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((b & c) | (!b & d), 0x5A827999u32),
                20..=39 => (b ^ c ^ d, 0x6ED9EBA1),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1BBCDC),
                _ => (b ^ c ^ d, 0xCA62C1D6),
            };
            let t = a
                .rotate_left(5)
                .wrapping_add(f)
                .wrapping_add(e)
                .wrapping_add(k)
                .wrapping_add(*wi);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = t;
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
    }
    h.iter().map(|x| format!("{x:08x}")).collect()
}
