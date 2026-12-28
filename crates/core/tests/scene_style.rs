//! Fill alpha, borders and opacity reach the node messages, and the ROUNDED_RECTANGLE
//! template's grey stroke + drop shadow never leak onto our rectangles.

use codeframe_core::kiwi::Value;
use codeframe_core::scene::{Builder, Element, Frame, Rgba, Rect, Scene, Templates};

fn build(elements: Vec<Element>) -> Vec<codeframe_core::kiwi::Message> {
    let mut b = Builder::new(Templates::bundled().unwrap());
    let (nodes, _) = b
        .build(&Scene { name: "t".into(), elements })
        .expect("build nodes");
    nodes
}

fn rect_el(fill: Option<Rgba>, stroke: Option<Rgba>, stroke_width: f32, opacity: f32) -> Element {
    Element::Rect(Rect {
        name: "r".into(),
        size: (100.0, 40.0),
        position: (0.0, 0.0),
        fill,
        radius: 6.0,
        stroke,
        stroke_width,
        opacity,
    })
}

#[test]
fn plain_rect_has_no_template_stroke_or_shadow() {
    let nodes = build(vec![rect_el(Some(Rgba::WHITE), None, 1.0, 1.0)]);
    let r = nodes.iter().find(|n| n.text("name") == Some("r")).unwrap();
    for field in ["strokePaints", "effects"] {
        match r.get(field) {
            Some(Value::Array(items)) => assert!(items.is_empty(), "{field} must be empty"),
            other => panic!("{field} missing or wrong type: {other:?}"),
        }
    }
    assert_eq!(r.float("opacity"), Some(1.0));
}

#[test]
fn alpha_stroke_and_opacity_land_on_the_node() {
    let fill = Rgba::rgba(1.0, 0.0, 0.0, 0.5);
    let stroke = Rgba::hex("#112233").unwrap();
    let nodes = build(vec![rect_el(Some(fill), Some(stroke), 2.5, 0.75)]);
    let r = nodes.iter().find(|n| n.text("name") == Some("r")).unwrap();

    let Some(Value::Array(fp)) = r.get("fillPaints") else { panic!("fillPaints") };
    let Value::Object(paint) = &fp[0] else { panic!("paint obj") };
    assert!((paint.float("opacity").unwrap() - 0.5).abs() < 1e-4, "paint alpha");
    let Value::Object(col) = paint.get("color").unwrap() else { panic!("paint color") };
    assert!((col.float("a").unwrap() - 1.0).abs() < 1e-4, "color.a must stay 1 in Figma");
    let Value::Object(ac) = paint.get("authoredColor").unwrap() else { panic!("authoredColor") };
    assert!((ac.float("c3").unwrap() - 0.5).abs() < 1e-4, "authoredColor.c3 holds alpha");

    let Some(Value::Array(sp)) = r.get("strokePaints") else { panic!("strokePaints") };
    assert_eq!(sp.len(), 1, "border must be emitted");
    assert_eq!(r.float("strokeWeight"), Some(2.5));
    assert!((r.float("opacity").unwrap() - 0.75).abs() < 1e-4);
}

#[test]
fn frame_border_added_only_when_present() {
    let plain = Frame {
        name: "f-plain".into(),
        size: (50.0, 50.0),
        position: (0.0, 0.0),
        fill: None,
        radius: 0.0,
        stroke: None,
        stroke_width: 1.0,
        opacity: 1.0,
        children: vec![],
    };
    let bordered = Frame {
        name: "f-border".into(),
        stroke: Some(Rgba::BLACK),
        stroke_width: 1.0,
        ..plain.clone()
    };
    let nodes = build(vec![Element::Frame(plain), Element::Frame(bordered)]);
    let p = nodes.iter().find(|n| n.text("name") == Some("f-plain")).unwrap();
    let b = nodes.iter().find(|n| n.text("name") == Some("f-border")).unwrap();

    assert!(p.get("strokePaints").is_none(), "borderless frame gets no strokePaints");
    let Some(Value::Array(sp)) = b.get("strokePaints") else { panic!("bordered frame strokePaints") };
    assert_eq!(sp.len(), 1);
    // fill None means empty fillPaints, not the template's white.
    match p.get("fillPaints") {
        Some(Value::Array(items)) => assert!(items.is_empty()),
        other => panic!("fillPaints wrong: {other:?}"),
    }
}
