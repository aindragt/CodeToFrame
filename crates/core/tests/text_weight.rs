// The bundled Inter faces must reach the payload as the right face: style name,
// weight metadata, and outlines that actually differ. Metadata alone would
// still render a bold heading with regular glyphs, which is the bug this guards.

use codeframe_core::kiwi::Value;
use codeframe_core::scene::text::{layout, TextSpec};
use std::sync::Arc;

fn font(name: &str) -> Arc<Vec<u8>> {
    let path = format!("{}/assets/fonts/{name}", env!("CARGO_MANIFEST_DIR"));
    Arc::new(std::fs::read(&path).unwrap_or_else(|e| panic!("read {path}: {e}")))
}

fn face(file: &str) -> (String, String, i32) {
    let spec = TextSpec::new("Hamburgefonstiv", font(file)).size(32.0);
    let mut blobs = Vec::new();
    let out = layout(&spec, &mut blobs).expect("layout");

    let Value::Object(font_name) = &out.font_name else {
        panic!("font_name is not an object");
    };
    let Value::Object(derived) = &out.derived else {
        panic!("derived is not an object");
    };
    let Some(Value::Array(meta)) = derived.get("fontMetaData") else {
        panic!("fontMetaData missing");
    };
    let Value::Object(first) = &meta[0] else {
        panic!("fontMetaData entry is not an object");
    };

    (
        font_name.text("family").expect("family").to_string(),
        font_name.text("style").expect("style").to_string(),
        first.int("fontWeight").expect("fontWeight"),
    )
}

#[test]
fn each_bundled_face_reports_its_own_style_and_weight() {
    assert_eq!(
        face("Inter-Regular.ttf"),
        ("Inter".to_string(), "Regular".to_string(), 400)
    );
    assert_eq!(
        face("Inter-Medium.ttf"),
        ("Inter".to_string(), "Medium".to_string(), 500)
    );
    // SemiBold used to be simplified to "Bold" because the name contains "bold".
    assert_eq!(
        face("Inter-SemiBold.ttf"),
        ("Inter".to_string(), "SemiBold".to_string(), 600)
    );
    assert_eq!(
        face("Inter-Bold.ttf"),
        ("Inter".to_string(), "Bold".to_string(), 700)
    );
}

#[test]
fn bold_outlines_and_advance_differ_from_regular() {
    let regular = TextSpec::new("Hamburgefonstiv", font("Inter-Regular.ttf")).size(32.0);
    let bold = TextSpec::new("Hamburgefonstiv", font("Inter-Bold.ttf")).size(32.0);

    let (mut ra, mut rb) = (Vec::new(), Vec::new());
    let r = layout(&regular, &mut ra).expect("regular layout");
    let b = layout(&bold, &mut rb).expect("bold layout");

    assert_ne!(ra, rb, "bold must ship different glyph outlines");
    assert!(
        b.width > r.width,
        "bold should be wider: regular {} vs bold {}",
        r.width,
        b.width
    );
}
