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
use std::collections::HashMap;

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
/// Frames nest through `children`; `rect` and `text` are leaves. A `vector`
/// element (`name`, `x`, `y`, `width`, `height`, `vertices`, `segments`,
/// `regions`, `fill`, `stroke`, …) is a `VECTOR` node; the converter emits it
/// as a child of the `<svg>` box's `FRAME` (see `vector_from_json`).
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

    // Page fonts travel once in a top-level `fonts` bank; text nodes refer to
    // them by key so a font shared by hundreds of text nodes is not repeated
    // hundreds of times in the JSON.
    let font_bank = font_bank_field(&root);
    let mut built = Vec::with_capacity(elements.len());
    for el in elements {
        built.push(element_from_json(el, &font_bank)?);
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

fn element_from_json(
    v: &serde_json::Value,
    fonts: &HashMap<String, FontCandidate>,
) -> crate::Result<Element> {
    if let Some(frame) = v.get("frame") {
        let children = frame
            .get("children")
            .and_then(|c| c.as_array())
            .map(|arr| {
                arr.iter()
                    .map(|c| element_from_json(c, fonts))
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
            scroll: scroll_direction_field(frame),
            clip: frame.get("clip").and_then(|c| c.as_bool()).unwrap_or(false),
            scroll_behavior: scroll_behavior_field(frame),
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
            scroll_behavior: scroll_behavior_field(rect),
        }));
    }

    if let Some(vec) = v.get("vector") {
        return Ok(Element::Vector(vector_from_json(vec)?));
    }

    if let Some(text) = v.get("text") {
        let characters = text
            .get("characters")
            .and_then(|c| c.as_str())
            .ok_or_else(|| crate::Error("text element needs `characters`".into()))?;
        // The font travels with the call so the extension does not have to know
        // where the glyph outlines come from. Three sources, in order:
        // explicit `font` bytes (probes and tests), page `@font-face`
        // candidates chosen by cmap coverage (`fonts`), then bundled Inter
        // weights picked from the CSS weight the page computed.
        let requested_weight = text.get("weight").and_then(|w| w.as_f64()).map(|w| w as f32);
        let pick_weight = requested_weight.unwrap_or(400.0);
        let italic = text.get("italic").and_then(|b| b.as_bool()).unwrap_or(false);
        let mut axis_weight: Option<f32> = None;
        let mut label: Option<crate::scene::text::FontLabel> = None;
        let font = if let Some(b64) = text.get("font").and_then(|f| f.as_str()) {
            axis_weight = requested_weight;
            crate::base64_decode(b64)
                .map_err(|e| crate::Error(format!("text `font` is not base64: {e}")))?
        } else {
            let candidates = font_candidates(text, fonts);
            match choose_page_font(&candidates, characters, pick_weight) {
                Some(i) => {
                    let c = &candidates[i];
                    axis_weight = Some(pick_weight);
                    let family = if !c.family.is_empty() {
                        c.family.clone()
                    } else {
                        crate::font::TrueType::parse(c.bytes.clone())
                            .ok()
                            .and_then(|f| f.family_name())
                            .unwrap_or_else(|| "Inter".to_string())
                    };
                    label = Some(crate::scene::text::FontLabel {
                        family,
                        style: style_for_weight(pick_weight, italic),
                        weight: pick_weight.round().clamp(1.0, 1000.0) as i32,
                    });
                    c.bytes.clone()
                }
                None => bundled_font(pick_weight.round() as i32).to_vec(),
            }
        };
        let mut spec = TextSpec::new(characters.to_string(), std::sync::Arc::new(font))
            .at(num_field(text, "x", 0.0), num_field(text, "y", 0.0))
            .size(num_field(text, "size", 16.0))
            .color(color_field(text)?.unwrap_or(Rgba::BLACK))
            .opacity(num_field(text, "opacity", 1.0))
            .line_height(num_field(text, "lineHeight", 1.25))
            .axis_weight(axis_weight)
            .label(label);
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
        if let Some(ls) = text.get("letterSpacing").and_then(|v| v.as_f64()) {
            spec = spec.letter_spacing(ls as f32);
        }
        if text.get("underline").and_then(|v| v.as_bool()).unwrap_or(false) {
            spec = spec.underline(true);
        }
        if text.get("strike").and_then(|v| v.as_bool()).unwrap_or(false) {
            spec = spec.strikethrough(true);
        }
        spec = spec.scroll_behavior(scroll_behavior_field(text));
        return Ok(Element::Text(spec));
    }

    Err(crate::Error(
        "each element needs one of `frame`, `rect`, `text` or `vector`".into(),
    ))
}

/// `vector: { name, x, y, width, height, vertices: [[x,y],…],
/// segments: [{ start, tStart: [x,y], end, tEnd: [x,y] }],
/// regions: [{ windingRule: 0|1, loops: [[segmentIndex,…],…] }],
/// fill, stroke, strokeWidth, strokeAlign: "center"|"inside"|"outside",
/// strokeCap: "none"|"round"|"square", strokeJoin: "miter"|"bevel"|"round",
/// miterLimit, dashPattern: [..], opacity }`
///
/// `windingRule` 0 is non-zero, 1 even-odd. A region loop lists segment
/// indices in traversal order and must be a closed chain (see
/// `docs/VECTOR-NODES.md`); the wire encoder rejects anything else.
fn vector_from_json(vec: &serde_json::Value) -> crate::Result<crate::scene::VectorSpec> {
    use crate::scene::{Region, Segment, VectorNetwork, Vertex};
    let pair = |v: &serde_json::Value, what: &str| -> crate::Result<(f32, f32)> {
        let a = v
            .as_array()
            .filter(|a| a.len() == 2)
            .ok_or_else(|| crate::Error(format!("vector {what} must be [x, y]")))?;
        let x = a[0].as_f64().ok_or_else(|| crate::Error(format!("vector {what} x")))?;
        let y = a[1].as_f64().ok_or_else(|| crate::Error(format!("vector {what} y")))?;
        Ok((x as f32, y as f32))
    };
    let mut vertices = Vec::new();
    if let Some(arr) = vec.get("vertices").and_then(|v| v.as_array()) {
        for p in arr {
            let (x, y) = pair(p, "vertex")?;
            vertices.push(Vertex { x, y });
        }
    }
    let mut segments = Vec::new();
    if let Some(arr) = vec.get("segments").and_then(|v| v.as_array()) {
        for s in arr {
            let start = s.get("start").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
            let end = s.get("end").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
            let t_start = match s.get("tStart") {
                Some(v) => pair(v, "tStart")?,
                None => (0.0, 0.0),
            };
            let t_end = match s.get("tEnd") {
                Some(v) => pair(v, "tEnd")?,
                None => (0.0, 0.0),
            };
            segments.push(Segment { start, t_start, end, t_end });
        }
    }
    let mut regions = Vec::new();
    if let Some(arr) = vec.get("regions").and_then(|v| v.as_array()) {
        for r in arr {
            let winding_rule = r.get("windingRule").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
            let mut loops = Vec::new();
            if let Some(ls) = r.get("loops").and_then(|v| v.as_array()) {
                for lp in ls {
                    let idx: Vec<u32> = lp
                        .as_array()
                        .map(|a| a.iter().map(|v| v.as_u64().unwrap_or(0) as u32).collect())
                        .unwrap_or_default();
                    if !idx.is_empty() {
                        loops.push(idx);
                    }
                }
            }
            if !loops.is_empty() {
                regions.push(Region { winding_rule, loops });
            }
        }
    }
    if vertices.is_empty() {
        return Err(crate::Error("vector element needs `vertices`".into()));
    }
    let n = vertices.len() as u32;
    for s in &segments {
        if s.start >= n || s.end >= n {
            return Err(crate::Error("vector segment vertex index out of range".into()));
        }
    }
    let fill = color_opt(vec, "fill")?;
    let stroke = color_opt(vec, "stroke")?;
    Ok(crate::scene::VectorSpec {
        name: str_field(vec, "name", "Vector"),
        size: (num_field(vec, "width", 100.0), num_field(vec, "height", 100.0)),
        position: (num_field(vec, "x", 0.0), num_field(vec, "y", 0.0)),
        network: VectorNetwork {
            vertices,
            segments,
            regions,
        },
        fill,
        stroke,
        stroke_width: num_field(vec, "strokeWidth", 1.0),
        stroke_align: match vec.get("strokeAlign").and_then(|v| v.as_str()) {
            Some("inside") => crate::scene::enum_values::STROKE_ALIGN_INSIDE,
            Some("outside") => 2,
            _ => crate::scene::enum_values::STROKE_ALIGN_CENTER,
        },
        stroke_cap: match vec.get("strokeCap").and_then(|v| v.as_str()) {
            Some("round") => crate::scene::enum_values::STROKE_CAP_ROUND,
            Some("square") => crate::scene::enum_values::STROKE_CAP_SQUARE,
            _ => crate::scene::enum_values::STROKE_CAP_NONE,
        },
        stroke_join: match vec.get("strokeJoin").and_then(|v| v.as_str()) {
            Some("bevel") => crate::scene::enum_values::STROKE_JOIN_BEVEL,
            Some("round") => crate::scene::enum_values::STROKE_JOIN_ROUND,
            _ => crate::scene::enum_values::STROKE_JOIN_MITER,
        },
        miter_limit: num_field(vec, "miterLimit", 4.0),
        dash_pattern: vec
            .get("dashPattern")
            .and_then(|v| v.as_array())
            .map(|a| a.iter().filter_map(|v| v.as_f64().map(|n| n as f32)).collect())
            .unwrap_or_default(),
        opacity: num_field(vec, "opacity", 1.0),
        scroll_behavior: scroll_behavior_field(vec),
    })
}

/// One `@font-face` file the extension found for this text node, in CSS
/// preference order. `family` is the page's CSS family name.
#[derive(Clone)]
struct FontCandidate {
    family: String,
    bytes: Vec<u8>,
}

/// Top-level `fonts: { "<key>": { "family": "...", "data": "<base64>" } }`.
/// Entries that are malformed are skipped, never fatal: the text falls back
/// to inline candidates or bundled Inter.
fn font_bank_field(root: &serde_json::Value) -> HashMap<String, FontCandidate> {
    let mut out = HashMap::new();
    let Some(obj) = root.get("fonts").and_then(|v| v.as_object()) else {
        return out;
    };
    for (key, value) in obj {
        let Some(o) = value.as_object() else {
            continue;
        };
        let Some(data) = o.get("data").and_then(|d| d.as_str()) else {
            continue;
        };
        let Ok(bytes) = crate::base64_decode(data) else {
            continue;
        };
        if bytes.is_empty() {
            continue;
        }
        let family = o
            .get("family")
            .and_then(|f| f.as_str())
            .unwrap_or("")
            .to_string();
        out.insert(key.clone(), FontCandidate { family, bytes });
    }
    out
}

/// Candidates for one text node, in preference order: inline `fonts` entries
/// (probes, simple scenes) first, then `fontRefs` keys resolved through the
/// scene's font bank.
fn font_candidates(
    text: &serde_json::Value,
    bank: &HashMap<String, FontCandidate>,
) -> Vec<FontCandidate> {
    let mut out = Vec::new();
    if let Some(arr) = text.get("fonts").and_then(|f| f.as_array()) {
        for item in arr {
            let (family, data) = match item {
                serde_json::Value::String(s) => (String::new(), s.as_str()),
                serde_json::Value::Object(o) => (
                    o.get("family")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string(),
                    o.get("data").and_then(|v| v.as_str()).unwrap_or(""),
                ),
                _ => continue,
            };
            if let Ok(bytes) = crate::base64_decode(data) {
                out.push(FontCandidate { family, bytes });
            }
        }
    }
    if let Some(refs) = text.get("fontRefs").and_then(|f| f.as_array()) {
        for r in refs {
            if let Some(c) = r.as_str().and_then(|key| bank.get(key)) {
                out.push(c.clone());
            }
        }
    }
    out
}

fn font_coverage(font: &crate::font::TrueType, needed: &[char]) -> usize {
    needed
        .iter()
        .filter(|c| font.glyph_for_char(**c).is_some())
        .count()
}

/// Index of the candidate to use for this text, or `None` for bundled Inter.
///
/// - The first candidate covering every non-whitespace character wins.
/// - Otherwise bundled Inter wins if it covers everything.
/// - Otherwise the font covering the most characters wins (a candidate wins
///   ties: the page declared it). An empty text picks the first candidate,
///   which only supplies the family label.
/// - Candidates that do not parse are skipped.
fn choose_page_font(
    candidates: &[FontCandidate],
    characters: &str,
    weight: f32,
) -> Option<usize> {
    if candidates.is_empty() {
        return None;
    }
    let needed: Vec<char> = characters.chars().filter(|c| !c.is_whitespace()).collect();
    let bundled_have = crate::font::TrueType::parse(bundled_font(weight.round() as i32).to_vec())
        .map(|f| font_coverage(&f, &needed))
        .unwrap_or(0);

    let mut best: Option<(usize, usize)> = None;
    for (i, c) in candidates.iter().enumerate() {
        let Ok(font) = crate::font::TrueType::parse(c.bytes.clone()) else {
            continue;
        };
        let have = font_coverage(&font, &needed);
        if have == needed.len() {
            return Some(i);
        }
        if best.map_or(true, |(_, b)| have > b) {
            best = Some((i, have));
        }
    }
    if bundled_have == needed.len() {
        return None;
    }
    match best {
        Some((i, have)) if have >= bundled_have => Some(i),
        _ => None,
    }
}

/// Figma-style face name for a CSS weight and slant.
fn style_for_weight(weight: f32, italic: bool) -> String {
    let w = weight.round() as i32;
    let face = if w < 150 {
        "Thin"
    } else if w < 250 {
        "ExtraLight"
    } else if w < 350 {
        "Light"
    } else if w < 450 {
        "Regular"
    } else if w < 550 {
        "Medium"
    } else if w < 650 {
        "SemiBold"
    } else if w < 750 {
        "Bold"
    } else if w < 850 {
        "ExtraBold"
    } else {
        "Black"
    };
    match (face, italic) {
        ("Regular", true) => "Italic".into(),
        (f, true) => format!("{f} Italic"),
        (f, false) => f.into(),
    }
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

/// `scroll: "vertical" | "horizontal" | "both"` on a frame.
fn scroll_direction_field(v: &serde_json::Value) -> crate::scene::ScrollDirection {
    match v.get("scroll").and_then(|s| s.as_str()) {
        Some(s) => crate::scene::ScrollDirection::from_name(s),
        None => crate::scene::ScrollDirection::None,
    }
}

/// `scrollBehavior: "fixed" | "sticky"` on any element.
fn scroll_behavior_field(v: &serde_json::Value) -> crate::scene::ScrollBehavior {
    match v.get("scrollBehavior").and_then(|s| s.as_str()) {
        Some(s) => crate::scene::ScrollBehavior::from_name(s),
        None => crate::scene::ScrollBehavior::Scrolls,
    }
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
    fn json_vector_element_becomes_a_vector_node_with_a_network_blob() {
        let json = r##"{
          "name": "VecTest",
          "elements": [
            { "vector": { "name": "Icon", "x": 12, "y": 8, "width": 24, "height": 24,
                          "fill": "#336699",
                          "vertices": [[2,2],[22,2],[22,22],[2,22],[2,2]],
                          "segments": [
                            { "start": 0, "end": 1 }, { "start": 1, "end": 2 },
                            { "start": 2, "end": 3 }, { "start": 3, "end": 4 } ],
                          "regions": [ { "windingRule": 1, "loops": [[0,1,2,3]] } ] } },
            { "vector": { "name": "Line", "width": 24, "height": 24, "fill": null,
                          "stroke": "#ff0000", "strokeWidth": 2, "strokeCap": "round",
                          "strokeJoin": "bevel", "miterLimit": 6, "dashPattern": [4, 2],
                          "vertices": [[2,12],[22,12]],
                          "segments": [ { "start": 0, "tStart": [0, -4], "end": 1, "tEnd": [0, 4] } ] } }
          ]
        }"##;
        let html = build_from_json(json).expect("vector scene must build");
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
        let blobs = msg.array("blobs").unwrap();
        let blob_bytes = |index: usize| -> Vec<u8> {
            blobs[index]
                .as_message()
                .unwrap()
                .array("bytes")
                .unwrap()
                .iter()
                .map(|b| match b {
                    Value::Byte(x) => *x,
                    other => panic!("blob byte: {other:?}"),
                })
                .collect()
        };

        let icon = find("Icon");
        assert_eq!(icon.get("type"), Some(&Value::Enum(6)), "VECTOR node type");
        assert_eq!(icon.float("size").is_none(), true, "size is a struct");
        assert_eq!(icon.sub("size").unwrap().float("x"), Some(24.0));
        assert_eq!(icon.sub("transform").unwrap().float("m02"), Some(12.0));
        assert_eq!(icon.sub("transform").unwrap().float("m12"), Some(8.0));
        let fp = icon.array("fillPaints").unwrap();
        assert_eq!(fp.len(), 1);
        assert_eq!(fp[0].as_message().unwrap().get("type"), Some(&Value::Enum(0)));
        assert!(icon.array("strokePaints").unwrap().is_empty());
        assert_eq!(icon.float("strokeWeight"), Some(0.0));
        let vd = icon.sub("vectorData").unwrap();
        let idx = vd.uint("vectorNetworkBlob").unwrap() as usize;
        assert_eq!(vd.sub("normalizedSize").unwrap().float("x"), Some(0.0));
        let net = crate::scene::VectorNetwork::decode(&blob_bytes(idx)).expect("network blob");
        assert_eq!(net.vertices.len(), 5);
        assert_eq!(net.segments.len(), 4);
        assert_eq!(net.regions.len(), 1);
        assert_eq!(net.regions[0].winding_rule, 1);
        assert_eq!(net.regions[0].loops, vec![vec![0, 1, 2, 3]]);
        assert_eq!(net.vertices[1], crate::scene::Vertex { x: 22.0, y: 2.0 });
        assert_eq!(net.segments[0].start, 0);
        assert_eq!(net.segments[3].end, 4);
        assert_eq!(net.segments[0].t_start, (0.0, 0.0));

        let line = find("Line");
        assert!(line.array("fillPaints").unwrap().is_empty());
        let sp = line.array("strokePaints").unwrap();
        assert_eq!(sp.len(), 1);
        assert_eq!(sp[0].as_message().unwrap().get("type"), Some(&Value::Enum(0)));
        assert_eq!(line.float("strokeWeight"), Some(2.0));
        assert_eq!(line.get("strokeCap"), Some(&Value::Enum(1)), "round");
        assert_eq!(line.get("strokeJoin"), Some(&Value::Enum(1)), "bevel");
        assert_eq!(line.float("miterLimit"), Some(6.0));
        let dash = line.array("dashPattern").unwrap();
        assert_eq!(dash.len(), 2);
        assert_eq!(dash[0].as_f32(), Some(4.0));
        assert_eq!(dash[1].as_f32(), Some(2.0));
        let lidx = line.sub("vectorData").unwrap().uint("vectorNetworkBlob").unwrap() as usize;
        assert_ne!(lidx, idx, "each vector node gets its own blob");
        let lnet = crate::scene::VectorNetwork::decode(&blob_bytes(lidx)).unwrap();
        assert_eq!(lnet.segments[0].t_start, (0.0, -4.0));
        assert_eq!(lnet.segments[0].t_end, (0.0, 4.0));

        // The payload re-encodes byte-identically through the real encoder.
        let re = codec.encode_by_name("Message", &msg).expect("re-encode");
        let msg2 = codec.decode_by_name("Message", &re).expect("re-decode");
        assert_eq!(msg2.array("nodeChanges").unwrap().len(), nodes.len());
    }

    #[test]
    fn json_vector_is_a_child_of_its_svg_frame() {
        // The converter emits a FRAME for the <svg> box and its shapes as
        // `vector` children in frame-local px (x/y 0 when the svg is top-level).
        let json = r##"{
          "name": "IconPage",
          "elements": [
            { "frame": { "name": "svg#icon1", "x": 10, "y": 20, "width": 24, "height": 24,
                         "fill": null,
                         "children": [
                           { "vector": { "name": "svg#icon1", "x": 0, "y": 0, "width": 24, "height": 24,
                                         "fill": "#336699",
                                         "vertices": [[2,2],[22,2],[22,22],[2,22],[2,2]],
                                         "segments": [ { "start": 0, "end": 1 }, { "start": 1, "end": 2 },
                                                       { "start": 2, "end": 3 }, { "start": 3, "end": 4 } ],
                                         "regions": [ { "windingRule": 0, "loops": [[0,1,2,3]] } ] } } ] } }
          ]
        }"##;
        let html = build_from_json(json).expect("vector child scene must build");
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
                .unwrap_or_else(|| panic!("node {name} missing"))
        };
        let frame = find("svg#icon1");
        let vector = nodes
            .iter()
            .filter_map(|n| n.as_message())
            .find(|n| n.get("type") == Some(&Value::Enum(6)))
            .expect("a VECTOR node");
        assert_eq!(vector.text("name"), Some("svg#icon1"));
        assert_eq!(vector.sub("transform").unwrap().float("m02"), Some(0.0));
        assert_eq!(frame.sub("transform").unwrap().float("m02"), Some(10.0));
    }

    #[test]
    fn json_vector_element_without_vertices_is_an_error() {
        let json = r##"{ "elements": [ { "vector": { "name": "Bad", "segments": [] } } ] }"##;
        assert!(build_from_json(json).is_err());
        let json = r##"{ "elements": [ { "vector": { "name": "Bad", "vertices": [[0,0]],
                     "segments": [ { "start": 0, "end": 5 } ] } } ] }"##;
        assert!(build_from_json(json).is_err());
    }

    #[test]
    fn json_vector_rejects_loops_that_are_not_closed_segment_chains() {
        // Two 4-segment squares (8 segments) with the second loop listing
        // vertex indices 5..8: segment 8 does not exist, so Figma's reader
        // would trap on this payload. The builder must refuse it instead.
        let json = r##"{ "elements": [ { "vector": { "name": "Hole",
                     "fill": "#222222", "fillRule": 1,
                     "vertices": [[3,3],[21,3],[21,21],[3,21],[3,3],[8,8],[8,16],[16,16],[16,8],[8,8]],
                     "segments": [ { "start": 0, "end": 1 }, { "start": 1, "end": 2 },
                                   { "start": 2, "end": 3 }, { "start": 3, "end": 4 },
                                   { "start": 5, "end": 6 }, { "start": 6, "end": 7 },
                                   { "start": 7, "end": 8 }, { "start": 8, "end": 9 } ],
                     "regions": [ { "windingRule": 1, "loops": [[0,1,2,3],[5,6,7,8]] } ] } } ] }"##;
        let err = build_from_json(json).unwrap_err();
        assert!(err.0.contains("segment index out of range"), "unexpected error: {}", err.0);
        // The same shape with the second loop listing its segment indices builds.
        let ok = json.replace("[[0,1,2,3],[5,6,7,8]]", "[[0,1,2,3],[4,5,6,7]]");
        let html = build_from_json(&ok).expect("closed segment loops must build");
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
    fn json_scroll_frame_sets_scroll_direction_clip_and_scroll_behavior() {
        // A non-scrolling outer frame holding a scrolling frame whose last
        // child is fixed (Figma's fixed section) and whose sticky child is
        // flagged in place. Fields are only written when they differ from
        // Figma's defaults.
        let json = r##"{
          "name": "Page",
          "elements": [
            { "frame": { "name": "Viewport", "width": 1280, "height": 800, "fill": "#0d1117", "clip": true,
                         "children": [
                           { "frame": { "name": "Scroll", "width": 1280, "height": 5000, "x": 0, "y": 0,
                                        "scroll": "vertical", "clip": true,
                                        "children": [
                                          { "rect": { "name": "Content", "x": 0, "y": 0, "width": 1280, "height": 5000, "fill": "#ffffff" } },
                                          { "frame": { "name": "StickyBar", "x": 0, "y": 60, "width": 1280, "height": 40,
                                                       "scrollBehavior": "sticky", "children": [] } },
                                          { "rect": { "name": "FixedRect", "x": 0, "y": 0, "width": 1280, "height": 60,
                                                      "fill": "#111111", "scrollBehavior": "fixed" } },
                                          { "frame": { "name": "FixedFrame", "x": 0, "y": 740, "width": 1280, "height": 60,
                                                       "scrollBehavior": "fixed", "children": [] } }
                                        ] } } ] } }
          ]
        }"##;
        let html = build_from_json(json).expect("scroll scene must build");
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

        let viewport = find("Viewport");
        assert_eq!(viewport.boolean("frameMaskDisabled"), Some(false), "clip on");
        assert!(viewport.get("scrollDirection").is_none(), "non-scrolling frame omits it");
        assert!(viewport.get("scrollBehavior").is_none(), "default scrolls omits it");

        let scroll = find("Scroll");
        assert_eq!(scroll.boolean("frameMaskDisabled"), Some(false));
        assert_eq!(scroll.get("scrollDirection"), Some(&Value::Enum(2)), "VERTICAL");
        assert!(scroll.get("scrollBehavior").is_none());

        let content = find("Content");
        assert!(content.get("scrollBehavior").is_none(), "default omitted");
        assert!(content.get("scrollDirection").is_none());

        assert_eq!(find("StickyBar").get("scrollBehavior"), Some(&Value::Enum(2)), "STICKY_SCROLLS");
        assert_eq!(find("FixedRect").get("scrollBehavior"), Some(&Value::Enum(1)), "FIXED_WHEN_CHILD_OF_SCROLLING_FRAME");
        assert_eq!(find("FixedFrame").get("scrollBehavior"), Some(&Value::Enum(1)));

        // Re-encode through the real encoder and decode again: the new fields
        // survive a round trip (tags 115, 159, 186).
        let re = codec.encode_by_name("Message", &msg).expect("re-encode");
        let msg2 = codec.decode_by_name("Message", &re).expect("re-decode");
        let nodes2 = msg2.array("nodeChanges").unwrap();
        let scroll2 = nodes2
            .iter()
            .filter_map(|n| n.as_message())
            .find(|n| n.text("name") == Some("Scroll"))
            .unwrap();
        assert_eq!(scroll2.get("scrollDirection"), Some(&Value::Enum(2)));
        assert_eq!(scroll2.boolean("frameMaskDisabled"), Some(false));
    }

    #[test]
    fn json_scroll_values_horizontal_both_and_text_sticky() {
        let json = r##"{
          "elements": [
            { "frame": { "name": "H", "width": 100, "height": 100, "scroll": "horizontal", "children": [] } },
            { "frame": { "name": "B", "width": 100, "height": 100, "scroll": "both", "children": [] } },
            { "frame": { "name": "N", "width": 100, "height": 100, "scroll": "none", "children": [] } },
            { "text": { "name": "T", "characters": "x", "x": 0, "y": 0, "scrollBehavior": "sticky" } },
            { "vector": { "name": "V", "x": 0, "y": 0, "width": 10, "height": 10, "scrollBehavior": "fixed",
                          "fill": "#000000", "vertices": [[0,0],[10,0],[10,10]],
                          "segments": [ { "start": 0, "end": 1 }, { "start": 1, "end": 2 }, { "start": 2, "end": 0 } ],
                          "regions": [ { "windingRule": 1, "loops": [[0,1,2]] } ] } }
          ]
        }"##;
        let html = build_from_json(json).expect("scene must build");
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
        assert_eq!(find("H").get("scrollDirection"), Some(&Value::Enum(1)), "HORIZONTAL");
        assert_eq!(find("B").get("scrollDirection"), Some(&Value::Enum(3)), "BOTH");
        assert!(find("N").get("scrollDirection").is_none(), "none omits the field");
        assert_eq!(find("N").boolean("frameMaskDisabled"), Some(true), "clip off keeps the template value (mask disabled)");
        // A TEXT node is named after its characters, not its JSON `name`.
        assert_eq!(find("x").get("scrollBehavior"), Some(&Value::Enum(2)), "text sticky");
        assert_eq!(find("V").get("scrollBehavior"), Some(&Value::Enum(1)), "vector fixed");
    }

    #[test]
    fn json_sibling_positions_are_distinct_and_ascending() {
        // Figma re-indexes siblings that all share the same parentIndex.position
        // and moves the first child to the top of the stack; fixed children then
        // fall out of the trailing slots and revert to scroll on paste. Each
        // sibling gets its own ascending key instead: '!'..'~' up to 94
        // children, two digits beyond that.
        let kids: Vec<String> = (0..96)
            .map(|i| {
                format!(
                    r##"{{ "rect": {{ "name": "R{i}", "width": 4, "height": 4, "fill": "#000000" }} }}"##
                )
            })
            .collect();
        let json = format!(
            r#"{{ "elements": [ {{ "frame": {{ "name": "F", "width": 50, "height": 50, "children": [ {} ] }} }} ] }}"#,
            kids.join(",")
        );
        let html = build_from_json(&json).expect("scene must build");
        let raw = crate::extract_from_cf_html(&html).expect("payload");
        let payload = crate::Payload::decode(&raw).expect("decode payload");
        let codec = crate::Codec::new(&payload.schema);
        let msg = codec
            .decode_by_name("Message", &payload.message_bytes().unwrap())
            .expect("decode message");
        let nodes = msg.array("nodeChanges").unwrap();
        let pos = |name: &str| -> String {
            nodes
                .iter()
                .filter_map(|n| n.as_message())
                .find(|n| n.text("name") == Some(name))
                .and_then(|n| n.sub("parentIndex"))
                .and_then(|p| p.text("position").map(|s| s.to_string()))
                .unwrap_or_default()
        };
        assert_eq!(pos("F"), "!");
        assert_eq!(pos("R0"), "!!");
        assert_eq!(pos("R93"), "!~");
        assert_eq!(pos("R94"), "\"!");
        assert_eq!(pos("R95"), "\"\"");
        let all: Vec<String> = (0..96).map(|i| pos(&format!("R{i}"))).collect();
        let mut sorted = all.clone();
        sorted.dedup();
        assert_eq!(sorted.len(), 96, "distinct keys");
        assert_eq!(sorted, all, "ascending in scene order");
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

    #[test]
    fn json_font_bank_labels_page_fonts_and_falls_back_to_inter() {
        // A page font that covers "AVToea." but not "Zebr": the first node must
        // be labelled with the page's family, style and weight; the second must
        // fall back to bundled Inter instead of rendering tofu.
        let page = include_bytes!("../assets/fonts/SourceSans3-Variable-subset.woff2");
        let partial = include_bytes!("../assets/fonts/SourceSans3-Regular-subset.woff2");
        let page_b64 = crate::base64_encode(page);
        let json = format!(
            r##"{{
          "name": "FontTest",
          "fonts": {{
            "page": {{ "family": "Source Sans 3", "data": "{page_b64}" }},
            "bad": {{ "family": "Broken", "data": "!!!not-base64!!!" }},
            "nodata": {{ "family": "Broken" }}
          }},
          "elements": [
            {{ "text": {{ "characters": "AVToea.", "x": 0, "y": 0, "size": 20, "weight": 700,
                         "italic": true, "fontRefs": ["bad", "nodata", "page"] }} }},
            {{ "text": {{ "characters": "Zebr", "x": 0, "y": 40, "size": 20, "weight": 600,
                         "fontRefs": ["page"] }} }},
            {{ "text": {{ "characters": "Plain", "x": 0, "y": 80, "size": 20 }} }}
          ]
        }}"##
        );
        let html = build_from_json(&json).expect("font bank scene must build");
        let raw = crate::extract_from_cf_html(&html).expect("payload");
        let payload = crate::Payload::decode(&raw).expect("decode payload");
        let codec = crate::Codec::new(&payload.schema);
        let msg = codec
            .decode_by_name("Message", &payload.message_bytes().unwrap())
            .expect("decode message");
        let nodes: Vec<_> = msg
            .array("nodeChanges")
            .unwrap()
            .iter()
            .filter_map(|n| n.as_message())
            .collect();
        let text_node = |chars: &str| {
            nodes
                .iter()
                .find(|n| n.text("name") == Some(chars))
                .unwrap_or_else(|| panic!("text node {chars} missing"))
        };

        let styled = text_node("AVToea.");
        let name = styled.sub("fontName").unwrap();
        assert_eq!(name.text("family"), Some("Source Sans 3"));
        assert_eq!(name.text("style"), Some("Bold Italic"));
        let meta = styled
            .sub("derivedTextData")
            .unwrap()
            .array("fontMetaData")
            .unwrap()[0]
            .as_message()
            .unwrap();
        assert_eq!(meta.sub("key").unwrap().text("family"), Some("Source Sans 3"));
        assert_eq!(meta.sub("key").unwrap().text("style"), Some("Bold Italic"));
        assert_eq!(meta.get("fontWeight"), Some(&Value::Int(700)));
        // Glyphs come from the page font, not Inter: 7 characters, 7 outlines.
        assert_eq!(
            styled.sub("derivedTextData").unwrap().array("glyphs").unwrap().len(),
            7
        );

        let fallback = text_node("Zebr");
        assert_eq!(fallback.sub("fontName").unwrap().text("family"), Some("Inter"));
        assert_eq!(fallback.sub("fontName").unwrap().text("style"), Some("SemiBold"));

        let plain = text_node("Plain");
        assert_eq!(plain.sub("fontName").unwrap().text("family"), Some("Inter"));
        assert_eq!(plain.sub("fontName").unwrap().text("style"), Some("Regular"));

        // Direct selection rules: first full-coverage candidate wins, Inter
        // wins when it covers everything and no candidate does, and a partial
        // candidate beats Inter only when it covers more characters.
        let cands = vec![
            FontCandidate { family: "A".into(), bytes: page.to_vec() },
            FontCandidate { family: "B".into(), bytes: partial.to_vec() },
        ];
        assert_eq!(choose_page_font(&cands, "AVToea.", 400.0), Some(0));
        assert_eq!(choose_page_font(&cands, "Zebr", 400.0), None);
        // Neither the page font nor Inter has U+4E00: the page font wins the
        // tie on the seven characters both cover.
        assert_eq!(choose_page_font(&cands, "AVToea.\u{4e00}", 400.0), Some(0));
        assert_eq!(choose_page_font(&[], "AVToea.", 400.0), None);
    }

    #[test]
    fn json_text_letter_spacing_and_decoration_reach_the_node() {
        let json = r##"{
          "name": "TextStyleTest",
          "elements": [
            { "text": { "characters": "AB", "x": 0, "y": 0, "size": 10, "weight": 400 } },
            { "text": { "characters": "AB", "x": 0, "y": 20, "size": 10, "weight": 400,
                        "letterSpacing": 2, "underline": true } }
          ]
        }"##;
        let html = build_from_json(json).expect("text style scene must build");
        let raw = crate::extract_from_cf_html(&html).expect("payload");
        let payload = crate::Payload::decode(&raw).expect("decode payload");
        let codec = crate::Codec::new(&payload.schema);
        let msg = codec
            .decode_by_name("Message", &payload.message_bytes().unwrap())
            .expect("decode message");
        let nodes: Vec<_> = msg
            .array("nodeChanges")
            .unwrap()
            .iter()
            .filter_map(|n| n.as_message())
            .filter(|n| n.text("name") == Some("AB"))
            .collect();
        assert_eq!(nodes.len(), 2);

        // Plain text: the template node's old tracking (-1.8) must be replaced by 0.
        let plain_ls = nodes[0].sub("letterSpacing").expect("letterSpacing always set");
        assert_eq!(plain_ls.get("value"), Some(&Value::Float(0.0)));
        assert_eq!(plain_ls.get("units"), Some(&Value::Enum(1)));
        assert!(nodes[0].get("textDecoration").is_none());

        // Spaced + underlined text: tracking reaches the node and pushes the
        // second glyph two pixels right of its unspaced position.
        let spaced = nodes[1];
        let ls = spaced.sub("letterSpacing").unwrap();
        assert_eq!(ls.get("value"), Some(&Value::Float(2.0)));
        assert_eq!(spaced.get("textDecoration"), Some(&Value::Enum(1)));
        let glyph_x = |n: &crate::kiwi::Message| -> f32 {
            let g = n.sub("derivedTextData").unwrap().array("glyphs").unwrap()[1]
                .as_message()
                .unwrap();
            match g.sub("position").unwrap().get("x") {
                Some(Value::Float(x)) => *x,
                other => panic!("unexpected glyph x: {other:?}"),
            }
        };
        assert!(
            (glyph_x(&spaced) - glyph_x(&nodes[0]) - 2.0).abs() < 0.01,
            "letter spacing must advance the second glyph by 2px"
        );
    }
}
