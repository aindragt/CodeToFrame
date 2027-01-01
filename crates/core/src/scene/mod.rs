//! Scene model → Figma `nodeChanges`.
//!
//! Attribute templates come from a real Figma capture (`fixtures/template`), so
//! every clone carries the exact field set Figma expects. We only override what
//! we author: guid, name, size, transform, paints and text layout data.

use std::collections::HashMap;

use crate::font::blob;
use crate::font::TrueType;
use crate::kiwi::{Codec, Message, Value};
use crate::Error;

pub mod paste;
pub mod text;
pub mod vector;

pub use vector::{Region, Segment, VectorNetwork, Vertex};

// ---------- enums we reference (values read out of schema v110) ----------

pub mod enum_values {
    pub const PAINT_SOLID: u32 = 0;
    pub const PAINT_GRADIENT_LINEAR: u32 = 1;
    pub const PAINT_GRADIENT_RADIAL: u32 = 2;
    pub const PAINT_GRADIENT_ANGULAR: u32 = 3;
    pub const PAINT_IMAGE: u32 = 5;
    pub const IMAGE_SCALE_STRETCH: u32 = 0;
    pub const IMAGE_SCALE_FIT: u32 = 1;
    pub const IMAGE_SCALE_FILL: u32 = 2;
    pub const IMAGE_SCALE_TILE: u32 = 3;
    pub const EFFECT_INNER_SHADOW: u32 = 0;
    pub const EFFECT_DROP_SHADOW: u32 = 1;
    pub const INTERPOLATION_COLOR_SPACE_DEFAULT: u32 = 0;
    pub const INTERPOLATION_HUE_SHORTER: u32 = 0;
    pub const BLEND_NORMAL: u32 = 1;
    pub const NODE_PHASE_CREATED: u32 = 0;
    pub const TEXT_ALIGN_LEFT: u32 = 0;
    pub const TEXT_ALIGN_CENTER: u32 = 1;
    pub const TEXT_ALIGN_RIGHT: u32 = 2;
    pub const TEXT_ALIGN_TOP: u32 = 0;
    pub const TEXT_AUTORESIZE_NONE: u32 = 0;
    pub const LINE_HEIGHT_PIXELS: u32 = 1;
    pub const TEXT_DECORATION_NONE: u32 = 0;
    pub const TEXT_DECORATION_UNDERLINE: u32 = 1;
    pub const TEXT_DECORATION_STRIKETHROUGH: u32 = 2;
    pub const STROKE_ALIGN_INSIDE: u32 = 1;
    pub const STROKE_ALIGN_CENTER: u32 = 0;
    pub const STROKE_CAP_NONE: u32 = 0;
    pub const STROKE_CAP_ROUND: u32 = 1;
    pub const STROKE_CAP_SQUARE: u32 = 2;
    pub const STROKE_JOIN_MITER: u32 = 0;
    pub const STROKE_JOIN_BEVEL: u32 = 1;
    pub const STROKE_JOIN_ROUND: u32 = 2;
    pub const STACK_MODE_NONE: u32 = 0;
    pub const COLOR_SPACE_DEFAULT: u32 = 0;
    pub const SCROLL_DIRECTION_NONE: u32 = 0;
    pub const SCROLL_DIRECTION_HORIZONTAL: u32 = 1;
    pub const SCROLL_DIRECTION_VERTICAL: u32 = 2;
    pub const SCROLL_DIRECTION_BOTH: u32 = 3;
    pub const SCROLL_BEHAVIOR_SCROLLS: u32 = 0;
    pub const SCROLL_BEHAVIOR_FIXED: u32 = 1;
    pub const SCROLL_BEHAVIOR_STICKY: u32 = 2;
}

// ---------- colours & paints ----------

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rgba {
    pub r: f32,
    pub g: f32,
    pub b: f32,
    pub a: f32,
}

impl Rgba {
    pub const WHITE: Rgba = Rgba { r: 1.0, g: 1.0, b: 1.0, a: 1.0 };
    pub const BLACK: Rgba = Rgba { r: 0.0, g: 0.0, b: 0.0, a: 1.0 };

    pub const fn rgb(r: f32, g: f32, b: f32) -> Self {
        Self { r, g, b, a: 1.0 }
    }

    pub const fn rgba(r: f32, g: f32, b: f32, a: f32) -> Self {
        Self { r, g, b, a }
    }

    /// `#rgb`, `#rrggbb` or `#rrggbbaa`.
    pub fn hex(s: &str) -> Result<Self, Error> {
        let s = s.trim().trim_start_matches('#');
        let nib = |i: usize| -> Result<f32, Error> {
            u8::from_str_radix(&s[i..i + 1], 16)
                .map(|v| (v * 17) as f32 / 255.0)
                .map_err(|_| Error(format!("bad hex colour `{s}`")))
        };
        let byte = |i: usize| -> Result<f32, Error> {
            u8::from_str_radix(&s[i..i + 2], 16)
                .map(|v| v as f32 / 255.0)
                .map_err(|_| Error(format!("bad hex colour `{s}`")))
        };
        Ok(match s.len() {
            3 => Self::rgb(nib(0)?, nib(1)?, nib(2)?),
            6 => Self::rgb(byte(0)?, byte(2)?, byte(4)?),
            8 => Self::rgba(byte(0)?, byte(2)?, byte(4)?, byte(6)?),
            _ => return Err(Error(format!("colour `{s}` must be 3, 6 or 8 hex digits"))),
        })
    }

    pub fn to_paint(self) -> Value {
        Value::Object(
            Message::new()
                .with("type", Value::Enum(enum_values::PAINT_SOLID))
                .with("color", color_value(self))
                .with("opacity", Value::Float(self.a.clamp(0.0, 1.0)))
                .with("visible", Value::Bool(true))
                .with("blendMode", Value::Enum(enum_values::BLEND_NORMAL))
                .with("authoredColor", authored_color(self)),
        )
    }
}

fn color_value(c: Rgba) -> Value {
    // Figma SOLID paints keep color.a = 1 and carry alpha in paint.opacity and
    // authoredColor.c3. Setting color.a as well would multiply alpha twice.
    Value::Object(
        Message::new()
            .with("r", Value::Float(c.r))
            .with("g", Value::Float(c.g))
            .with("b", Value::Float(c.b))
            .with("a", Value::Float(1.0)),
    )
}

fn authored_color(c: Rgba) -> Value {
    Value::Object(
        Message::new()
            .with("space", Value::Enum(enum_values::COLOR_SPACE_DEFAULT))
            .with("c0", Value::Float(c.r))
            .with("c1", Value::Float(c.g))
            .with("c2", Value::Float(c.b))
            .with("c3", Value::Float(c.a)),
    )
}

// ---------- gradients & shadows ----------

/// One stop of a CSS `linear-gradient(...)`: colour plus position 0..=1 along
/// the gradient line.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct GradientStop {
    pub color: Rgba,
    pub position: f32,
}

/// CSS `linear-gradient(<angle>deg, ...)`. `angle_deg` follows CSS: 0 = to top,
/// 90 = to right, 180 = to bottom (the CSS default).
#[derive(Debug, Clone, PartialEq)]
pub struct LinearGradient {
    pub angle_deg: f32,
    pub stops: Vec<GradientStop>,
}

/// CSS `radial-gradient(...)`: centre and the ending shape's radii in CSS px,
/// both already resolved against the box size (explicit sizes, closest/farthest
/// side/corner keywords). A circle has `radii.0 == radii.1`.
#[derive(Debug, Clone, PartialEq)]
pub struct RadialGradient {
    pub center: (f32, f32),
    pub radii: (f32, f32),
    pub stops: Vec<GradientStop>,
}

/// CSS `conic-gradient(from <angle> at ..., ...)`. `from_deg` follows CSS:
/// 0 = up, positive angles turn clockwise. Stops sit at 0..1 of one turn.
#[derive(Debug, Clone, PartialEq)]
pub struct ConicGradient {
    pub center: (f32, f32),
    pub from_deg: f32,
    pub stops: Vec<GradientStop>,
}

/// How an image is fitted into the box it fills (CSS `background-size` /
/// `object-fit`), mapped onto Figma's `ImageScaleMode`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ImageScaleMode {
    /// `object-fit: fill` / `background-size: 100% 100%` — stretch, ignore ratio.
    Stretch,
    /// `contain` — whole image visible, letterboxed.
    Fit,
    /// `cover` — fill the box, crop overflow.
    Fill,
    /// `repeat` at the image's own pixel size.
    Tile,
}

impl ImageScaleMode {
    pub fn from_name(name: &str) -> Self {
        match name {
            "STRETCH" | "stretch" => Self::Stretch,
            "FIT" | "fit" | "contain" => Self::Fit,
            "TILE" | "tile" | "repeat" => Self::Tile,
            _ => Self::Fill,
        }
    }

    fn figma_value(self) -> u32 {
        match self {
            Self::Stretch => enum_values::IMAGE_SCALE_STRETCH,
            Self::Fit => enum_values::IMAGE_SCALE_FIT,
            Self::Fill => enum_values::IMAGE_SCALE_FILL,
            Self::Tile => enum_values::IMAGE_SCALE_TILE,
        }
    }
}

/// Prototype overflow of a FRAME (`scrollDirection`). `None` leaves the field
/// off the node, which is what Figma writes for a frame that does not scroll.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ScrollDirection {
    #[default]
    None,
    Horizontal,
    Vertical,
    Both,
}

impl ScrollDirection {
    pub fn from_name(name: &str) -> Self {
        match name.trim().to_ascii_lowercase().as_str() {
            "horizontal" => Self::Horizontal,
            "vertical" => Self::Vertical,
            "both" => Self::Both,
            _ => Self::None,
        }
    }

    fn figma_value(self) -> Option<u32> {
        match self {
            Self::None => None,
            Self::Horizontal => Some(enum_values::SCROLL_DIRECTION_HORIZONTAL),
            Self::Vertical => Some(enum_values::SCROLL_DIRECTION_VERTICAL),
            Self::Both => Some(enum_values::SCROLL_DIRECTION_BOTH),
        }
    }
}

/// How a layer behaves inside a scrolling frame (`scrollBehavior`). Only set
/// when it differs from the default `Scrolls`, like Figma itself does.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ScrollBehavior {
    #[default]
    Scrolls,
    /// `position: fixed` — stays on screen; must be among the trailing children
    /// of the scrolling frame.
    Fixed,
    /// `position: sticky` — sticks to the top of its direct parent frame.
    Sticky,
}

impl ScrollBehavior {
    pub fn from_name(name: &str) -> Self {
        match name.trim().to_ascii_lowercase().as_str() {
            "fixed" => Self::Fixed,
            "sticky" => Self::Sticky,
            _ => Self::Scrolls,
        }
    }

    fn figma_value(self) -> Option<u32> {
        match self {
            Self::Scrolls => None,
            Self::Fixed => Some(enum_values::SCROLL_BEHAVIOR_FIXED),
            Self::Sticky => Some(enum_values::SCROLL_BEHAVIOR_STICKY),
        }
    }
}

fn apply_scroll_behavior(node: &mut Message, behavior: ScrollBehavior) {
    if let Some(v) = behavior.figma_value() {
        node.set("scrollBehavior", Value::Enum(v));
    }
}

/// One bitmap layer: the bytes travel separately in `Message.blobs` (keyed by
/// the SHA-1 of the file, which is also the `Image.hash` Figma looks images up
/// by); the paint itself only carries the hash, intrinsic size and blob index
/// (`Image.dataBlob`).
#[derive(Debug, Clone, PartialEq)]
pub struct ImageFill {
    /// SHA-1 of the encoded image file (PNG/JPEG/WebP/GIF bytes).
    pub hash: [u8; 20],
    /// Intrinsic pixel size of the image (Figma's `originalImageWidth/Height`).
    pub width: u32,
    pub height: u32,
    pub scale_mode: ImageScaleMode,
}

/// One layer of CSS `background-image`, in CSS order (the first layer is the
/// topmost one, painted last in Figma's bottom-to-top `fillPaints`).
#[derive(Debug, Clone, PartialEq)]
pub enum BackgroundLayer {
    Linear(LinearGradient),
    Radial(RadialGradient),
    Conic(ConicGradient),
    Image(ImageFill),
}

/// CSS `border-style` values the converter can draw. Other styles (`double`,
/// `groove`, `ridge`, `inset`, `outset`) are skipped by the converter rather
/// than approximated.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BorderStyle {
    Solid,
    Dashed,
    Dotted,
}

impl BorderStyle {
    pub fn from_name(name: &str) -> Self {
        match name.trim().to_ascii_lowercase().as_str() {
            "dashed" => Self::Dashed,
            "dotted" => Self::Dotted,
            _ => Self::Solid,
        }
    }
}

/// CSS border of one box: a single colour (Figma's `strokePaints` paints every
/// side the same colour), a style, and a width per side in CSS order
/// (top, right, bottom, left). A side width of 0 means that side is absent.
///
/// Figma's `dashPattern` is expressed in pixels and shared by all sides:
/// - `dashed` -> `[3w, 2w]`, matching Chrome's measured 1-2px dashes (6 on /
///   4 off at 2px; Chrome's own pattern varies with width, CSS leaves it to
///   the browser);
/// - `dotted` -> `[0.01, 2w]` with a round cap, i.e. dots of diameter ~`w`
///   spaced `2w` apart (Chrome's measured 2px dots with 2px gaps at 2px).
///   The 0.01 dash (not 0) is deliberate: Figma Desktop draws `[0, 2w]` with a
///   round cap as a rounded dash `2w + w` long with period `4w` (measured).
/// For per-side widths the pattern uses the widest side.
#[derive(Debug, Clone, PartialEq)]
pub struct Border {
    pub color: Rgba,
    pub widths: [f32; 4],
    pub style: BorderStyle,
}

impl Border {
    pub fn uniform(color: Rgba, width: f32, style: BorderStyle) -> Self {
        Self {
            color,
            widths: [width; 4],
            style,
        }
    }

    fn max_width(&self) -> f32 {
        self.widths.iter().cloned().fold(0.0, f32::max)
    }

    pub fn has_any(&self) -> bool {
        self.widths.iter().any(|w| *w > 0.0)
    }

    fn is_uniform(&self) -> bool {
        let w = self.widths[0];
        self.widths.iter().all(|x| (x - w).abs() < 0.01)
    }
}

/// Write the stroke fields shared by FRAME and RECTANGLE-family nodes.
///
/// `keep_empty_stroke` is true for the ROUNDED_RECTANGLE/RECTANGLE templates:
/// their field set includes `strokePaints` and removing it made Figma's reader
/// trap, so an empty array is written instead (the template's grey border must
/// not leak onto our rectangles). FRAMEs were captured without stroke fields,
/// so they only get them when a border actually exists.
fn apply_stroke(node: &mut Message, border: Option<&Border>, keep_empty_stroke: bool) {
    let Some(b) = border.filter(|b| b.has_any()) else {
        if keep_empty_stroke {
            node.set("strokePaints", Value::Array(vec![]));
        }
        return;
    };
    node.set("strokePaints", Value::Array(vec![b.color.to_paint()]));
    node.set("strokeAlign", Value::Enum(enum_values::STROKE_ALIGN_INSIDE));
    let max_w = b.max_width();
    node.set("strokeWeight", Value::Float(max_w));
    match b.style {
        BorderStyle::Solid => {}
        BorderStyle::Dashed => {
            node.set(
                "dashPattern",
                Value::Array(vec![Value::Float(3.0 * max_w), Value::Float(2.0 * max_w)]),
            );
            node.set("strokeCap", Value::Enum(enum_values::STROKE_CAP_NONE));
        }
        BorderStyle::Dotted => {
            // A near-zero dash with a round cap renders as a dot. Measured in
            // Figma Desktop at 200%: `[0, 2w]` does NOT draw round dots - Figma
            // replaces the zero dash with the gap value and draws a rounded
            // dash `gap + w` long (period `2 * gap`, here 7.2px dashes with
            // 2.4px gaps). `[0.01, 2w]` keeps a period of `2w` (measured 4.83px
            // at w=2.4) and draws dots ~3.4 x 2.4px with 1.4px gaps.
            node.set(
                "dashPattern",
                Value::Array(vec![Value::Float(0.01), Value::Float(2.0 * max_w)]),
            );
            node.set("strokeCap", Value::Enum(enum_values::STROKE_CAP_ROUND));
        }
    }
    if !b.is_uniform() {
        let [top, right, bottom, left] = b.widths;
        node.set("borderStrokeWeightsIndependent", Value::Bool(true));
        node.set("borderTopWeight", Value::Float(top));
        node.set("borderRightWeight", Value::Float(right));
        node.set("borderBottomWeight", Value::Float(bottom));
        node.set("borderLeftWeight", Value::Float(left));
        if top <= 0.0 {
            node.set("borderTopHidden", Value::Bool(true));
        }
        if right <= 0.0 {
            node.set("borderRightHidden", Value::Bool(true));
        }
        if bottom <= 0.0 {
            node.set("borderBottomHidden", Value::Bool(true));
        }
        if left <= 0.0 {
            node.set("borderLeftHidden", Value::Bool(true));
        }
    }
}

/// One CSS `box-shadow` entry.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Shadow {
    pub offset_x: f32,
    pub offset_y: f32,
    pub blur: f32,
    pub spread: f32,
    pub color: Rgba,
    pub inset: bool,
}

/// Gradient stop colours carry their own alpha: a paint stop has no separate
/// opacity field (unlike `paint.opacity` on SOLID paints).
fn gradient_stop_color(c: Rgba) -> Value {
    Value::Object(
        Message::new()
            .with("r", Value::Float(c.r))
            .with("g", Value::Float(c.g))
            .with("b", Value::Float(c.b))
            .with("a", Value::Float(c.a.clamp(0.0, 1.0))),
    )
}

/// CSS gradient angle + box size -> Figma `Paint.transform`.
///
/// Figma's transform maps a point in normalized node space (x,y in 0..1 across
/// the node's width/height) into gradient space: u is the position along the
/// gradient line (0 = first stop, 1 = last stop) and v is the perpendicular
/// band coordinate. The identity transform therefore means u = x, a plain
/// left-to-right gradient, which is what real Figma captures carry for
/// horizontal gradients. Handle positions are the inverse image of u = 0 / 1.
///
/// CSS defines the gradient line through the box centre with direction
/// `(sin θ, -cos θ)` (0deg = to top, 90deg = to right, 180deg = to bottom) and
/// length `|W·dx| + |H·dy|`, so the corners project onto 0 and 1.
pub fn css_gradient_transform(width: f32, height: f32, angle_deg: f32) -> [f32; 6] {
    let w = width.max(1e-3);
    let h = height.max(1e-3);
    let a = angle_deg.to_radians();
    let dx = a.sin();
    let dy = -a.cos();
    let len = ((w * dx).abs() + (h * dy).abs()).max(1e-3);
    let ux = w * dx / len;
    let uy = h * dy / len;
    let u0 = 0.5 - (w * dx + h * dy) / (2.0 * len);
    // Perpendicular row, same length as the u row (a rotation+scale in
    // normalized space), anchored so the box centre maps to v = 0.5.
    let vx = -uy;
    let vy = ux;
    let v0 = 0.5 - (vx + vy) * 0.5;
    [ux, uy, u0, vx, vy, v0]
}

/// CSS radial centre/radii + box size -> Figma `Paint.transform`.
///
/// Figma's radial gradient lives in gradient space as a circle of radius 0.5
/// around (0.5, 0.5): stop 0 sits at the centre, stop 1 on that circle. The
/// matrix maps normalized node space (x, y in 0..1 across the node) onto
/// gradient space so the CSS ending ellipse (rx, ry around cx, cy) lands
/// exactly on that circle; the identity matrix is therefore the centred
/// ellipse touching all four sides (`rx = W/2`, `ry = H/2`), Figma's own
/// default radial.
pub fn css_radial_transform(
    width: f32,
    height: f32,
    cx: f32,
    cy: f32,
    rx: f32,
    ry: f32,
) -> [f32; 6] {
    let w = width.max(1e-3);
    let h = height.max(1e-3);
    let rx = rx.max(1e-3);
    let ry = ry.max(1e-3);
    let a = 0.5 * w / rx;
    let d = 0.5 * h / ry;
    let e = 0.5 - a * cx / w;
    let f = 0.5 - d * cy / h;
    [a, 0.0, e, 0.0, d, f]
}

/// CSS conic centre + `from` angle + box size -> Figma `Paint.transform`.
///
/// Figma's angular gradient (paint type `GRADIENT_ANGULAR`) lives in gradient
/// space around (0.5, 0.5) and sweeps clockwise from east (+x). Rotating the
/// pixel offset from the centre clockwise by `phi` makes the CSS `from` ray
/// (0 = up, clockwise) land on gradient angle 0: `phi = 90 - from`.
pub fn css_conic_transform(width: f32, height: f32, cx: f32, cy: f32, from_deg: f32) -> [f32; 6] {
    let w = width.max(1e-3);
    let h = height.max(1e-3);
    let phi = (90.0 - from_deg).to_radians();
    let (s, c) = phi.sin_cos();
    // g - (0.5, 0.5) = R(phi) * (p_px - centre_px), p_px = (w * x, h * y).
    let m00 = c * w;
    let m01 = -s * h;
    let m10 = s * w;
    let m11 = c * h;
    let m02 = 0.5 - m00 * cx / w - m01 * cy / h;
    let m12 = 0.5 - m10 * cx / w - m11 * cy / h;
    [m00, m01, m02, m10, m11, m12]
}

fn gradient_paint(paint_type: u32, m: [f32; 6], stops: &[GradientStop]) -> Value {
    let [m00, m01, m02, m10, m11, m12] = m;
    let transform = Value::Object(
        Message::new()
            .with("m00", Value::Float(m00))
            .with("m01", Value::Float(m01))
            .with("m02", Value::Float(m02))
            .with("m10", Value::Float(m10))
            .with("m11", Value::Float(m11))
            .with("m12", Value::Float(m12)),
    );
    let mut out_stops = Vec::with_capacity(stops.len());
    let mut authored_stops = Vec::with_capacity(stops.len());
    for s in stops {
        let pos = s.position.clamp(0.0, 1.0);
        out_stops.push(Value::Object(
            Message::new()
                .with("color", gradient_stop_color(s.color))
                .with("position", Value::Float(pos)),
        ));
        authored_stops.push(Value::Object(
            Message::new()
                .with("authoredColor", authored_color(s.color))
                .with("position", Value::Float(pos)),
        ));
    }
    Value::Object(
        Message::new()
            .with("type", Value::Enum(paint_type))
            .with("opacity", Value::Float(1.0))
            .with("visible", Value::Bool(true))
            .with("blendMode", Value::Enum(enum_values::BLEND_NORMAL))
            .with("stops", Value::Array(out_stops))
            .with("transform", transform)
            .with("stopsVar", Value::Array(vec![]))
            .with(
                "interpolationColorSpace",
                Value::Enum(enum_values::INTERPOLATION_COLOR_SPACE_DEFAULT),
            )
            .with(
                "interpolationHueMethod",
                Value::Enum(enum_values::INTERPOLATION_HUE_SHORTER),
            )
            .with("authoredStops", Value::Array(authored_stops)),
    )
}

fn linear_gradient_paint(width: f32, height: f32, g: &LinearGradient) -> Value {
    gradient_paint(
        enum_values::PAINT_GRADIENT_LINEAR,
        css_gradient_transform(width, height, g.angle_deg),
        &g.stops,
    )
}

fn radial_gradient_paint(width: f32, height: f32, g: &RadialGradient) -> Value {
    gradient_paint(
        enum_values::PAINT_GRADIENT_RADIAL,
        css_radial_transform(width, height, g.center.0, g.center.1, g.radii.0, g.radii.1),
        &g.stops,
    )
}

fn conic_gradient_paint(width: f32, height: f32, g: &ConicGradient) -> Value {
    gradient_paint(
        enum_values::PAINT_GRADIENT_ANGULAR,
        css_conic_transform(width, height, g.center.0, g.center.1, g.from_deg),
        &g.stops,
    )
}

/// Unlike SOLID paints, Figma carries effect alpha in `color.a` (there is no
/// `opacity` field on an effect); `authoredColor.c3` mirrors it.
fn effect_color(c: Rgba) -> Value {
    Value::Object(
        Message::new()
            .with("r", Value::Float(c.r))
            .with("g", Value::Float(c.g))
            .with("b", Value::Float(c.b))
            .with("a", Value::Float(c.a.clamp(0.0, 1.0))),
    )
}

fn shadow_effect(s: &Shadow) -> Value {
    let ty = if s.inset {
        enum_values::EFFECT_INNER_SHADOW
    } else {
        enum_values::EFFECT_DROP_SHADOW
    };
    Value::Object(
        Message::new()
            .with("type", Value::Enum(ty))
            .with("offset", vec2(s.offset_x, s.offset_y))
            .with("radius", Value::Float(s.blur.max(0.0)))
            .with("visible", Value::Bool(true))
            .with("blendMode", Value::Enum(enum_values::BLEND_NORMAL))
            .with("spread", Value::Float(s.spread))
            .with("showShadowBehindNode", Value::Bool(false))
            .with("color", effect_color(s.color))
            .with("authoredColor", authored_color(s.color)),
    )
}

fn identity_matrix() -> Value {
    Value::Object(
        Message::new()
            .with("m00", Value::Float(1.0))
            .with("m01", Value::Float(0.0))
            .with("m02", Value::Float(0.0))
            .with("m10", Value::Float(0.0))
            .with("m11", Value::Float(1.0))
            .with("m12", Value::Float(0.0)),
    )
}

fn hash_hex(hash: &[u8; 20]) -> String {
    let mut s = String::with_capacity(40);
    for b in hash {
        s.push_str(&format!("{b:02x}"));
    }
    s
}

/// Figma IMAGE paint. Image bytes never live in the paint: `image.dataBlob`
/// indexes `Message.blobs`, and `image.hash` is the SHA-1 of the image file.
/// A plugin-authored copy carries its own bytes this way, and Figma reads them
/// on paste (no server-side image store involved).
fn image_paint(fill: &ImageFill, blob_index: usize, name: &str) -> Value {
    let image = Message::new()
        .with(
            "hash",
            Value::Array(fill.hash.iter().map(|b| Value::Byte(*b)).collect()),
        )
        .with("name", Value::Str(name.to_string()))
        .with("dataBlob", Value::Uint(blob_index as u32));
    Value::Object(
        Message::new()
            .with("type", Value::Enum(enum_values::PAINT_IMAGE))
            .with("opacity", Value::Float(1.0))
            .with("visible", Value::Bool(true))
            .with("blendMode", Value::Enum(enum_values::BLEND_NORMAL))
            .with("image", Value::Object(image.clone()))
            .with("imageThumbnail", Value::Object(image))
            .with("imageScaleMode", Value::Enum(fill.scale_mode.figma_value()))
            .with("scale", Value::Float(1.0))
            .with("rotation", Value::Float(0.0))
            .with("transform", identity_matrix())
            .with("originalImageWidth", Value::Uint(fill.width))
            .with("originalImageHeight", Value::Uint(fill.height)),
    )
}

// ---------- guid helpers ----------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Guid {
    pub session: u32,
    pub local: u32,
}

impl Guid {
    pub const DOCUMENT: Guid = Guid { session: 0, local: 0 };
    pub const CANVAS: Guid = Guid { session: 0, local: 1 };

    pub fn value(self) -> Value {
        Value::Object(
            Message::new()
                .with("sessionID", Value::Uint(self.session))
                .with("localID", Value::Uint(self.local)),
        )
    }

    pub fn selected_node_data(self, _page_id: u64) -> String {
        format!("{}:{}|4|0|0", self.session, self.local)
    }
}

fn parent_index(parent: Guid, position: &str) -> Value {
    Value::Object(
        Message::new()
            .with("guid", parent.value())
            .with("position", Value::Str(position.into())),
    )
}

/// Sibling order key. Figma compares `parentIndex.position` strings
/// lexicographically over the printable range `!`..`~` (94 digits, base 94).
/// Every sibling gets its own ascending key: Figma Desktop keeps distinct keys
/// on paste, but when all siblings share `!` it re-indexes them and moves the
/// first child to the top of the stack, which also made fixed children
/// (`scrollBehavior: fixed`) fall out of the trailing slots and revert to
/// scroll. Width is chosen per parent so all its keys have equal length.
fn position_key(index: usize, count: usize) -> String {
    let mut width = 1usize;
    let mut cap = 94usize;
    while count > cap {
        width += 1;
        cap = cap.saturating_mul(94);
    }
    let mut v = index;
    let mut chars = vec![b'!'; width];
    for slot in chars.iter_mut().rev() {
        *slot = b'!' + (v % 94) as u8;
        v /= 94;
    }
    String::from_utf8(chars).expect("ascii")
}

fn at(x: f32, y: f32) -> Value {
    Value::Object(
        Message::new()
            .with("m00", Value::Float(1.0))
            .with("m01", Value::Float(0.0))
            .with("m02", Value::Float(x))
            .with("m10", Value::Float(0.0))
            .with("m11", Value::Float(1.0))
            .with("m12", Value::Float(y)),
    )
}

pub(crate) fn vec2(x: f32, y: f32) -> Value {
    Value::Object(
        Message::new()
            .with("x", Value::Float(x))
            .with("y", Value::Float(y)),
    )
}

// ---------- templates loaded from fixtures ----------

/// Raw node templates from a real Figma capture, decoded once and cloned per node.
pub struct Templates {
    pub version: u32,
    pub schema_chunk: Vec<u8>,
    pub(crate) nodes: Vec<Message>,
    pub base: Message,
}

impl Templates {
    /// Load from the two fixture files baked into the crate.
    pub fn bundled() -> Result<Self, Error> {
        Self::from_bytes(
            include_bytes!("../../../../fixtures/template/schema.chunk"),
            include_bytes!("../../../../fixtures/template/template.msg"),
        )
    }

    pub fn from_bytes(schema_chunk: &[u8], template_msg: &[u8]) -> Result<Self, Error> {
        let schema = crate::kiwi::schema::Schema::decode(&crate::kiwi::media::inflate_raw(
            schema_chunk,
        )?)?;
        let codec = Codec::new(&schema);
        let base = codec.decode_by_name("Message", template_msg)?;
        let nodes = base
            .array("nodeChanges")
            .ok_or_else(|| Error("template message has no nodeChanges".into()))?
            .iter()
            .filter_map(|v| v.as_message().cloned())
            .collect();
        Ok(Self {
            version: 110,
            schema_chunk: schema_chunk.to_vec(),
            nodes,
            base,
        })
    }

    pub fn node(&self, ty: &str) -> Result<Message, Error> {
        let want = node_type_value(ty)?;
        self.nodes
            .iter()
            .find(|n| n.get("type") == Some(&want))
            .cloned()
            .ok_or_else(|| Error(format!("no template for node type {ty}")))
    }

    pub fn node_named(&self, ty: &str, name: &str) -> Result<Message, Error> {
        let want = node_type_value(ty)?;
        self.nodes
            .iter()
            .find(|n| n.get("type") == Some(&want) && n.text("name") == Some(name))
            .cloned()
            .ok_or_else(|| Error(format!("no template for {ty} named {name}")))
    }
}

/// `NodeChange.type` is an enum, not a string; this maps the schema names we
/// need to their wire values (schema v110).
pub fn node_type_value(ty: &str) -> Result<Value, Error> {
    const NODE_TYPES: [&str; 14] = [
        "NONE",
        "DOCUMENT",
        "CANVAS",
        "GROUP",
        "FRAME",
        "BOOLEAN_OPERATION",
        "VECTOR",
        "STAR",
        "LINE",
        "ELLIPSE",
        "RECTANGLE",
        "REGULAR_POLYGON",
        "ROUNDED_RECTANGLE",
        "TEXT",
    ];
    let idx = NODE_TYPES
        .iter()
        .position(|t| *t == ty)
        .ok_or_else(|| Error(format!("unknown node type `{ty}`")))?;
    Ok(Value::Enum(idx as u32))
}

// ---------- scene description ----------

#[derive(Debug, Clone)]
pub enum Element {
    Frame(Frame),
    Rect(Rect),
    Text(text::TextSpec),
    Vector(VectorSpec),
}

/// A `VECTOR` node: an icon path in node-local pixels. `network` supplies
/// vertices/segments/regions; `size` is the node box the coordinates live in.
#[derive(Debug, Clone)]
pub struct VectorSpec {
    pub name: String,
    pub size: (f32, f32),
    pub position: (f32, f32),
    pub network: VectorNetwork,
    pub fill: Option<Rgba>,
    /// Stroke paint; `None` leaves `strokePaints` empty (no stroke).
    pub stroke: Option<Rgba>,
    pub stroke_width: f32,
    pub stroke_align: u32,
    pub stroke_cap: u32,
    pub stroke_join: u32,
    pub miter_limit: f32,
    pub dash_pattern: Vec<f32>,
    pub opacity: f32,
    pub scroll_behavior: ScrollBehavior,
}

#[derive(Debug, Clone)]
pub struct Frame {
    pub name: String,
    pub size: (f32, f32),
    pub position: (f32, f32),
    pub fill: Option<Rgba>,
    /// CSS `background-image` layers in CSS order (first = topmost), painted
    /// over the solid fill.
    pub backgrounds: Vec<BackgroundLayer>,
    /// CSS `box-shadow` layers, in source order.
    pub shadows: Vec<Shadow>,
    /// Corner radius in pixels; 0 leaves the field off the node.
    pub radius: f32,
    /// CSS border (uniform or per-side, solid/dashed/dotted); None leaves
    /// strokePaints off a FRAME.
    pub stroke: Option<Border>,
    /// Node opacity 0..=1 (CSS `opacity`); only set when below 1.
    pub opacity: f32,
    /// Prototype overflow direction; `None` leaves `scrollDirection` off.
    pub scroll: ScrollDirection,
    /// Clip content (Figma's `frameMaskDisabled = false`); only set when true.
    pub clip: bool,
    /// Position inside a scrolling frame (fixed / sticky / scrolls).
    pub scroll_behavior: ScrollBehavior,
    pub children: Vec<Element>,
}

#[derive(Debug, Clone)]
pub struct Rect {
    pub name: String,
    pub size: (f32, f32),
    pub position: (f32, f32),
    pub fill: Option<Rgba>,
    pub backgrounds: Vec<BackgroundLayer>,
    pub shadows: Vec<Shadow>,
    pub radius: f32,
    pub stroke: Option<Border>,
    pub opacity: f32,
    pub scroll_behavior: ScrollBehavior,
}

#[derive(Debug, Clone)]
pub struct Scene {
    pub name: String,
    pub elements: Vec<Element>,
}

// ---------- building ----------

pub struct Builder {
    templates: Templates,
    session_id: u32,
    next_local: u32,
    /// Blob payloads collected across the whole message (indexes are global).
    pub blobs: Vec<Vec<u8>>,
    /// Raw image bytes keyed by lowercase SHA-1 hex, supplied by the caller.
    images: HashMap<String, Vec<u8>>,
    /// Blob index already assigned to each image hash (one blob per image,
    /// shared by every paint that uses it).
    image_blobs: HashMap<String, usize>,
}

impl Builder {
    pub fn new(templates: Templates) -> Self {
        // A fresh session id keeps our guids from colliding with anything the
        // user already has on the canvas.
        let session_id = 9_000_000 + (crate::fresh::next() % 900_000) as u32;
        Self {
            templates,
            session_id,
            next_local: 1,
            blobs: Vec::new(),
            images: HashMap::new(),
            image_blobs: HashMap::new(),
        }
    }

    /// Register image bytes under their lowercase SHA-1 hex. Image layers whose
    /// hash is not registered here are dropped instead of emitting a paint
    /// Figma could not resolve.
    pub fn with_images(mut self, images: Vec<(String, Vec<u8>)>) -> Self {
        for (hash, bytes) in images {
            self.images.entry(hash.to_ascii_lowercase()).or_insert(bytes);
        }
        self
    }

    /// Blob index for an image, appending its bytes to `blobs` on first use.
    fn image_blob_index(&mut self, hash: &[u8; 20]) -> Option<(usize, String)> {
        let hex = hash_hex(hash);
        if let Some(&index) = self.image_blobs.get(&hex) {
            return Some((index, hex));
        }
        let bytes = self.images.get(&hex)?.clone();
        let index = self.blobs.len();
        self.blobs.push(bytes);
        self.image_blobs.insert(hex.clone(), index);
        Some((index, hex))
    }

    /// CSS paints the solid `background-color` below `background-image`, so the
    /// solid fill comes first and the background layers follow bottom-to-top
    /// (CSS lists layers top-first, Figma paints bottom-first).
    fn fill_paints(
        &mut self,
        fill: Option<Rgba>,
        backgrounds: &[BackgroundLayer],
        size: (f32, f32),
    ) -> Value {
        let mut paints = Vec::new();
        if let Some(c) = fill {
            paints.push(c.to_paint());
        }
        for layer in backgrounds.iter().rev() {
            match layer {
                BackgroundLayer::Linear(g) => {
                    if g.stops.len() >= 2 {
                        paints.push(linear_gradient_paint(size.0, size.1, g));
                    }
                }
                BackgroundLayer::Radial(g) => {
                    if g.stops.len() >= 2 {
                        paints.push(radial_gradient_paint(size.0, size.1, g));
                    }
                }
                BackgroundLayer::Conic(g) => {
                    if g.stops.len() >= 2 {
                        paints.push(conic_gradient_paint(size.0, size.1, g));
                    }
                }
                BackgroundLayer::Image(img) => {
                    if let Some((index, hex)) = self.image_blob_index(&img.hash) {
                        paints.push(image_paint(img, index, &hex));
                    }
                }
            }
        }
        Value::Array(paints)
    }

    /// Force a specific session id for authored guids.
    pub fn with_session(mut self, session_id: u32) -> Self {
        self.session_id = session_id;
        self
    }

    /// Start localIDs at `base` instead of 1. Handy to stay clear of ids the
    /// user's file may already use in that session.
    pub fn with_local_base(mut self, base: u32) -> Self {
        self.next_local = base;
        self
    }

    pub fn session_id(&self) -> u32 {
        self.session_id
    }

    fn guid(&mut self) -> Guid {
        let g = Guid {
            session: self.session_id,
            local: self.next_local,
        };
        self.next_local += 1;
        g
    }

    /// Build nodeChanges for a scene. Returns (nodes, root guid).
    pub fn build(&mut self, scene: &Scene) -> Result<(Vec<Message>, Guid), Error> {
        let mut doc = self.templates.node("DOCUMENT")?;
        doc.set("guid", Guid::DOCUMENT.value());

        let mut canvas = self.templates.node("CANVAS")?;
        canvas.set("guid", Guid::CANVAS.value());
        canvas.set("parentIndex", parent_index(Guid::DOCUMENT, "!"));
        canvas.set("name", Value::Str("Page 1".into()));

        let mut nodes = vec![doc, canvas];
        let mut root: Option<Guid> = None;

        for (index, element) in scene.elements.iter().enumerate() {
            let key = position_key(index, scene.elements.len());
            let guid = self.emit(element, Guid::CANVAS, &key, &mut nodes)?;
            root.get_or_insert(guid);
        }

        let root = root.ok_or_else(|| Error("scene has no elements".into()))?;
        Ok((nodes, root))
    }

    fn emit(
        &mut self,
        element: &Element,
        parent: Guid,
        position: &str,
        nodes: &mut Vec<Message>,
    ) -> Result<Guid, Error> {
        match element {
            Element::Frame(frame) => self.emit_frame(frame, parent, position, nodes),
            Element::Rect(rect) => self.emit_rect(rect, parent, position, nodes),
            Element::Text(spec) => self.emit_text(spec, parent, position, nodes),
            Element::Vector(spec) => self.emit_vector(spec, parent, position, nodes),
        }
    }

    fn emit_vector(
        &mut self,
        spec: &VectorSpec,
        parent: Guid,
        position: &str,
        nodes: &mut Vec<Message>,
    ) -> Result<Guid, Error> {
        spec.network.validate()?;
        let blob_index = self.blobs.len();
        self.blobs.push(spec.network.encode());
        let guid = self.guid();
        let mut node = self.templates.node("VECTOR")?;
        node.set("guid", guid.value());
        node.set("parentIndex", parent_index(parent, position));
        node.set("name", Value::Str(spec.name.clone()));
        node.set("size", vec2(spec.size.0, spec.size.1));
        node.set("transform", at(spec.position.0, spec.position.1));
        node.set(
            "fillPaints",
            Value::Array(spec.fill.map(|c| c.to_paint()).into_iter().collect()),
        );
        let has_stroke = spec.stroke.is_some() && spec.stroke_width > 0.0;
        if has_stroke {
            node.set(
                "strokePaints",
                Value::Array(vec![spec.stroke.unwrap().to_paint()]),
            );
            node.set("strokeWeight", Value::Float(spec.stroke_width));
            node.set("strokeAlign", Value::Enum(spec.stroke_align));
            node.set("strokeCap", Value::Enum(spec.stroke_cap));
            node.set("strokeJoin", Value::Enum(spec.stroke_join));
            node.set("miterLimit", Value::Float(spec.miter_limit.max(1.0)));
            if !spec.dash_pattern.is_empty() {
                node.set(
                    "dashPattern",
                    Value::Array(spec.dash_pattern.iter().map(|d| Value::Float(*d)).collect()),
                );
            }
        } else {
            node.set("strokePaints", Value::Array(vec![]));
            node.set("strokeWeight", Value::Float(0.0));
        }
        if spec.opacity < 1.0 {
            node.set("opacity", Value::Float(spec.opacity.clamp(0.0, 1.0)));
        }
        apply_scroll_behavior(&mut node, spec.scroll_behavior);
        node.set(
            "vectorData",
            Value::Object(
                Message::new()
                    .with("vectorNetworkBlob", Value::Uint(blob_index as u32))
                    .with("normalizedSize", vec2(0.0, 0.0)),
            ),
        );
        nodes.push(node);
        Ok(guid)
    }

    fn emit_frame(
        &mut self,
        frame: &Frame,
        parent: Guid,
        position: &str,
        nodes: &mut Vec<Message>,
    ) -> Result<Guid, Error> {
        let guid = self.guid();
        let mut node = self.templates.node("FRAME")?;
        node.set("guid", guid.value());
        node.set("parentIndex", parent_index(parent, position));
        node.set("name", Value::Str(frame.name.clone()));
        node.set("size", vec2(frame.size.0, frame.size.1));
        node.set("transform", at(frame.position.0, frame.position.1));
        let paints = self.fill_paints(frame.fill, &frame.backgrounds, frame.size);
        node.set("fillPaints", paints);
        node.set("stackMode", Value::Enum(enum_values::STACK_MODE_NONE));
        // The FRAME template was captured without cornerRadius, so only add it
        // when the box is actually rounded (badges, buttons, cards).
        if frame.radius > 0.0 {
            node.set("cornerRadius", Value::Float(frame.radius));
        }
        // The FRAME template has no strokePaints, so only add stroke fields when
        // there is an actual border to draw.
        apply_stroke(&mut node, frame.stroke.as_ref(), false);
        if frame.opacity < 1.0 {
            node.set("opacity", Value::Float(frame.opacity.clamp(0.0, 1.0)));
        }
        // The FRAME template has no effects field; add it only when the box
        // actually carries a shadow.
        if !frame.shadows.is_empty() {
            node.set(
                "effects",
                Value::Array(frame.shadows.iter().map(shadow_effect).collect()),
            );
        }
        // The FRAME template was captured with `frameMaskDisabled = true`
        // (Clip content off); prototype scrolling needs it on. The template has
        // no scroll fields, so they are only added when they differ from the
        // default (no scrolling, scrolls with parent).
        if frame.clip {
            node.set("frameMaskDisabled", Value::Bool(false));
        }
        if let Some(dir) = frame.scroll.figma_value() {
            node.set("scrollDirection", Value::Enum(dir));
        }
        apply_scroll_behavior(&mut node, frame.scroll_behavior);
        nodes.push(node);

        for (index, child) in frame.children.iter().enumerate() {
            let key = position_key(index, frame.children.len());
            self.emit(child, guid, &key, nodes)?;
        }
        Ok(guid)
    }

    fn emit_rect(
        &mut self,
        rect: &Rect,
        parent: Guid,
        position: &str,
        nodes: &mut Vec<Message>,
    ) -> Result<Guid, Error> {
        let guid = self.guid();
        let ty = if rect.radius > 0.0 {
            "ROUNDED_RECTANGLE"
        } else {
            "RECTANGLE"
        };
        let mut node = match self.templates.node(ty) {
            Ok(n) => n,
            // A plain RECTANGLE template may not exist in the capture; fall back.
            Err(_) => self.templates.node("ROUNDED_RECTANGLE")?,
        };
        node.set("guid", guid.value());
        node.set("parentIndex", parent_index(parent, position));
        node.set("name", Value::Str(rect.name.clone()));
        node.set("size", vec2(rect.size.0, rect.size.1));
        node.set("transform", at(rect.position.0, rect.position.1));
        if rect.radius > 0.0 {
            node.set("cornerRadius", Value::Float(rect.radius));
        } else {
            node.remove("cornerRadius");
        }
        let paints = self.fill_paints(rect.fill, &rect.backgrounds, rect.size);
        node.set("fillPaints", paints);
        // Keep strokePaints and effects from the template's field set: removing
        // them made Figma's reader trap. But the template's VALUES are a grey
        // border and a drop shadow, which must not leak onto every rectangle.
        // Empty arrays mean "no stroke, no effect" and keep the field present.
        apply_stroke(&mut node, rect.stroke.as_ref(), true);
        node.set(
            "effects",
            Value::Array(rect.shadows.iter().map(shadow_effect).collect()),
        );
        if rect.opacity < 1.0 {
            node.set("opacity", Value::Float(rect.opacity.clamp(0.0, 1.0)));
        }
        apply_scroll_behavior(&mut node, rect.scroll_behavior);
        nodes.push(node);
        Ok(guid)
    }

    fn emit_text(
        &mut self,
        spec: &text::TextSpec,
        parent: Guid,
        position: &str,
        nodes: &mut Vec<Message>,
    ) -> Result<Guid, Error> {
        let layout = text::layout(spec, &mut self.blobs)?;
        let guid = self.guid();
        let mut node = self.templates.node("TEXT")?;
        node.set("guid", guid.value());
        node.set("parentIndex", parent_index(parent, position));
        node.set("name", Value::Str(spec.characters.clone()));
        node.set("size", vec2(layout.width, layout.height));
        node.set("transform", at(spec.position.0, spec.position.1));
        node.set("fontSize", Value::Float(spec.size));
        node.set(
            "lineHeight",
            Value::Object(
                Message::new()
                    .with("value", Value::Float(layout.line_height))
                    .with("units", Value::Enum(enum_values::LINE_HEIGHT_PIXELS)),
            ),
        );
        node.set("fontName", layout.font_name.clone());
        node.set(
            "textAlignHorizontal",
            Value::Enum(match spec.align {
                text::TextAlign::Left => enum_values::TEXT_ALIGN_LEFT,
                text::TextAlign::Center => enum_values::TEXT_ALIGN_CENTER,
                text::TextAlign::Right => enum_values::TEXT_ALIGN_RIGHT,
            }),
        );
        node.set("textAlignVertical", Value::Enum(enum_values::TEXT_ALIGN_TOP));
        node.set("textAutoResize", Value::Enum(enum_values::TEXT_AUTORESIZE_NONE));
        node.set("fillPaints", Value::Array(vec![spec.color.to_paint()]));
        // The capture template node carries its own tracking/decoration values;
        // always write letter spacing so a fresh text node never inherits them.
        node.set(
            "letterSpacing",
            Value::Object(
                Message::new()
                    .with("value", Value::Float(spec.letter_spacing))
                    .with("units", Value::Enum(enum_values::LINE_HEIGHT_PIXELS)),
            ),
        );
        if spec.underline || spec.strikethrough {
            let decoration = if spec.underline {
                enum_values::TEXT_DECORATION_UNDERLINE
            } else {
                enum_values::TEXT_DECORATION_STRIKETHROUGH
            };
            node.set("textDecoration", Value::Enum(decoration));
        }
        if spec.opacity < 1.0 {
            node.set("opacity", Value::Float(spec.opacity.clamp(0.0, 1.0)));
        }
        apply_scroll_behavior(&mut node, spec.scroll_behavior);
        node.set("textData", layout.text_data);
        node.set("derivedTextData", layout.derived);
        nodes.push(node);
        Ok(guid)
    }
}

/// Load a TrueType font from disk (or any reader) into the public type.
pub fn load_font(bytes: Vec<u8>) -> Result<TrueType, Error> {
    TrueType::parse(bytes)
}

pub use blob::encode_glyph;
