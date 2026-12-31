// Regression tests for scene â†’ payload on the paths the extension uses.
//
// These run natively so a failure prints a real panic message and location,
// which is what a wasm `unreachable` hides.

use codeframe_core::scene::text::TextSpec;
use codeframe_core::{build_paste, Element, Frame, Rect, Rgba, Scene, Templates};

fn templates() -> Templates {
    Templates::bundled().expect("bundled templates")
}

fn frame_with(children: Vec<Element>) -> Scene {
    Scene {
        name: "A".into(),
        elements: vec![Element::Frame(Frame {
            name: "A".into(),
            size: (50.0, 50.0),
            position: (0.0, 0.0),
            fill: Some(Rgba::WHITE),
            backgrounds: vec![],
            shadows: vec![],
            radius: 0.0,
            stroke: None,
            opacity: 1.0,
            children,
            scroll: Default::default(),
            clip: false,
            scroll_behavior: Default::default(),
        })],
    }
}

fn rect(radius: f32, fill: Option<Rgba>) -> Element {
    Element::Rect(Rect {
        name: "R".into(),
        size: (10.0, 10.0),
        position: (0.0, 0.0),
        fill,
        backgrounds: vec![],
        shadows: vec![],
        radius,
        stroke: None,
        opacity: 1.0,
        scroll_behavior: Default::default(),
    })
}

#[test]
fn rect_without_radius_builds() {
    // A rect with radius 0 is a plain RECTANGLE. The capture we cloned templates
    // from has no RECTANGLE node, only ROUNDED_RECTANGLE, so this exercises the
    // fallback path.
    let out = build_paste(&frame_with(vec![rect(0.0, None)]), &templates())
        .expect("rect with radius 0 must build");
    assert!(out.html.contains("<!--(figma)"));
}

#[test]
fn rect_with_radius_and_fill_builds() {
    let out = build_paste(
        &frame_with(vec![rect(5.0, Some(Rgba::hex("#1e6f50").unwrap()))]),
        &templates(),
    )
    .expect("rounded rect must build");
    assert!(out.html.contains("<!--(figma)"));
}

#[test]
fn rounded_frame_with_bold_text_builds() {
    // Badges and buttons: a rounded FRAME with its label as a child. The FRAME
    // template has no cornerRadius, so this exercises adding it.
    let bold = std::fs::read(format!(
        "{}/assets/fonts/Inter-Bold.ttf",
        env!("CARGO_MANIFEST_DIR")
    ))
    .expect("bundled Inter Bold");
    let scene = Scene {
        name: "Badge".into(),
        elements: vec![Element::Frame(Frame {
            name: "span.badge".into(),
            size: (85.0, 36.0),
            position: (0.0, 0.0),
            fill: Some(Rgba::hex("#1e6f50").unwrap()),
            backgrounds: vec![],
            shadows: vec![],
            radius: 18.0,
            stroke: None,
            opacity: 1.0,
            children: vec![Element::Text(
                TextSpec::new("Extension", std::sync::Arc::new(bold))
                    .at(8.0, 8.0)
                    .size(13.0)
                    .color(Rgba::WHITE),
            )],
            scroll: Default::default(),
            clip: false,
            scroll_behavior: Default::default(),
        })],
    };
    let out = build_paste(&scene, &templates()).expect("rounded badge must build");
    assert!(out.html.contains("<!--(figma)"));
}

#[test]
fn text_and_rect_together_build() {
    let Ok(font) = std::fs::read(r"C:\Windows\Fonts\segoeui.ttf") else {
        return; // no font on this machine; the other tests still cover rects
    };
    let out = build_paste(
        &frame_with(vec![
            Element::Text(
                TextSpec::new("Hi", std::sync::Arc::new(font))
                    .at(0.0, 0.0)
                    .size(16.0),
            ),
            rect(0.0, None),
        ]),
        &templates(),
    )
    .expect("text + rect must build");
    assert!(out.html.contains("<!--(figma)"));
}
