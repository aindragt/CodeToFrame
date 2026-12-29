// Verify the kerning reader against real fonts.
//
// The `kern` table is legacy: many modern fonts keep kerning in `GPOS`, so
// `kern()` returning `None` is a normal result, not a failure. What must hold is
// that when a pair is present, the value is read correctly and shifts layout by
// exactly that amount.

use codeframe_core::font::TrueType;

fn arial() -> Option<TrueType> {
    let bytes = std::fs::read(r"C:\Windows\Fonts\arial.ttf").ok()?;
    TrueType::parse(bytes).ok()
}

#[test]
fn kern_table_is_read_when_present() {
    // Arial ships a classic `kern` format 0 table, and AV is the textbook pair.
    let Some(font) = arial() else {
        return;
    };

    let a = font.glyph_for_char('A').expect("A in Arial");
    let v = font.glyph_for_char('V').expect("V in Arial");

    let Some(kern) = font.kern(a, v) else {
        // A font moving to GPOS-only would legitimately find nothing here.
        return;
    };

    assert!(kern < 0, "expected a negative kern for AV, got {kern}");

    // Sanity: smaller in magnitude than the advance, otherwise this is reading a
    // neighbouring field.
    assert!(
        (kern as f32).abs() < font.advance_width(a),
        "kern {kern} looks like it came from the wrong offset"
    );
}

#[test]
fn kern_does_not_invent_values() {
    let Some(font) = arial() else {
        return;
    };
    let h = font.glyph_for_char('H').expect("H in Arial");
    let o = font.glyph_for_char('o').expect("o in Arial");
    if let Some(k) = font.kern(h, o) {
        assert_eq!(k, 0, "HO has no kerning; reader returned {k}");
    }
}

#[test]
fn kern_changes_layout_width() {
    use codeframe_core::scene::text::TextSpec;
    use std::sync::Arc;

    let Ok(bytes) = std::fs::read(r"C:\Windows\Fonts\arial.ttf") else {
        return;
    };
    let font = TrueType::parse(bytes.clone()).expect("parse arial");
    let a = font.glyph_for_char('A').expect("A");
    let v = font.glyph_for_char('V').expect("V");
    let Some(kern) = font.kern(a, v) else {
        return;
    };

    let spec = TextSpec::new("AV", Arc::new(bytes)).size(100.0);
    let mut blobs = Vec::new();
    let layout = codeframe_core::scene::text::layout(&spec, &mut blobs).expect("layout");

    let upm = font.units_per_em as f32;
    let plain = (font.advance_width(a) + font.advance_width(v)) / upm * 100.0;
    let expected = plain + (kern as f32 / upm) * 100.0;

    assert!(
        (layout.width - expected).abs() < 0.5,
        "width {} does not reflect kern (plain {plain}, expected {expected})",
        layout.width
    );
}

// --- GPOS kerning ---------------------------------------------------------
//
// Expected values below were measured in headless Chrome 159 (HarfBuzz) with
// the same Inter-Regular.ttf loaded via @font-face at 2048px and compared with
// plain hmtx advances, so they encode real shaper behaviour, not the reader.

fn inter_regular() -> TrueType {
    let bytes = include_bytes!("../assets/fonts/Inter-Regular.ttf");
    TrueType::parse(bytes.to_vec()).expect("parse bundled Inter Regular")
}

fn pair(font: &TrueType, a: char, b: char) -> Option<i16> {
    let ga = font.glyph_for_char(a).expect("left glyph");
    let gb = font.glyph_for_char(b).expect("right glyph");
    font.kern(ga, gb)
}

#[test]
fn gpos_kern_reads_inter_latin_pairs() {
    // Inter ships no legacy `kern` table at all: every value comes from GPOS.
    let font = inter_regular();
    assert_eq!(pair(&font, 'A', 'V'), Some(-140));
    assert_eq!(pair(&font, 'T', 'o'), Some(-160));
    assert_eq!(pair(&font, 'L', 'T'), Some(-197));
    assert_eq!(pair(&font, 'r', '.'), Some(-128));
    // Positive kerning exists too.
    assert_eq!(pair(&font, 'A', 'A'), Some(30));
    // Pairs without kerning are zero, not invented.
    assert_eq!(pair(&font, 'H', 'o'), Some(0));
    assert_eq!(pair(&font, 'x', 'y'), Some(0));
}

#[test]
fn gpos_kern_reads_greek_and_cyrillic_class_pairs() {
    // Greek and Cyrillic live in the class-based format 2 subtable.
    let font = inter_regular();
    assert_eq!(pair(&font, '\u{0391}', '\u{03a4}'), Some(-174)); // Α Τ
    assert_eq!(pair(&font, '\u{03a4}', '\u{03b1}'), Some(-160)); // Τ α
    assert_eq!(pair(&font, '\u{0413}', '\u{0410}'), Some(-174)); // Г А
    assert_eq!(pair(&font, '\u{0422}', '\u{043e}'), Some(-160)); // Т о
    assert_eq!(pair(&font, '\u{0420}', '\u{0430}'), Some(0)); // Р а: no kern
}

#[test]
fn gpos_kern_first_matching_subtable_wins_inside_a_lookup() {
    // Inter's `kern` feature applies lookups 2, 3, 1. A lookup can hold an
    // exception subtable (format 1) followed by a class subtable (format 2);
    // HarfBuzz stops at the first subtable that matches, so only that value
    // is used. Summing both (a tempting shortcut) would give -231 / -185.
    let font = inter_regular();
    assert_eq!(pair(&font, 'T', '\u{00e4}'), Some(-81)); // T ä: format 1 wins
    assert_eq!(pair(&font, '\u{00b5}', '\u{2018}'), Some(-104)); // µ ‘: format 1 wins
    // Lookup 3 (direct format 1) handles punctuation + combining mark.
    assert_eq!(pair(&font, ',', '\u{0300}'), Some(-279));
}

#[test]
fn gpos_kern_changes_layout_width() {
    use codeframe_core::scene::text::TextSpec;
    use std::sync::Arc;

    let bytes = include_bytes!("../assets/fonts/Inter-Regular.ttf").to_vec();
    let font = TrueType::parse(bytes.clone()).expect("parse Inter");
    let upm = font.units_per_em as f32;
    let spec = TextSpec::new("AVATAR To".to_string(), Arc::new(bytes)).size(100.0);
    let mut blobs = Vec::new();
    let layout = codeframe_core::scene::text::layout(&spec, &mut blobs).expect("layout");

    // Headless Chrome 159 (HarfBuzz) with the same font at 2048px measures
    // "AVATAR To" as 10630 units, i.e. 10630 / 2048 * 100 = 519.04 px at 100px.
    // Unkerned advances add up to more, so this fails if kerning is dropped.
    let mut plain = 0.0f32;
    for ch in "AVATAR To".chars() {
        let g = font.glyph_for_char(ch).expect("glyph");
        plain += font.advance_width(g) / upm * 100.0;
    }
    let expected = 10630.0 / 2048.0 * 100.0;
    assert!(plain > expected + 5.0, "test string must actually kern");
    assert!(
        (layout.width - expected).abs() < 0.5,
        "width {} does not reflect GPOS kerning (expected {expected}, plain {plain})",
        layout.width
    );
}
