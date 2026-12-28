// Caller-supplied baseline must land Figma's first baseline at the exact
// measured browser baseline instead of the font-metrics half-leading formula.

use codeframe_core::kiwi::{Message, Value};
use codeframe_core::scene::text::{layout, Layout, TextSpec};
use std::sync::Arc;

fn font() -> Arc<Vec<u8>> {
    let path = format!("{}/assets/fonts/Inter-Regular.ttf", env!("CARGO_MANIFEST_DIR"));
    Arc::new(std::fs::read(&path).expect("read Inter-Regular.ttf"))
}

fn derived<'a>(out: &'a Layout) -> &'a Message {
    match &out.derived {
        Value::Object(m) => m,
        _ => panic!("derived not object"),
    }
}

fn baseline_ys(out: &Layout) -> Vec<f32> {
    match derived(out).get("baselines") {
        Some(Value::Array(items)) => items
            .iter()
            .map(|b| match b {
                Value::Object(m) => match m.get("position") {
                    Some(Value::Object(p)) => p.float("y").expect("position.y"),
                    _ => panic!("baseline position missing"),
                },
                _ => panic!("baseline entry not object"),
            })
            .collect(),
        _ => panic!("baselines missing"),
    }
}

fn first_glyph_y(out: &Layout) -> f32 {
    match derived(out).get("glyphs") {
        Some(Value::Array(items)) => match &items[0] {
            Value::Object(g) => match g.get("position") {
                Some(Value::Object(p)) => p.float("y").expect("glyph position.y"),
                _ => panic!("glyph position missing"),
            },
            _ => panic!("glyph entry not object"),
        },
        _ => panic!("glyphs missing"),
    }
}

#[test]
fn explicit_baseline_overrides_formula_on_every_line() {
    let long = "one two three four five six seven eight nine ten eleven twelve thirteen";
    let mut blobs_a = Vec::new();
    let mut blobs_b = Vec::new();
    let auto = layout(
        &TextSpec::new(long, font()).size(20.0).line_height(1.5).width(180.0),
        &mut blobs_a,
    )
    .unwrap();
    let custom = layout(
        &TextSpec::new(long, font())
            .size(20.0)
            .line_height(1.5)
            .width(180.0)
            .baseline(23.0),
        &mut blobs_b,
    )
    .unwrap();

    let ya = baseline_ys(&auto);
    let yc = baseline_ys(&custom);
    assert!(ya.len() > 1, "test text should wrap into multiple lines");
    assert_eq!(ya.len(), yc.len(), "baseline override must not change wrapping");

    let shift = 23.0 - ya[0];
    assert!((yc[0] - 23.0).abs() < 0.001);
    for (a, b) in ya.iter().zip(yc.iter()) {
        assert!(((b - a) - shift).abs() < 0.001, "line baseline shift differs");
    }

    let gy_shift = first_glyph_y(&custom) - first_glyph_y(&auto);
    assert!((gy_shift - shift).abs() < 0.001, "glyphs must follow the baseline shift");
}

#[test]
fn center_align_allows_negative_offset_when_box_narrower_than_line() {
    use codeframe_core::scene::text::TextAlign;

    // Full line advance width first.
    let unbounded = layout(
        &TextSpec::new("Extension", font()).size(13.0).align(TextAlign::Left),
        &mut Vec::new(),
    )
    .unwrap();
    let line_w = unbounded.width;

    let mut spec = TextSpec::new("Extension", font()).size(13.0).align(TextAlign::Center);
    spec.width = Some(line_w - 6.0); // CSS box narrower than Inter advance
    let mut blobs = Vec::new();
    let out = layout(&spec, &mut blobs).unwrap();

    let Value::Object(derived) = &out.derived else { unreachable!() };
    let Some(Value::Array(baselines)) = derived.get("baselines") else { panic!() };
    let Value::Object(b0) = &baselines[0] else { panic!() };
    let Some(Value::Object(pos)) = b0.get("position") else { panic!() };
    let bx = pos.float("x").unwrap();
    assert!((bx - (-3.0)).abs() < 0.01, "expected baseline x = -3.0, got {bx}");
}

fn blobs_tmp() -> Vec<Vec<u8>> {
    Vec::new()
}

