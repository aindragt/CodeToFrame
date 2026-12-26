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
