//! Fill alpha, borders and opacity reach the node messages, and the ROUNDED_RECTANGLE
//! template's grey stroke + drop shadow never leak onto our rectangles.

use codeframe_core::kiwi::{Message, Value};
use codeframe_core::scene::{
    css_gradient_transform, BackgroundLayer, Border, BorderStyle, Builder, Element, Frame,
    GradientStop, ImageFill, ImageScaleMode, LinearGradient, Rgba, Rect, Scene, Shadow, Templates,
};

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
        backgrounds: vec![],
        shadows: vec![],
        radius: 6.0,
        stroke: stroke.map(|c| Border::uniform(c, stroke_width, BorderStyle::Solid)),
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
        backgrounds: vec![],
        shadows: vec![],
        radius: 0.0,
        stroke: None,
        opacity: 1.0,
        children: vec![],
    };
    let bordered = Frame {
        name: "f-border".into(),
        stroke: Some(Border::uniform(Rgba::BLACK, 1.0, BorderStyle::Solid)),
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

fn as_obj(v: &Value) -> &Message {
    match v {
        Value::Object(m) => m,
        other => panic!("expected object, got {other:?}"),
    }
}

fn arr(v: &Value) -> &[Value] {
    match v {
        Value::Array(items) => items,
        other => panic!("expected array, got {other:?}"),
    }
}

fn approx(a: Option<f32>, b: f32) -> bool {
    matches!(a, Some(v) if (v - b).abs() < 1e-4)
}

fn kind(v: &Value) -> u32 {
    match v {
        Value::Enum(n) => *n,
        other => panic!("expected enum, got {other:?}"),
    }
}

#[test]
fn css_gradient_transform_maps_css_gradient_line() {
    // 90deg = to right: identity, u = x.
    let id = css_gradient_transform(200.0, 100.0, 90.0);
    for (got, want) in id.iter().zip([1.0, 0.0, 0.0, 0.0, 1.0, 0.0]) {
        assert!((got - want).abs() < 1e-4, "90deg must be identity: {id:?}");
    }
    // 180deg = to bottom: u = y (0 at top, 1 at bottom).
    let down = css_gradient_transform(200.0, 100.0, 180.0);
    assert!(down[0].abs() < 1e-4 && (down[1] - 1.0).abs() < 1e-4 && down[2].abs() < 1e-4, "{down:?}");
    // 0deg = to top: u = 1 - y.
    let up = css_gradient_transform(200.0, 100.0, 0.0);
    assert!(up[0].abs() < 1e-4 && (up[1] + 1.0).abs() < 1e-4 && (up[2] - 1.0).abs() < 1e-4, "{up:?}");

    // Any angle: the four corners project onto exactly 0 and 1 (CSS magic corner).
    let (w, h) = (320.0f32, 140.0f32);
    for angle in [0.0f32, 27.0, 45.0, 90.0, 135.0, 180.0, 225.0, 270.0, 313.0] {
        let [m00, m01, m02, m10, m11, m12] = css_gradient_transform(w, h, angle);
        let corners = [(0.0, 0.0), (1.0, 0.0), (0.0, 1.0), (1.0, 1.0)];
        let us: Vec<f32> = corners.iter().map(|(x, y)| m00 * x + m01 * y + m02).collect();
        let lo = us.iter().cloned().fold(f32::INFINITY, f32::min);
        let hi = us.iter().cloned().fold(f32::NEG_INFINITY, f32::max);
        assert!((lo - 0.0).abs() < 1e-3 && (hi - 1.0).abs() < 1e-3, "angle {angle}: corner u = {us:?}");
        // Centre maps to u = 0.5, v = 0.5.
        let uc = m00 * 0.5 + m01 * 0.5 + m02;
        let vc = m10 * 0.5 + m11 * 0.5 + m12;
        assert!((uc - 0.5).abs() < 1e-4 && (vc - 0.5).abs() < 1e-4, "angle {angle}: centre maps to {uc},{vc}");
    }
    // 45deg on a non-square box points up-right: start low-left, end high-right.
    let [m00, m01, m02, _, _, _] = css_gradient_transform(200.0, 100.0, 45.0);
    let at = |x: f32, y: f32| m00 * x + m01 * y + m02;
    assert!(at(0.0, 1.0) < at(1.0, 0.0), "45deg must go from bottom-left to top-right");
}

#[test]
fn rect_gradient_and_shadows_emit_figma_paints_and_effects() {
    let rect = Rect {
        name: "hero".into(),
        size: (200.0, 100.0),
        position: (0.0, 0.0),
        fill: Some(Rgba::rgb(1.0, 0.0, 0.0)),
        backgrounds: vec![BackgroundLayer::Linear(LinearGradient {
            angle_deg: 90.0,
            stops: vec![
                GradientStop { color: Rgba::rgba(1.0, 0.0, 0.0, 0.5), position: 0.0 },
                GradientStop { color: Rgba::rgb(0.0, 0.0, 1.0), position: 1.0 },
            ],
        })],
        shadows: vec![
            Shadow {
                offset_x: 0.0,
                offset_y: 4.0,
                blur: 6.0,
                spread: -1.0,
                color: Rgba::rgba(0.0, 0.0, 0.0, 0.1),
                inset: false,
            },
            Shadow {
                offset_x: 0.0,
                offset_y: 2.0,
                blur: 4.0,
                spread: 0.0,
                color: Rgba::rgba(0.0, 0.0, 0.0, 0.05),
                inset: true,
            },
        ],
        radius: 8.0,
        stroke: None,
        opacity: 1.0,
    };
    let nodes = build(vec![Element::Rect(rect)]);
    let r = nodes.iter().find(|n| n.text("name") == Some("hero")).unwrap();

    // Fill: solid background-color below, linear gradient on top.
    let fp = arr(r.get("fillPaints").unwrap());
    assert_eq!(fp.len(), 2, "solid fill + gradient paint expected");
    assert_eq!(kind(as_obj(&fp[0]).get("type").unwrap()), 0, "SOLID first");
    let g = as_obj(&fp[1]);
    assert_eq!(kind(g.get("type").unwrap()), 1, "GRADIENT_LINEAR");
    assert!(approx(g.float("opacity"), 1.0));
    let stops = arr(g.get("stops").unwrap());
    assert_eq!(stops.len(), 2);
    let s0 = as_obj(&stops[0]);
    let s0c = as_obj(s0.get("color").unwrap());
    assert!(approx(s0c.float("a"), 0.5), "gradient stop alpha lives in color.a");
    assert!(approx(s0.float("position"), 0.0));
    let s1 = as_obj(&stops[1]);
    assert!(approx(s1.float("position"), 1.0));
    let t = as_obj(g.get("transform").unwrap());
    assert!(approx(t.float("m00"), 1.0) && approx(t.float("m11"), 1.0) && approx(t.float("m02"), 0.0), "90deg transform must be identity");
    let auth = arr(g.get("authoredStops").unwrap());
    assert_eq!(auth.len(), 2);
    assert!(approx(as_obj(&auth[0]).float("position"), 0.0));
    assert!(g.get("interpolationColorSpace").is_some());

    // Effects: CSS order preserved; DROP_SHADOW = 1, INNER_SHADOW = 0.
    let fx = arr(r.get("effects").unwrap());
    assert_eq!(fx.len(), 2);
    let e0 = as_obj(&fx[0]);
    assert_eq!(kind(e0.get("type").unwrap()), 1);
    assert!(approx(e0.float("radius"), 6.0));
    assert!(approx(e0.float("spread"), -1.0));
    assert!(approx(as_obj(e0.get("offset").unwrap()).float("y"), 4.0));
    assert!(approx(as_obj(e0.get("color").unwrap()).float("a"), 0.1));
    assert!(approx(as_obj(e0.get("authoredColor").unwrap()).float("c3"), 0.1));
    assert_eq!(kind(e0.get("blendMode").unwrap()), 1);
    let e1 = as_obj(&fx[1]);
    assert_eq!(kind(e1.get("type").unwrap()), 0);
    assert!(approx(e1.float("radius"), 4.0));
}

#[test]
fn frame_gets_effects_only_when_it_has_shadows() {
    let plain = Frame {
        name: "f-plain".into(),
        size: (50.0, 50.0),
        position: (0.0, 0.0),
        fill: None,
        backgrounds: vec![],
        shadows: vec![],
        radius: 0.0,
        stroke: None,
        opacity: 1.0,
        children: vec![],
    };
    let shadowed = Frame {
        name: "f-shadow".into(),
        shadows: vec![Shadow {
            offset_x: 0.0,
            offset_y: 1.0,
            blur: 2.0,
            spread: 0.0,
            color: Rgba::rgba(0.0, 0.0, 0.0, 0.05),
            inset: false,
        }],
        ..plain.clone()
    };
    let nodes = build(vec![Element::Frame(plain), Element::Frame(shadowed)]);
    let p = nodes.iter().find(|n| n.text("name") == Some("f-plain")).unwrap();
    let s = nodes.iter().find(|n| n.text("name") == Some("f-shadow")).unwrap();
    assert!(p.get("effects").is_none(), "plain frame keeps no effects field");
    let fx = arr(s.get("effects").unwrap());
    assert_eq!(fx.len(), 1);
    assert_eq!(kind(as_obj(&fx[0]).get("type").unwrap()), 1);
    assert!(approx(as_obj(&fx[0]).float("radius"), 2.0));
}

fn build_with_images(
    elements: Vec<Element>,
    images: Vec<(String, Vec<u8>)>,
) -> (Vec<codeframe_core::kiwi::Message>, Vec<Vec<u8>>) {
    let mut b = Builder::new(Templates::bundled().unwrap()).with_images(images);
    let (nodes, _) = b
        .build(&Scene { name: "t".into(), elements })
        .expect("build nodes");
    let blobs = b.blobs.clone();
    (nodes, blobs)
}

const IMG_HASH: &str = "0123456789abcdef0123456789abcdef01234567";

fn image_rect(name: &str, hash_hex: &str, mode: ImageScaleMode) -> Element {
    let mut hash = [0u8; 20];
    for (i, slot) in hash.iter_mut().enumerate() {
        *slot = u8::from_str_radix(&hash_hex[i * 2..i * 2 + 2], 16).unwrap();
    }
    Element::Rect(Rect {
        name: name.into(),
        size: (80.0, 40.0),
        position: (0.0, 0.0),
        fill: None,
        backgrounds: vec![BackgroundLayer::Image(ImageFill {
            hash,
            width: 640,
            height: 480,
            scale_mode: mode,
        })],
        shadows: vec![],
        radius: 0.0,
        stroke: None,
        opacity: 1.0,
    })
}

#[test]
fn image_layer_emits_image_paint_pointing_at_its_blob() {
    let bytes = vec![0x89u8, b'P', b'N', b'G', 1, 2, 3, 4];
    let (nodes, blobs) = build_with_images(
        vec![
            image_rect("pic", IMG_HASH, ImageScaleMode::Fill),
            // Second use of the same image: same blob index, no second blob.
            image_rect("pic2", IMG_HASH, ImageScaleMode::Stretch),
        ],
        vec![(IMG_HASH.to_string(), bytes.clone())],
    );
    assert_eq!(blobs.len(), 1, "one blob per image even when used twice");
    assert_eq!(blobs[0], bytes);

    let pic = nodes.iter().find(|n| n.text("name") == Some("pic")).unwrap();
    let fp = arr(pic.get("fillPaints").unwrap());
    assert_eq!(fp.len(), 1, "no solid fill, just the image");
    let p = as_obj(&fp[0]);
    assert_eq!(kind(p.get("type").unwrap()), 5, "IMAGE paint");
    let img = as_obj(p.get("image").unwrap());
    assert_eq!(img.uint("dataBlob"), Some(0), "dataBlob indexes msg.blobs");
    assert_eq!(
        img.text("name"),
        Some(IMG_HASH),
        "image name is the SHA-1 hex"
    );
    let hash = arr(img.get("hash").unwrap());
    assert_eq!(hash.len(), 20);
    assert_eq!(hash[0], Value::Byte(0x01));
    let thumb = as_obj(p.get("imageThumbnail").unwrap());
    assert_eq!(thumb.uint("dataBlob"), Some(0));
    assert_eq!(kind(p.get("imageScaleMode").unwrap()), 2, "FILL = 2");
    assert_eq!(p.uint("originalImageWidth"), Some(640));
    assert_eq!(p.uint("originalImageHeight"), Some(480));
    let t = as_obj(p.get("transform").unwrap());
    assert!(approx(t.float("m00"), 1.0) && approx(t.float("m11"), 1.0));

    let pic2 = nodes.iter().find(|n| n.text("name") == Some("pic2")).unwrap();
    let p2 = as_obj(&arr(pic2.get("fillPaints").unwrap())[0]);
    assert_eq!(kind(p2.get("imageScaleMode").unwrap()), 0, "STRETCH = 0");
    let img2 = as_obj(p2.get("image").unwrap());
    assert_eq!(img2.uint("dataBlob"), Some(0));

    for (mode, want) in [
        (ImageScaleMode::Stretch, 0),
        (ImageScaleMode::Fit, 1),
        (ImageScaleMode::Fill, 2),
        (ImageScaleMode::Tile, 3),
    ] {
        let (nodes, _) = build_with_images(
            vec![image_rect("m", IMG_HASH, mode)],
            vec![(IMG_HASH.to_string(), bytes.clone())],
        );
        let m = nodes.iter().find(|n| n.text("name") == Some("m")).unwrap();
        let p = as_obj(&arr(m.get("fillPaints").unwrap())[0]);
        assert_eq!(kind(p.get("imageScaleMode").unwrap()), want, "{mode:?}");
    }
}

#[test]
fn image_layer_without_registered_bytes_is_dropped() {
    let (nodes, blobs) = build_with_images(vec![image_rect("gone", IMG_HASH, ImageScaleMode::Fill)], vec![]);
    let gone = nodes.iter().find(|n| n.text("name") == Some("gone")).unwrap();
    assert!(arr(gone.get("fillPaints").unwrap()).is_empty(), "no paint for a missing image");
    assert!(blobs.is_empty());
}

#[test]
fn background_layers_are_painted_bottom_first_above_the_solid_fill() {
    // CSS order: image on top of gradient on top of solid fill.
    let bytes = vec![1u8, 2, 3];
    let rect = Rect {
        name: "stack".into(),
        size: (100.0, 100.0),
        position: (0.0, 0.0),
        fill: Some(Rgba::WHITE),
        backgrounds: vec![
            BackgroundLayer::Image(ImageFill {
                hash: [0xab; 20],
                width: 10,
                height: 10,
                scale_mode: ImageScaleMode::Fill,
            }),
            BackgroundLayer::Linear(LinearGradient {
                angle_deg: 90.0,
                stops: vec![
                    GradientStop { color: Rgba::BLACK, position: 0.0 },
                    GradientStop { color: Rgba::WHITE, position: 1.0 },
                ],
            }),
        ],
        shadows: vec![],
        radius: 0.0,
        stroke: None,
        opacity: 1.0,
    };
    let (nodes, blobs) = build_with_images(
        vec![Element::Rect(rect)],
        vec![("abababababababababababababababababababab".to_string(), bytes)],
    );
    assert_eq!(blobs.len(), 1);
    let n = nodes.iter().find(|n| n.text("name") == Some("stack")).unwrap();
    let fp = arr(n.get("fillPaints").unwrap());
    assert_eq!(fp.len(), 3, "solid, gradient, image");
    assert_eq!(kind(as_obj(&fp[0]).get("type").unwrap()), 0);
    assert_eq!(kind(as_obj(&fp[1]).get("type").unwrap()), 1, "gradient below image");
    assert_eq!(kind(as_obj(&fp[2]).get("type").unwrap()), 5, "image on top");
}

#[test]
fn gradient_with_fewer_than_two_stops_is_dropped() {
    let rect = Rect {
        name: "one-stop".into(),
        size: (100.0, 40.0),
        position: (0.0, 0.0),
        fill: Some(Rgba::WHITE),
        backgrounds: vec![BackgroundLayer::Linear(LinearGradient {
            angle_deg: 90.0,
            stops: vec![GradientStop { color: Rgba::BLACK, position: 0.0 }],
        })],
        shadows: vec![],
        radius: 0.0,
        stroke: None,
        opacity: 1.0,
    };
    let nodes = build(vec![Element::Rect(rect)]);
    let r = nodes.iter().find(|n| n.text("name") == Some("one-stop")).unwrap();
    assert_eq!(arr(r.get("fillPaints").unwrap()).len(), 1, "only the solid fill remains");
    assert!(arr(r.get("effects").unwrap()).is_empty());
}

fn bordered_rect(name: &str, border: Border) -> Element {
    Element::Rect(Rect {
        name: name.into(),
        size: (120.0, 60.0),
        position: (0.0, 0.0),
        fill: None,
        backgrounds: vec![],
        shadows: vec![],
        radius: 0.0,
        stroke: Some(border),
        opacity: 1.0,
    })
}

fn floats(v: &Value) -> Vec<f32> {
    arr(v).iter().map(|x| x.as_f32().expect("float")).collect()
}

#[test]
fn dashed_and_dotted_borders_set_dash_pattern_and_cap() {
    let nodes = build(vec![
        bordered_rect("dash", Border::uniform(Rgba::BLACK, 2.0, BorderStyle::Dashed)),
        bordered_rect("dot", Border::uniform(Rgba::BLACK, 3.0, BorderStyle::Dotted)),
        bordered_rect("solid", Border::uniform(Rgba::BLACK, 2.0, BorderStyle::Solid)),
    ]);
    let find = |name: &str| nodes.iter().find(|n| n.text("name") == Some(name)).unwrap();

    let dash = find("dash");
    assert_eq!(floats(dash.get("dashPattern").expect("dashed dashPattern")), vec![6.0, 4.0]);
    assert_eq!(kind(dash.get("strokeCap").unwrap()), 0, "dashed uses butt caps");
    assert!(dash.get("borderStrokeWeightsIndependent").is_none(), "uniform border stays uniform");

    let dot = find("dot");
    assert_eq!(floats(dot.get("dashPattern").expect("dotted dashPattern")), vec![0.01, 6.0]);
    assert_eq!(kind(dot.get("strokeCap").unwrap()), 1, "dotted uses round caps");
    assert!(approx(dot.float("strokeWeight"), 3.0));

    let solid = find("solid");
    assert!(solid.get("dashPattern").is_none(), "solid border has no dash pattern");
    assert!(solid.get("strokeCap").is_none());
}

#[test]
fn per_side_border_weights_become_independent_border_fields() {
    let nodes = build(vec![bordered_rect(
        "sides",
        Border {
            color: Rgba::BLACK,
            widths: [1.0, 0.0, 4.0, 2.0],
            style: BorderStyle::Dashed,
        },
    )]);
    let n = nodes.iter().find(|n| n.text("name") == Some("sides")).unwrap();
    assert_eq!(n.boolean("borderStrokeWeightsIndependent"), Some(true));
    assert!(approx(n.float("strokeWeight"), 4.0), "strokeWeight is the widest side");
    assert!(approx(n.float("borderTopWeight"), 1.0));
    assert!(approx(n.float("borderRightWeight"), 0.0));
    assert!(approx(n.float("borderBottomWeight"), 4.0));
    assert!(approx(n.float("borderLeftWeight"), 2.0));
    assert_eq!(n.boolean("borderRightHidden"), Some(true), "zero-width side is hidden");
    assert_eq!(n.boolean("borderTopHidden"), None);
    assert_eq!(n.boolean("borderBottomHidden"), None);
    assert_eq!(n.boolean("borderLeftHidden"), None);
    // The dash pattern is shared by all sides and scaled by the widest one.
    assert_eq!(floats(n.get("dashPattern").unwrap()), vec![12.0, 8.0]);
}

#[test]
fn border_with_zero_widths_is_not_emitted() {
    let nodes = build(vec![bordered_rect(
        "none",
        Border {
            color: Rgba::BLACK,
            widths: [0.0; 4],
            style: BorderStyle::Solid,
        },
    )]);
    let n = nodes.iter().find(|n| n.text("name") == Some("none")).unwrap();
    assert!(arr(n.get("strokePaints").unwrap()).is_empty());
    assert!(n.get("dashPattern").is_none());
    assert!(n.get("borderStrokeWeightsIndependent").is_none());
}
