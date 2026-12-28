// Exercise the exact wasm entry point natively, where a panic prints a real
// message and location instead of a wasm `unreachable`.

#![cfg(feature = "wasm")]

fn build(json: &str) -> (u8, String) {
    let input = json.as_bytes();
    let out = unsafe { codeframe_core::wasm::cf_build_paste(input.as_ptr(), input.len()) };
    assert!(!out.is_null(), "null result");
    let len = unsafe { codeframe_core::wasm::cf_result_len(out) };
    let status = unsafe { *out.add(4) };
    let data = unsafe { std::slice::from_raw_parts(out.add(5), len) };
    let text = String::from_utf8_lossy(data).to_string();
    unsafe { codeframe_core::wasm::cf_free(out, 5 + len) };
    (status, text)
}

/// Scene JSON with `children` spliced in. Colours are built separately so a
/// `#` never appears inside a raw string.
fn scene_with(children: &str) -> String {
    let white = concat!("#", "ffffff");
    let frame = format!(
        r#"{{"name":"A","width":50,"height":50,"x":0,"y":0,"fill":"{white}","children":[{children}]}}"#
    );
    format!(r#"{{"name":"A","elements":[{{"frame":{frame}}}]}}"#)
}

fn text_child() -> String {
    let black = concat!("#", "000000");
    format!(
        r#"{{"text":{{"characters":"Hi","x":0,"y":0,"size":16,"fill":"{black}"}}}}"#
    )
}

#[test]
fn frame_without_children() {
    let (status, text) = build(&scene_with(""));
    assert_eq!(status, 0, "build failed: {text}");
    assert!(text.contains("<!--(figma)"));
}

#[test]
fn frame_with_one_rect() {
    let (status, text) = build(&scene_with(
        r#"{"rect":{"name":"R","width":10,"height":10,"x":0,"y":0}}"#,
    ));
    assert_eq!(status, 0, "build failed: {text}");
    assert!(text.contains("<!--(figma)"));
}

#[test]
fn frame_with_two_rects() {
    let (status, text) = build(&scene_with(
        r#"{"rect":{"name":"R1","width":10,"height":10,"x":0,"y":0}},{"rect":{"name":"R2","width":10,"height":10,"x":0,"y":10}}"#,
    ));
    assert_eq!(status, 0, "build failed: {text}");
    assert!(text.contains("<!--(figma)"));
}

#[test]
fn frame_with_one_text() {
    let (status, text) = build(&scene_with(&text_child()));
    assert_eq!(status, 0, "build failed: {text}");
    assert!(text.contains("<!--(figma)"));
}

#[test]
fn rounded_frame_with_bold_text() {
    // A badge: rounded frame that owns its label. The label has no font bytes,
    // only a CSS weight, so this also covers bundled weight selection.
    let white = concat!("#", "ffffff");
    let black = concat!("#", "000000");
    let json = format!(
        r#"{{"name":"Card","elements":[{{"frame":{{"name":"span.badge","width":85,"height":36,"x":0,"y":0,"fill":"{white}","radius":18,"children":[{{"text":{{"characters":"Extension","x":8,"y":8,"size":13,"weight":700,"fill":"{black}"}}}}]}}}}]}}"#
    );
    let (status, text) = build(&json);
    assert_eq!(status, 0, "build failed: {text}");
    assert!(text.contains("<!--(figma)"));
}

#[test]
fn bordered_translucent_box_builds() {
    let white = concat!("#", "ffffff");
    let blue = concat!("#", "336699");
    let translucent = concat!("#", "ff000080");
    let json = format!(
        r#"{{"name":"Card","elements":[{{"frame":{{"name":"box","width":300,"height":80,"x":0,"y":0,"fill":"{translucent}","radius":8,"stroke":"{blue}","strokeWidth":2,"opacity":0.8,"children":[{{"text":{{"characters":"Inside","x":12,"y":12,"size":14,"weight":400,"fill":"{white}"}}}}]}}}}]}}"#
    );
    let (status, text) = build(&json);
    assert_eq!(status, 0, "build failed: {text}");
    assert!(text.contains("<!--(figma)"));
}
