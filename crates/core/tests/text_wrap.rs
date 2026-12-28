//! Wrapping layout, checked against the shape Figma's own wrapped TEXT node
//! had in `spikes/clipboard-dump/out/20261228-125133`:
//! - trailing space stays at the end of the line it breaks on;
//! - one baseline entry per visual line, `lineY` stepping by line height;
//! - glyph positions restart at x = 0 on each line;
//! - `logicalIndexToCharacterOffsetMap` restarts at 0 per line.

use codeframe_core::kiwi::Value;
use codeframe_core::scene::text::{layout, TextAlign, TextSpec};
use std::sync::Arc;

fn font() -> Arc<Vec<u8>> {
    let path = format!(
        "{}/assets/fonts/Inter-Regular.ttf",
        env!("CARGO_MANIFEST_DIR")
    );
    Arc::new(std::fs::read(&path).unwrap())
}

struct Shape {
    baselines: Vec<(usize, usize, f32, f32)>,
    glyphs: Vec<(usize, f32, f32)>,
    logical: Vec<f32>,
    size: (f32, f32),
}

fn run(spec: &TextSpec) -> Shape {
    let mut blobs = Vec::new();
    let out = layout(spec, &mut blobs).expect("layout");
    assert_eq!(blobs.len(), out_glyphs(&out).len(), "one blob per non-empty glyph");
    let Value::Object(d) = &out.derived else { panic!("derived") };
    let baselines = match d.get("baselines") {
        Some(Value::Array(list)) => list
            .iter()
            .map(|b| {
                let Value::Object(b) = b else { panic!("baseline") };
                let Some(Value::Object(pos)) = b.get("position") else { panic!("pos") };
                (
                    b.uint("firstCharacter").unwrap() as usize,
                    b.uint("endCharacter").unwrap() as usize,
                    b.float("lineY").unwrap(),
                    pos.float("x").unwrap(),
                )
            })
            .collect(),
        _ => panic!("baselines"),
    };
    let glyphs = out_glyphs(&out);
    let logical = match d.get("logicalIndexToCharacterOffsetMap") {
        Some(Value::Array(list)) => list
            .iter()
            .map(|v| match v {
                Value::Float(f) => *f,
                _ => panic!("logical entry"),
            })
            .collect(),
        _ => panic!("logical map"),
    };
    let size = match out_derived_size(&out) {
        (w, h) => (w, h),
    };
    Shape { baselines, glyphs, logical, size }
}

fn out_glyphs(out: &codeframe_core::scene::text::Layout) -> Vec<(usize, f32, f32)> {
    let Value::Object(d) = &out.derived else { panic!("derived") };
    match d.get("glyphs") {
        Some(Value::Array(list)) => list
            .iter()
            .map(|g| {
                let Value::Object(g) = g else { panic!("glyph") };
                let Some(Value::Object(pos)) = g.get("position") else { panic!("pos") };
                (
                    g.uint("firstCharacter").unwrap() as usize,
                    pos.float("x").unwrap(),
                    pos.float("y").unwrap(),
                )
            })
            .collect(),
        _ => panic!("glyphs"),
    }
}

fn out_derived_size(out: &codeframe_core::scene::text::Layout) -> (f32, f32) {
    (out.width, out.height)
}

#[test]
fn wraps_into_lines_with_trailing_space_and_resetting_positions() {
    let text = "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu";
    let spec = TextSpec::new(text, font())
        .size(16.0)
        .line_height(1.25)
        .width(160.0)
        .box_height(120.0);
    let s = run(&spec);

    assert!(s.baselines.len() >= 2, "narrow width must wrap: {:?}", s.baselines);
    assert_eq!(s.size, (160.0, 120.0), "size is the measured box");

    let chars: Vec<char> = text.chars().collect();
    for (i, &(start, end, line_y, _)) in s.baselines.iter().enumerate() {
        assert!((line_y - i as f32 * 20.0).abs() < 1e-3, "line {i} line_y {line_y}");
        assert!(start < end);
        if i > 0 {
            let prev_end = s.baselines[i - 1].1;
            assert_eq!(start, prev_end, "lines partition the string without gaps");
        }
    }
    // A wrap after a space keeps that space at the end of the line.
    assert_eq!(chars[s.baselines[0].1 - 1], ' ');
    assert_eq!(s.baselines[0].0, 0);
    assert_eq!(s.baselines.last().unwrap().1, chars.len());

    // Every line's glyphs start near x = 0 and share that line's baseline y.
    for (i, &(start, end, _, _)) in s.baselines.iter().enumerate() {
        let on_line: Vec<_> = s.glyphs.iter().filter(|g| g.0 >= start && g.0 < end).collect();
        assert!(!on_line.is_empty(), "line {i} has glyphs");
        let min_x = on_line.iter().map(|g| g.1).fold(f32::MAX, f32::min);
        assert!(min_x >= -0.01 && min_x < 8.0, "line {i} min_x {min_x}");
        assert!((s.logical[start] - 0.0).abs() < 1e-4);
        let expected_base = i as f32 * 20.0 + (s.glyphs[0].2);
        assert!((on_line[0].2 - expected_base).abs() < 0.01);
    }
}

#[test]
fn explicit_newlines_break_lines_even_without_width() {
    let s = run(&TextSpec::new("one\ntwo\nthree", font()).size(10.0).line_height(1.5));
    assert_eq!(s.baselines.len(), 3);
    assert!((s.baselines[1].2 - 15.0).abs() < 1e-3);
    assert!((s.baselines[2].2 - 30.0).abs() < 1e-3);
}

#[test]
fn center_and_right_alignment_offset_lines() {
    let text = "short words wrap onto a few lines for alignment testing here";
    let left = run(&TextSpec::new(text, font()).size(14.0).width(180.0));
    let center = run(
        &TextSpec::new(text, font()).size(14.0).width(180.0).align(TextAlign::Center),
    );
    let right = run(
        &TextSpec::new(text, font()).size(14.0).width(180.0).align(TextAlign::Right),
    );

    assert_eq!(left.baselines.len(), center.baselines.len());
    for (i, b) in left.baselines.iter().enumerate() {
        let c = center.baselines[i].3;
        let r = right.baselines[i].3;
        assert!(c > b.3 + 1.0 && r > c, "line {i}: left {} c {c} r {r}", b.3);
    }
}

#[test]
fn long_single_word_overflows_rather_than_splitting() {
    let word = "Supercalifragilisticexpialidocious";
    let s = run(&TextSpec::new(word, font()).size(20.0).width(60.0));
    assert_eq!(s.baselines.len(), 1, "a single word is not broken mid-word");
}


