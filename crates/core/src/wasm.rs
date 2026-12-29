//! WebAssembly entry point.
//!
//! The extension cannot run native code, so the same engine is compiled to
//! `wasm32-unknown-unknown` and called from a content script. The ABI is plain
//! C-style: no `wasm-bindgen`, no glue generator, no extra build tooling.
//!
//! Calling convention:
//!
//! ```text
//! ptr  = cf_alloc(len)          // caller writes `len` bytes at `ptr`
//! out  = cf_build_paste(ptr,len)
//! n    = cf_result_len(out)     // u32 little endian at `out`
//! html = out[4 .. 4+n]          // UTF-8
//! cf_free(out, 4+n)
//! ```
//!
//! A non-zero status byte at `out[4]` means the call failed and the rest of the
//! buffer is a human readable error instead of HTML.

use std::alloc::{alloc, dealloc, Layout};

use crate::scene::text::TextSpec;
use crate::{
    BackgroundLayer, ConicGradient, Element, Frame, GradientStop, ImageFill, ImageScaleMode,
    LinearGradient, RadialGradient, Rect, Rgba, Scene, Shadow, Templates,
};

/// Build a Figma clipboard document from a scene description in JSON.
///
/// The returned buffer carries a 4-byte little-endian length, a 1-byte status
/// (`0` ok, `1` error) and then either the HTML or an error message.
///
/// # Safety
/// `ptr` must point at `len` initialised bytes previously returned by
/// [`cf_alloc`], and the caller must not use it afterwards.
#[no_mangle]
pub unsafe extern "C" fn cf_build_paste(ptr: *const u8, len: usize) -> *mut u8 {
    let input = std::slice::from_raw_parts(ptr, len);
    match std::str::from_utf8(input) {
        Ok(text) => match std::panic::catch_unwind(|| build_from_json(text)) {
            Ok(Ok(html)) => pack(0, html.as_bytes()),
            Ok(Err(e)) => pack(1, e.to_string().as_bytes()),
            // A panic in wasm becomes a trap and loses its message. Surface what
            // we can, because a bare `unreachable` in the console tells nobody
            // anything useful.
            Err(_) => pack(
                1,
                format!(
                    "internal error: build panicked on a {} byte scene; {}",
                    len,
                    last_panic()
                )
                .as_bytes(),
            ),
        },
        Err(e) => pack(1, format!("input is not valid UTF-8: {e}").as_bytes()),
    }
}

/// Record the last panic message so it can be returned instead of swallowed.
fn last_panic() -> String {
    PANIC_LAST
        .lock()
        .ok()
        .and_then(|g| g.clone())
        .unwrap_or_else(|| "no panic message recorded".into())
}

static PANIC_LAST: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

/// Fixed-size slot the panic hook writes into, readable from JS **after** a trap.
///
/// A wasm build uses `panic = "abort"`, so `catch_unwind` cannot help and the
/// usual hook output goes nowhere. Writing the message into linear memory means a
/// caller can still read it once the trap has unwound: read the pointer from
/// [`cf_panic_slot`] *before* the call, then read the bytes afterwards.
static mut PANIC_SLOT: [u8; 512] = [0; 512];
static mut PANIC_SLOT_LEN: usize = 0;

/// Address of the panic slot. Call before `cf_build_paste`.
#[no_mangle]
pub extern "C" fn cf_panic_slot() -> *const u8 {
    std::ptr::addr_of!(PANIC_SLOT) as *const u8
}

/// Address of the length word for the panic slot. Call before `cf_build_paste`.
#[no_mangle]
pub extern "C" fn cf_panic_slot_len() -> *const usize {
    std::ptr::addr_of!(PANIC_SLOT_LEN)
}

fn write_panic_slot(message: &str) {
    let bytes = message.as_bytes();
    let n = bytes.len().min(511);
    // SAFETY: single-threaded wasm with no reentrancy; the slot lives for the
    // whole program and nothing else writes these statics.
    unsafe {
        let base = std::ptr::addr_of_mut!(PANIC_SLOT) as *mut u8;
        std::ptr::copy_nonoverlapping(bytes.as_ptr(), base, n);
        *base.add(n) = 0;
        PANIC_SLOT_LEN = n;
    }
}

/// Install a panic hook that records messages for [`last_panic`] and the slot.
///
/// Call once before the first build. Safe to call more than once.
#[no_mangle]
pub extern "C" fn cf_init() {
    use std::sync::Once;
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        std::panic::set_hook(Box::new(|info| {
            let message = info.to_string();
            write_panic_slot(&message);
            if let Ok(mut slot) = PANIC_LAST.lock() {
                *slot = Some(message);
            }
        }));
    });
}

/// Allocate `len` bytes for the caller to write into.
///
/// The returned block must be released with [`cf_free`] using the same `len`.
#[no_mangle]
pub extern "C" fn cf_alloc(len: usize) -> *mut u8 {
    if len == 0 {
        return std::ptr::null_mut();
    }
    // Alignment 1 is enough for byte buffers, and using it for every allocation
    // keeps cf_alloc/cf_free symmetric: `dealloc` must be given the same layout
    // the block was allocated with, so the align has to match on both sides.
    match Layout::from_size_align(len, 1) {
        Ok(layout) => unsafe { alloc(layout) },
        Err(_) => std::ptr::null_mut(),
    }
}

/// # Safety
/// `ptr` must come from [`cf_alloc`] with the same `len`.
#[no_mangle]
pub unsafe extern "C" fn cf_free(ptr: *mut u8, len: usize) {
    if ptr.is_null() || len == 0 {
        return;
    }
    if let Ok(layout) = Layout::from_size_align(len, 1) {
        dealloc(ptr, layout);
    }
}

/// Length of a result buffer, read from its first 4 bytes.
///
/// # Safety
/// `ptr` must come from `cf_build_paste`.
#[no_mangle]
pub unsafe extern "C" fn cf_result_len(ptr: *const u8) -> usize {
    if ptr.is_null() {
        return 0;
    }
    let bytes = std::slice::from_raw_parts(ptr, 4);
    u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as usize
}

/// Result buffer layout:
///   bytes 0..4  little-endian u32 length of `data`
///   byte  4     status (0 ok, 1 error)
///   bytes 5..   `data`
///
/// The length counts `data` only, so the total allocation is `5 + data.len()`.
fn pack(status: u8, data: &[u8]) -> *mut u8 {
    let total = 5 + data.len();
    let out = cf_alloc(total);
    if out.is_null() {
        return out;
    }
    let len = data.len() as u32;
    unsafe {
        std::ptr::copy_nonoverlapping(len.to_le_bytes().as_ptr(), out, 4);
        *out.add(4) = status;
        std::ptr::copy_nonoverlapping(data.as_ptr(), out.add(5), data.len());
    }
    out
}

/// Scene JSON -> clipboard HTML.
///
/// The schema is intentionally small and boring, because the extension authors
/// it and nothing else consumes it:
///
/// ```json
/// {
///   "name": "Page",
///   "elements": [
///     { "frame": { "name": "Card", "width": 480, "height": 260,
///                  "x": 0, "y": 0, "fill": "#ffffff",
///                  "children": [ ... ] } },
///     { "rect": { "name": "Banner", "width": 400, "height": 120,
///                 "x": 40, "y": 40, "fill": "#1e6f50", "radius": 16,
///                 "gradient": { "angle": 135,
///                               "stops": [ { "color": "#1e6f50", "position": 0 },
///                                          { "color": "#22d3ee", "position": 1 } ] },
///                 "shadows": [ { "x": 0, "y": 8, "blur": 24, "spread": -4,
///                                "color": "#00000029" } ] } },
///     { "text": { "characters": "Hello", "x": 40, "y": 24, "size": 32,
///                 "fill": "#000000" } }
///   ]
/// }
/// ```
///
/// Frames nest through `children`; `rect` and `text` are leaves.
fn build_from_json(text: &str) -> crate::Result<String> {
    let root: serde_json::Value = serde_json::from_str(text)
        .map_err(|e| crate::Error(format!("scene JSON: {e}")))?;

    let name = root
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("CodeToFrame")
        .to_string();

    let elements = root
        .get("elements")
        .and_then(|v| v.as_array())
        .ok_or_else(|| crate::Error("scene JSON needs an `elements` array".into()))?;

    let mut built = Vec::with_capacity(elements.len());
    for el in elements {
        built.push(element_from_json(el)?);
    }

    let scene = Scene {
        name,
        elements: built,
    };
    let templates = Templates::bundled()?;
    let options = crate::PasteOptions {
        images: images_field(&root),
        ..Default::default()
    };
    let out = crate::build_paste_with_options(&scene, &templates, options)?;
    Ok(out.html)
}

/// `images: { "<sha1 hex>": "<base64 of the image file>" }` at the top level.
/// Entries with a bad hash or bad base64 are skipped; a layer that references
/// a missing image simply loses that layer instead of failing the whole paste.
fn images_field(root: &serde_json::Value) -> Vec<(String, Vec<u8>)> {
    let Some(obj) = root.get("images").and_then(|v| v.as_object()) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for (hash, value) in obj {
        if !is_sha1_hex(hash) {
            continue;
        }
        let Some(b64) = value.as_str() else { continue };
        if let Ok(bytes) = crate::base64_decode(b64) {
            out.push((hash.to_ascii_lowercase(), bytes));
        }
    }
    out
}

fn is_sha1_hex(s: &str) -> bool {
    s.len() == 40 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn sha1_bytes(hex: &str) -> Option<[u8; 20]> {
    if !is_sha1_hex(hex) {
        return None;
    }
    let mut out = [0u8; 20];
    for (i, slot) in out.iter_mut().enumerate() {
        *slot = u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16).ok()?;
    }
    Some(out)
}

fn element_from_json(v: &serde_json::Value) -> crate::Result<Element> {
    if let Some(frame) = v.get("frame") {
        let children = frame
            .get("children")
            .and_then(|c| c.as_array())
            .map(|arr| {
                arr.iter()
                    .map(element_from_json)
                    .collect::<crate::Result<Vec<_>>>()
            })
            .transpose()?
            .unwrap_or_default();
        return Ok(Element::Frame(Frame {
            name: str_field(frame, "name", "Frame"),
            size: (num_field(frame, "width", 100.0), num_field(frame, "height", 100.0)),
            position: (num_field(frame, "x", 0.0), num_field(frame, "y", 0.0)),
            fill: fill_field(frame)?,
            backgrounds: backgrounds_field(frame)?,
            shadows: shadows_field(frame)?,
            radius: num_field(frame, "radius", 0.0),
            stroke: border_field(frame)?,
            opacity: num_field(frame, "opacity", 1.0),
            children,
        }));
    }

    if let Some(rect) = v.get("rect") {
        return Ok(Element::Rect(Rect {
            name: str_field(rect, "name", "Rect"),
            size: (num_field(rect, "width", 100.0), num_field(rect, "height", 100.0)),
            position: (num_field(rect, "x", 0.0), num_field(rect, "y", 0.0)),
            fill: fill_field(rect)?,
            backgrounds: backgrounds_field(rect)?,
            shadows: shadows_field(rect)?,
            radius: num_field(rect, "radius", 0.0),
            stroke: border_field(rect)?,
            opacity: num_field(rect, "opacity", 1.0),
        }));
    }

    if let Some(text) = v.get("text") {
        let characters = text
            .get("characters")
            .and_then(|c| c.as_str())
            .ok_or_else(|| crate::Error("text element needs `characters`".into()))?;
        // The font travels with the call so the extension does not have to know
        // where the glyph outlines come from. Without explicit bytes, pick one of
        // the bundled Inter weights from the CSS weight the page computed.
        let font = match text.get("font").and_then(|f| f.as_str()) {
            Some(b64) => crate::base64_decode(b64)
                .map_err(|e| crate::Error(format!("text `font` is not base64: {e}")))?,
            None => bundled_font(num_field(text, "weight", 400.0).round() as i32).to_vec(),
        };
        let mut spec = TextSpec::new(characters.to_string(), std::sync::Arc::new(font))
            .at(num_field(text, "x", 0.0), num_field(text, "y", 0.0))
            .size(num_field(text, "size", 16.0))
            .color(color_field(text)?.unwrap_or(Rgba::BLACK))
            .opacity(num_field(text, "opacity", 1.0))
            .line_height(num_field(text, "lineHeight", 1.25));
        if let Some(b) = text.get("baseline").and_then(|b| b.as_f64()) {
            spec = spec.baseline(b as f32);
        }
        if let Some(w) = text.get("width").and_then(|w| w.as_f64()) {
            if w > 0.0 {
                spec = spec.width(w as f32);
            }
        }
        if let Some(h) = text.get("height").and_then(|h| h.as_f64()) {
            if h > 0.0 {
                spec = spec.box_height(h as f32);
            }
        }
        if let Some(align) = text.get("align").and_then(|a| a.as_str()) {
            spec = spec.align(crate::scene::text::TextAlign::from_name(align));
        }
        return Ok(Element::Text(spec));
    }

    Err(crate::Error(
        "each element needs one of `frame`, `rect` or `text`".into(),
    ))
}

/// Inter faces bundled into the module, chosen by CSS weight.
///
/// Static faces rather than the variable font: reading named instances out of
/// `fvar`/`gvar` is a second font engine, and correct bold outlines are worth
/// more than saving a few hundred kilobytes in a local extension.
fn bundled_font(weight: i32) -> &'static [u8] {
    match weight {
        ..=449 => include_bytes!("../assets/fonts/Inter-Regular.ttf"),
        450..=549 => include_bytes!("../assets/fonts/Inter-Medium.ttf"),
        550..=649 => include_bytes!("../assets/fonts/Inter-SemiBold.ttf"),
        _ => include_bytes!("../assets/fonts/Inter-Bold.ttf"),
    }
}

fn str_field(v: &serde_json::Value, key: &str, default: &str) -> String {
    v.get(key)
        .and_then(|s| s.as_str())
        .unwrap_or(default)
        .to_string()
}

fn num_field(v: &serde_json::Value, key: &str, default: f32) -> f32 {
    v.get(key).and_then(|n| n.as_f64()).map(|n| n as f32).unwrap_or(default)
}

fn fill_field(v: &serde_json::Value) -> crate::Result<Option<Rgba>> {
    color_field(v)
}

/// Border of a box from the flat JSON fields the converter writes:
/// `stroke` (colour), `strokeWidth` (uniform px, the historical field),
/// optional `borderWidths: [top, right, bottom, left]` and optional
/// `borderStyle: "solid" | "dashed" | "dotted"`. A border whose four widths are
/// zero (or without a colour) is dropped, so an element never gets an empty
/// stroke.
fn border_field(v: &serde_json::Value) -> crate::Result<Option<crate::scene::Border>> {
    let Some(color) = color_opt(v, "stroke")? else {
        return Ok(None);
    };
    let style = crate::scene::BorderStyle::from_name(&str_field(v, "borderStyle", "solid"));
    let uniform = num_field(v, "strokeWidth", 1.0).max(0.0);
    let widths = match v.get("borderWidths").and_then(|w| w.as_array()) {
        Some(arr) if arr.len() == 4 => {
            let mut out = [0.0f32; 4];
            for (i, slot) in out.iter_mut().enumerate() {
                *slot = arr[i].as_f64().map(|n| n.max(0.0) as f32).unwrap_or(0.0);
            }
            out
        }
        _ => [uniform; 4],
    };
    let border = crate::scene::Border {
        color,
        widths,
        style,
    };
    Ok(if border.has_any() { Some(border) } else { None })
}

/// `layers: [ { kind: "linear", angle, stops } | { kind: "radial", cx, cy, rx,
/// ry, stops } | { kind: "conic", cx, cy, from, stops } | { kind: "image", hash,
/// width, height, mode } ]` in CSS order (first = topmost). `cx/cy/rx/ry` are
/// CSS px from the box's top-left corner; `from` is CSS degrees. The older
/// single `gradient: { angle, stops }` field is still accepted when `layers` is
/// absent. Layers with unknown kinds or fewer than two stops are ignored.
fn backgrounds_field(v: &serde_json::Value) -> crate::Result<Vec<BackgroundLayer>> {
    let mut out = Vec::new();
    if let Some(arr) = v.get("layers").and_then(|l| l.as_array()) {
        for layer in arr {
            match layer.get("kind").and_then(|k| k.as_str()) {
                Some("linear") => {
                    if let Some(g) = linear_gradient_from(layer)? {
                        out.push(BackgroundLayer::Linear(g));
                    }
                }
                Some("radial") => {
                    if let Some(g) = radial_gradient_from(layer)? {
                        out.push(BackgroundLayer::Radial(g));
                    }
                }
                Some("conic") => {
                    if let Some(g) = conic_gradient_from(layer)? {
                        out.push(BackgroundLayer::Conic(g));
                    }
                }
                Some("image") => {
                    if let Some(img) = image_layer_from(layer) {
                        out.push(BackgroundLayer::Image(img));
                    }
                }
                _ => {}
            }
        }
        return Ok(out);
    }
    if let Some(g) = v.get("gradient").filter(|g| !g.is_null()) {
        if let Some(g) = linear_gradient_from(g)? {
            out.push(BackgroundLayer::Linear(g));
        }
    }
    Ok(out)
}

/// Shared stop list: `stops: [{ color: "#rrggbb[aa]", position: 0..1 }]`.
fn gradient_stops_from(g: &serde_json::Value) -> crate::Result<Vec<GradientStop>> {
    let mut stops = Vec::new();
    if let Some(arr) = g.get("stops").and_then(|s| s.as_array()) {
        for s in arr {
            if let Some(color) = color_opt(s, "color")? {
                stops.push(GradientStop {
                    color,
                    position: num_field(s, "position", 0.0).clamp(0.0, 1.0),
                });
            }
        }
    }
    Ok(stops)
}

/// `{ angle: <deg>, stops: [...] }`. Fewer than two stops cannot form a
/// gradient, so the layer is ignored then.
fn linear_gradient_from(g: &serde_json::Value) -> crate::Result<Option<LinearGradient>> {
    let angle_deg = num_field(g, "angle", 180.0);
    let stops = gradient_stops_from(g)?;
    if stops.len() < 2 {
        return Ok(None);
    }
    Ok(Some(LinearGradient { angle_deg, stops }))
}

/// `{ cx, cy, rx, ry, stops: [...] }` in CSS px. A zero or negative radius is
/// degenerate and ignored (the converter skips such layers already).
fn radial_gradient_from(g: &serde_json::Value) -> crate::Result<Option<RadialGradient>> {
    let rx = num_field(g, "rx", 0.0);
    let ry = num_field(g, "ry", 0.0);
    let stops = gradient_stops_from(g)?;
    if stops.len() < 2 || !(rx > 0.0) || !(ry > 0.0) {
        return Ok(None);
    }
    Ok(Some(RadialGradient {
        center: (num_field(g, "cx", 0.0), num_field(g, "cy", 0.0)),
        radii: (rx, ry),
        stops,
    }))
}

/// `{ cx, cy, from: <deg>, stops: [...] }`; `from` is CSS degrees (0 = up,
/// clockwise). Fewer than two stops is ignored.
fn conic_gradient_from(g: &serde_json::Value) -> crate::Result<Option<ConicGradient>> {
    let from_deg = num_field(g, "from", 0.0);
    let stops = gradient_stops_from(g)?;
    if stops.len() < 2 {
        return Ok(None);
    }
    Ok(Some(ConicGradient {
        center: (num_field(g, "cx", 0.0), num_field(g, "cy", 0.0)),
        from_deg,
        stops,
    }))
}

/// `{ kind: "image", hash: "<sha1 hex>", width, height, mode }`.
fn image_layer_from(layer: &serde_json::Value) -> Option<ImageFill> {
    let hash = sha1_bytes(layer.get("hash").and_then(|h| h.as_str())?)?;
    let mode = layer.get("mode").and_then(|m| m.as_str()).unwrap_or("FILL");
    Some(ImageFill {
        hash,
        width: num_field(layer, "width", 0.0).max(0.0).round() as u32,
        height: num_field(layer, "height", 0.0).max(0.0).round() as u32,
        scale_mode: ImageScaleMode::from_name(mode),
    })
}

/// `shadows: [{ x, y, blur, spread, color: "#rrggbb[aa]", inset? }]`.
fn shadows_field(v: &serde_json::Value) -> crate::Result<Vec<Shadow>> {
    let Some(arr) = v.get("shadows").and_then(|s| s.as_array()) else {
        return Ok(Vec::new());
    };
    let mut out = Vec::new();
    for s in arr {
        let Some(color) = color_opt(s, "color")? else {
            continue;
        };
        out.push(Shadow {
            offset_x: num_field(s, "x", 0.0),
            offset_y: num_field(s, "y", 0.0),
            blur: num_field(s, "blur", 0.0).max(0.0),
            spread: num_field(s, "spread", 0.0),
            color,
            inset: s.get("inset").and_then(|b| b.as_bool()).unwrap_or(false),
        });
    }
    Ok(out)
}

fn color_field(v: &serde_json::Value) -> crate::Result<Option<Rgba>> {
    color_opt(v, "fill")
}

fn color_opt(v: &serde_json::Value, key: &str) -> crate::Result<Option<Rgba>> {
    match v.get(key).and_then(|f| f.as_str()) {
        Some(s) if !s.is_empty() => {
            let mut c = Rgba::hex(s)?;
            // Optional companion alpha (0..=1) from rgba() colours, which do
            // not fit in the hex string.
            if let Some(a) = v.get(&format!("{key}Opacity")).and_then(|a| a.as_f64()) {
                c.a *= (a as f32).clamp(0.0, 1.0);
            }
            Ok(Some(c))
        }
        _ => Ok(None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kiwi::Value;

    #[test]
    fn json_scene_with_gradient_and_shadow_builds() {
        let json = r##"{
          "name": "StyleTest",
          "elements": [
            { "frame": { "name": "Card", "width": 320, "height": 180, "x": 0, "y": 0,
                         "fill": "#ffffff", "radius": 12,
                         "shadows": [ { "x": 0, "y": 8, "blur": 24, "spread": -4, "color": "#0000001a" },
                                       { "x": 0, "y": 1, "blur": 2, "spread": 0, "color": "#0000000d", "inset": true } ],
                         "children": [
                           { "rect": { "name": "Banner", "width": 280, "height": 80, "x": 20, "y": 20,
                                       "fill": "#102030", "radius": 10,
                                       "gradient": { "angle": 135, "stops": [
                                         { "color": "#ff000080", "position": 0 },
                                         { "color": "#0000ff", "position": 1 } ] },
                                       "shadows": [ { "x": 0, "y": 2, "blur": 4, "spread": 0, "color": "#00000033" } ] } }
                         ] } }
          ]
        }"##;
        let html = build_from_json(json).expect("gradient + shadow scene must build");
        assert!(html.contains("<!--(figma)"), "clipboard payload missing");
    }

    #[test]
    fn json_scene_with_image_layer_embeds_bytes_in_blobs() {
        // 4 fake "image" bytes; the hash below is their key, not a real digest
        // (the engine trusts the hash the scene supplies and never re-hashes).
        let hash = "0123456789abcdef0123456789abcdef01234567";
        let b64 = crate::base64_encode(&[0x89u8, b'P', b'N', b'G']);
        let json = format!(
            r##"{{
          "name": "ImgTest",
          "images": {{ "{hash}": "{b64}" }},
          "elements": [
            {{ "frame": {{ "name": "Card", "width": 200, "height": 120, "fill": "#ffffff",
                         "layers": [ {{ "kind": "image", "hash": "{hash}", "width": 64, "height": 32, "mode": "FIT" }},
                           {{ "kind": "linear", "angle": 90, "stops": [
                              {{ "color": "#ff0000", "position": 0 }}, {{ "color": "#0000ff", "position": 1 }} ] }} ],
                         "children": [
                           {{ "rect": {{ "name": "Photo", "width": 80, "height": 60, "x": 10, "y": 10,
                                       "layers": [ {{ "kind": "image", "hash": "{hash}", "width": 64, "height": 32, "mode": "FILL" }} ] }} }}
                         ] }} }}
          ]
        }}"##
        );
        let html = build_from_json(&json).expect("image scene must build");
        let raw = crate::extract_from_cf_html(&html).expect("payload");
        let payload = crate::Payload::decode(&raw).expect("decode payload");
        let codec = crate::Codec::new(&payload.schema);
        let msg = codec
            .decode_by_name("Message", &payload.message_bytes().unwrap())
            .expect("decode message");
        let nodes = msg.array("nodeChanges").unwrap();
        let card = nodes
            .iter()
            .filter_map(|n| n.as_message())
            .find(|n| n.text("name") == Some("Card"))
            .unwrap();
        let fp = card.array("fillPaints").unwrap();
        assert_eq!(fp.len(), 3, "solid, gradient, image (CSS top layer last)");
        assert_eq!(fp[0].as_message().unwrap().get("type"), Some(&Value::Enum(0)));
        assert_eq!(fp[1].as_message().unwrap().get("type"), Some(&Value::Enum(1)));
        let image_paint = fp[2].as_message().unwrap();
        assert_eq!(image_paint.get("type"), Some(&Value::Enum(5)), "IMAGE paint");
        let img = image_paint.sub("image").unwrap();
        let blob = img.uint("dataBlob").unwrap() as usize;
        assert_eq!(img.text("name"), Some(hash));
        assert_eq!(image_paint.uint("originalImageWidth"), Some(64));
        assert_eq!(image_paint.uint("originalImageHeight"), Some(32));
        assert_eq!(image_paint.get("imageScaleMode"), Some(&Value::Enum(1)), "FIT");

        let blobs = msg.array("blobs").unwrap();
        assert_eq!(blobs.len(), 1);
        let bytes: Vec<u8> = blobs[blob]
            .as_message()
            .unwrap()
            .array("bytes")
            .unwrap()
            .iter()
            .map(|b| match b {
                Value::Byte(x) => *x,
                other => panic!("blob byte: {other:?}"),
            })
            .collect();
        assert_eq!(bytes, vec![0x89, b'P', b'N', b'G']);

        // The photo rect reuses the same blob (no duplicate blob).
        let photo = nodes
            .iter()
            .filter_map(|n| n.as_message())
            .find(|n| n.text("name") == Some("Photo"))
            .unwrap();
        let pfp = photo.array("fillPaints").unwrap();
        assert_eq!(pfp.len(), 1);
        let pp = pfp[0].as_message().unwrap();
        assert_eq!(pp.sub("image").unwrap().uint("dataBlob"), Some(blob as u32));
        assert_eq!(pp.get("imageScaleMode"), Some(&Value::Enum(2)), "FILL");
    }

    #[test]
    fn json_image_and_layers_with_bad_data_are_ignored_not_fatal() {
        let json = r##"{
          "images": { "not-a-hash": "AAAA", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa": "!!!not-base64!!!" },
          "elements": [
            { "rect": { "name": "R", "width": 50, "height": 50, "fill": "#ffffff",
                        "layers": [ { "kind": "image", "hash": "zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz" },
                                    { "kind": "unknown" },
                                    { "kind": "image", "hash": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "width": 10, "height": 10 } ] } }
          ]
        }"##;
        let html = build_from_json(json).expect("bad image entries must not fail the paste");
        assert!(html.contains("<!--(figma)"));
    }

    #[test]
    fn json_gradient_needs_two_stops_and_shadow_needs_color() {
        let json = r##"{
          "elements": [
            { "rect": { "name": "R", "width": 50, "height": 50,
                        "fill": "#ffffff",
                        "gradient": { "angle": 45, "stops": [ { "color": "#ff0000", "position": 0 } ] },
                        "shadows": [ { "x": 0, "y": 2, "blur": 4 } ] } }
          ]
        }"##;
        let html = build_from_json(json).expect("incomplete style fields are ignored, not fatal");
        assert!(html.contains("<!--(figma)"));
    }

    #[test]
    fn json_border_style_and_per_side_widths_reach_the_node() {
        let json = r##"{
          "elements": [
            { "frame": { "name": "F", "width": 200, "height": 100,
                         "stroke": "#112233", "strokeWidth": 5, "borderWidths": [1, 2, 3, 5], "borderStyle": "dotted",
                         "children": [] } },
            { "rect": { "name": "R", "width": 100, "height": 40,
                        "stroke": "#000000", "strokeWidth": 2, "borderStyle": "dashed" } },
            { "rect": { "name": "Z", "width": 100, "height": 40,
                        "stroke": "#000000", "strokeWidth": 0 } },
            { "rect": { "name": "S", "width": 100, "height": 40,
                        "stroke": "#000000", "strokeWidth": 2 } }
          ]
        }"##;
        let html = build_from_json(json).expect("border scene must build");
        let raw = crate::extract_from_cf_html(&html).expect("payload");
        let payload = crate::Payload::decode(&raw).expect("decode payload");
        let codec = crate::Codec::new(&payload.schema);
        let msg = codec
            .decode_by_name("Message", &payload.message_bytes().unwrap())
            .expect("decode message");
        let nodes = msg.array("nodeChanges").unwrap();
        let find = |name: &str| {
            nodes
                .iter()
                .filter_map(|n| n.as_message())
                .find(|n| n.text("name") == Some(name))
                .unwrap()
        };

        let f = find("F");
        assert_eq!(f.boolean("borderStrokeWeightsIndependent"), Some(true));
        assert_eq!(f.float("strokeWeight"), Some(5.0));
        assert_eq!(f.float("borderTopWeight"), Some(1.0));
        assert_eq!(f.float("borderRightWeight"), Some(2.0));
        assert_eq!(f.float("borderBottomWeight"), Some(3.0));
        assert_eq!(f.float("borderLeftWeight"), Some(5.0));
        assert_eq!(f.get("strokeCap"), Some(&Value::Enum(1)), "dotted -> round cap");
        let dash = f.array("dashPattern").unwrap();
        assert_eq!(dash.len(), 2);
        assert_eq!(dash[0].as_f32(), Some(0.01));
        assert_eq!(dash[1].as_f32(), Some(10.0));
        let stroke = f.array("strokePaints").unwrap()[0].as_message().unwrap();
        assert_eq!(stroke.get("type"), Some(&Value::Enum(0)));

        let r = find("R");
        assert!(r.get("borderStrokeWeightsIndependent").is_none(), "uniform stays uniform");
        assert_eq!(r.float("strokeWeight"), Some(2.0));
        let rdash = r.array("dashPattern").unwrap();
        assert_eq!(rdash[0].as_f32(), Some(6.0));
        assert_eq!(rdash[1].as_f32(), Some(4.0));

        let z = find("Z");
        assert!(z.array("strokePaints").unwrap().is_empty(), "zero-width border is dropped");
        assert!(z.get("dashPattern").is_none());

        let s = find("S");
        assert!(s.get("dashPattern").is_none(), "no borderStyle means solid");
        assert!(s.get("strokeCap").is_none());
    }

    #[test]
    fn json_radial_and_conic_layers_become_gradient_paints() {
        let json = r##"{
          "elements": [
            { "rect": { "name": "G", "width": 200, "height": 100, "fill": "#ffffff",
                        "layers": [
                          { "kind": "radial", "cx": 30, "cy": 20, "rx": 60, "ry": 25,
                            "stops": [ { "color": "#ff0000", "position": 0 }, { "color": "#0000ff", "position": 1 } ] },
                          { "kind": "conic", "cx": 100, "cy": 50, "from": 45,
                            "stops": [ { "color": "#00ff00", "position": 0 }, { "color": "#0000ff", "position": 0.5 },
                                       { "color": "#ff0000", "position": 1 } ] },
                          { "kind": "radial", "cx": 0, "cy": 0, "rx": 0, "ry": 10,
                            "stops": [ { "color": "#000000", "position": 0 }, { "color": "#ffffff", "position": 1 } ] },
                          { "kind": "conic", "cx": 0, "cy": 0, "from": 0,
                            "stops": [ { "color": "#000000", "position": 0 } ] },
                          { "kind": "radial", "cx": 0, "cy": 0, "stops": [
                              { "color": "#000000", "position": 0 }, { "color": "#ffffff", "position": 1 } ] }
                        ] } }
          ]
        }"##;
        let html = build_from_json(json).expect("radial + conic scene must build");
        let raw = crate::extract_from_cf_html(&html).expect("payload");
        let payload = crate::Payload::decode(&raw).expect("decode payload");
        let codec = crate::Codec::new(&payload.schema);
        let msg = codec
            .decode_by_name("Message", &payload.message_bytes().unwrap())
            .expect("decode message");
        let g = msg
            .array("nodeChanges")
            .unwrap()
            .iter()
            .filter_map(|n| n.as_message())
            .find(|n| n.text("name") == Some("G"))
            .unwrap();
        let fp = g.array("fillPaints").unwrap();
        // solid + conic + radial; zero-radius radial and one-stop conic are dropped.
        assert_eq!(fp.len(), 3, "solid, conic, radial expected");
        assert_eq!(fp[0].as_message().unwrap().get("type"), Some(&Value::Enum(0)));
        let conic = fp[1].as_message().unwrap();
        assert_eq!(conic.get("type"), Some(&Value::Enum(3)), "GRADIENT_ANGULAR");
        assert_eq!(conic.array("stops").unwrap().len(), 3);
        assert!(conic.get("transform").unwrap().as_message().is_some());
        assert!(conic.get("authoredStops").is_some());
        let radial = fp[2].as_message().unwrap();
        assert_eq!(radial.get("type"), Some(&Value::Enum(2)), "GRADIENT_RADIAL");
        let t = radial.sub("transform").unwrap();
        let want = crate::scene::css_radial_transform(200.0, 100.0, 30.0, 20.0, 60.0, 25.0);
        for (key, w) in ["m00", "m01", "m02", "m10", "m11", "m12"].iter().zip(want) {
            assert_eq!(t.float(key), Some(w).filter(|w: &f32| w.is_finite()));
        }
    }
}
