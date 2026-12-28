//! Scene model → Figma `nodeChanges`.
//!
//! Attribute templates come from a real Figma capture (`fixtures/template`), so
//! every clone carries the exact field set Figma expects. We only override what
//! we author: guid, name, size, transform, paints and text layout data.

use crate::font::blob;
use crate::font::TrueType;
use crate::kiwi::{Codec, Message, Value};
use crate::Error;

pub mod paste;
pub mod text;

// ---------- enums we reference (values read out of schema v110) ----------

pub mod enum_values {
    pub const PAINT_SOLID: u32 = 0;
    pub const BLEND_NORMAL: u32 = 1;
    pub const NODE_PHASE_CREATED: u32 = 0;
    pub const TEXT_ALIGN_LEFT: u32 = 0;
    pub const TEXT_ALIGN_CENTER: u32 = 1;
    pub const TEXT_ALIGN_RIGHT: u32 = 2;
    pub const TEXT_ALIGN_TOP: u32 = 0;
    pub const TEXT_AUTORESIZE_NONE: u32 = 0;
    pub const LINE_HEIGHT_PIXELS: u32 = 1;
    pub const STROKE_ALIGN_INSIDE: u32 = 1;
    pub const STROKE_ALIGN_CENTER: u32 = 0;
    pub const STROKE_JOIN_MITER: u32 = 0;
    pub const STACK_MODE_NONE: u32 = 0;
    pub const COLOR_SPACE_DEFAULT: u32 = 0;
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

fn parent_index(parent: Guid) -> Value {
    Value::Object(
        Message::new()
            .with("guid", parent.value())
            .with("position", Value::Str("!".into())),
    )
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
}

#[derive(Debug, Clone)]
pub struct Frame {
    pub name: String,
    pub size: (f32, f32),
    pub position: (f32, f32),
    pub fill: Option<Rgba>,
    /// Corner radius in pixels; 0 leaves the field off the node.
    pub radius: f32,
    /// Uniform border colour; None leaves strokePaints off a FRAME.
    pub stroke: Option<Rgba>,
    pub stroke_width: f32,
    /// Node opacity 0..=1 (CSS `opacity`); only set when below 1.
    pub opacity: f32,
    pub children: Vec<Element>,
}

#[derive(Debug, Clone)]
pub struct Rect {
    pub name: String,
    pub size: (f32, f32),
    pub position: (f32, f32),
    pub fill: Option<Rgba>,
    pub radius: f32,
    pub stroke: Option<Rgba>,
    pub stroke_width: f32,
    pub opacity: f32,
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
        }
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
        canvas.set("parentIndex", parent_index(Guid::DOCUMENT));
        canvas.set("name", Value::Str("Page 1".into()));

        let mut nodes = vec![doc, canvas];
        let mut root: Option<Guid> = None;

        for element in &scene.elements {
            let guid = self.emit(element, Guid::CANVAS, &mut nodes)?;
            root.get_or_insert(guid);
        }

        let root = root.ok_or_else(|| Error("scene has no elements".into()))?;
        Ok((nodes, root))
    }

    fn emit(
        &mut self,
        element: &Element,
        parent: Guid,
        nodes: &mut Vec<Message>,
    ) -> Result<Guid, Error> {
        match element {
            Element::Frame(frame) => self.emit_frame(frame, parent, nodes),
            Element::Rect(rect) => self.emit_rect(rect, parent, nodes),
            Element::Text(spec) => self.emit_text(spec, parent, nodes),
        }
    }

    fn emit_frame(
        &mut self,
        frame: &Frame,
        parent: Guid,
        nodes: &mut Vec<Message>,
    ) -> Result<Guid, Error> {
        let guid = self.guid();
        let mut node = self.templates.node("FRAME")?;
        node.set("guid", guid.value());
        node.set("parentIndex", parent_index(parent));
        node.set("name", Value::Str(frame.name.clone()));
        node.set("size", vec2(frame.size.0, frame.size.1));
        node.set("transform", at(frame.position.0, frame.position.1));
        node.set("fillPaints", match frame.fill {
            Some(c) => Value::Array(vec![c.to_paint()]),
            None => Value::Array(vec![]),
        });
        node.set("stackMode", Value::Enum(enum_values::STACK_MODE_NONE));
        // The FRAME template was captured without cornerRadius, so only add it
        // when the box is actually rounded (badges, buttons, cards).
        if frame.radius > 0.0 {
            node.set("cornerRadius", Value::Float(frame.radius));
        }
        // The FRAME template has no strokePaints, so only add it when there is
        // an actual border to draw.
        if let Some(sc) = frame.stroke {
            if frame.stroke_width > 0.0 {
                node.set("strokePaints", Value::Array(vec![sc.to_paint()]));
                node.set("strokeWeight", Value::Float(frame.stroke_width));
                node.set("strokeAlign", Value::Enum(enum_values::STROKE_ALIGN_INSIDE));
            }
        }
        if frame.opacity < 1.0 {
            node.set("opacity", Value::Float(frame.opacity.clamp(0.0, 1.0)));
        }
        nodes.push(node);

        for child in &frame.children {
            self.emit(child, guid, nodes)?;
        }
        Ok(guid)
    }

    fn emit_rect(
        &mut self,
        rect: &Rect,
        parent: Guid,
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
        node.set("parentIndex", parent_index(parent));
        node.set("name", Value::Str(rect.name.clone()));
        node.set("size", vec2(rect.size.0, rect.size.1));
        node.set("transform", at(rect.position.0, rect.position.1));
        if rect.radius > 0.0 {
            node.set("cornerRadius", Value::Float(rect.radius));
        } else {
            node.remove("cornerRadius");
        }
        node.set("fillPaints", match rect.fill {
            Some(c) => Value::Array(vec![c.to_paint()]),
            None => Value::Array(vec![]),
        });
        // Keep strokePaints and effects from the template's field set: removing
        // them made Figma's reader trap. But the template's VALUES are a grey
        // border and a drop shadow, which must not leak onto every rectangle.
        // Empty arrays mean "no stroke, no effect" and keep the field present.
        node.set(
            "strokePaints",
            match rect.stroke {
                Some(c) if rect.stroke_width > 0.0 => Value::Array(vec![c.to_paint()]),
                _ => Value::Array(vec![]),
            },
        );
        if rect.stroke.is_some() && rect.stroke_width > 0.0 {
            node.set("strokeWeight", Value::Float(rect.stroke_width));
        }
        node.set("effects", Value::Array(vec![]));
        if rect.opacity < 1.0 {
            node.set("opacity", Value::Float(rect.opacity.clamp(0.0, 1.0)));
        }
        nodes.push(node);
        Ok(guid)
    }

    fn emit_text(
        &mut self,
        spec: &text::TextSpec,
        parent: Guid,
        nodes: &mut Vec<Message>,
    ) -> Result<Guid, Error> {
        let layout = text::layout(spec, &mut self.blobs)?;
        let guid = self.guid();
        let mut node = self.templates.node("TEXT")?;
        node.set("guid", guid.value());
        node.set("parentIndex", parent_index(parent));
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
        if spec.opacity < 1.0 {
            node.set("opacity", Value::Float(spec.opacity.clamp(0.0, 1.0)));
        }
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
