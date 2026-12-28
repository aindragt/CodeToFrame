//! Text layout: one line of real-font glyphs → `derivedTextData`.
//!
//! Figma does not lay text out on paste — it renders whatever `derivedTextData`
//! says. So we compute every glyph position, advance and baseline ourselves,
//! and ship the outlines as blobs.

use crate::font::{blob, TrueType};
use crate::kiwi::{Message, Value};
use crate::scene::Rgba;
use crate::Error;

#[derive(Debug, Clone)]
pub struct TextSpec {
    pub characters: String,
    pub position: (f32, f32),
    pub size: f32,
    pub color: Rgba,
    /// Line height multiple; 1.25 is the convention used in testing.
    pub line_height_multiple: f32,
    /// Which face to resolve when the caller passes a family name.
    pub font: FontSource,
}

#[derive(Debug, Clone)]
pub enum FontSource {
    /// Bytes of a TrueType font; loaded on demand.
    TrueTypeBytes(std::sync::Arc<Vec<u8>>),
}

impl TextSpec {
    pub fn new(characters: impl Into<String>, font_bytes: std::sync::Arc<Vec<u8>>) -> Self {
        Self {
            characters: characters.into(),
            position: (0.0, 0.0),
            size: 16.0,
            color: Rgba::BLACK,
            line_height_multiple: 1.25,
            font: FontSource::TrueTypeBytes(font_bytes),
        }
    }

    pub fn at(mut self, x: f32, y: f32) -> Self {
        self.position = (x, y);
        self
    }

    pub fn size(mut self, size: f32) -> Self {
        self.size = size;
        self
    }

    pub fn color(mut self, color: Rgba) -> Self {
        self.color = color;
        self
    }

    pub fn line_height(mut self, multiple: f32) -> Self {
        self.line_height_multiple = multiple;
        self
    }
}

pub struct Layout {
    pub width: f32,
    pub height: f32,
    pub line_height: f32,
    pub font_name: Value,
    pub text_data: Value,
    pub derived: Value,
}

/// Lay out one line of text and append its glyph blobs to the shared pool.
pub fn layout(spec: &TextSpec, blobs: &mut Vec<Vec<u8>>) -> Result<Layout, Error> {
    let FontSource::TrueTypeBytes(bytes) = &spec.font;
    let font = TrueType::parse((**bytes).clone())?;
    let upm = font.units_per_em as f32;

    let family = font.family_name().unwrap_or_else(|| "Inter".to_string());
    let style = font
        .subfamily_name()
        .map(|s| simplify_style(&s))
        .unwrap_or_else(|| "Regular".to_string());
    let weight = weight_of_style(&style);

    let line_height = spec.size * spec.line_height_multiple;
    let ascent = (font.ascender as f32 / upm) * spec.size;
    let descent = (-font.descender as f32 / upm) * spec.size;
    let baseline_y = (line_height - (ascent + descent)) / 2.0 + ascent;

    let mut glyphs = Vec::new();
    let mut logical = Vec::new();
    let mut missing: Vec<char> = Vec::new();
    let mut pen_x = 0.0f32;
    let mut prev_gid: Option<u16> = None;

    for (i, ch) in spec.characters.chars().enumerate() {
        let Some(gid) = font.glyph_for_char(ch) else {
            missing.push(ch);
            logical.push(pen_x);
            prev_gid = None;
            continue;
        };

        // Kerning shifts a pair closer or further apart; it does not change either
        // glyph's own advance. Apply it before placing this glyph so the outline,
        // its reported position and the pen all agree.
        if let Some(prev) = prev_gid {
            if let Some(k) = font.kern(prev, gid) {
                pen_x += (k as f32 / upm) * spec.size;
            }
        }

        let advance_em = font.advance_width(gid) / upm;

        if ch != ' ' && !ch.is_whitespace() {
            let contours = font.glyph_contours(gid)?;
            if !contours.is_empty() {
                let bytes = blob::encode_glyph(&contours, upm);
                blobs.push(bytes);
                glyphs.push(
                    Message::new()
                        .with("commandsBlob", Value::Uint((blobs.len() - 1) as u32))
                        .with("position", crate::scene::vec2(pen_x, baseline_y))
                        .with("fontSize", Value::Float(spec.size))
                        .with("firstCharacter", Value::Uint(i as u32))
                        .with("advance", Value::Float(advance_em))
                        .with("rotation", Value::Float(0.0)),
                );
            }
        }

        logical.push(pen_x);
        pen_x += advance_em * spec.size;
        prev_gid = Some(gid);
    }

    if !missing.is_empty() {
        let list: String = missing.iter().collect::<std::collections::BTreeSet<_>>().into_iter().collect();
        // Not fatal: Figma will show the rest of the string.
        eprintln!("warning: font has no glyph for: {list}");
    }

    let width = pen_x;
    let char_count = spec.characters.chars().count();

    let font_name = Message::new()
        .with("family", Value::Str(family.clone()))
        .with("style", Value::Str(style.clone()))
        .with("postscript", Value::Str(String::new()));

    let text_data = Message::new()
        .with("characters", Value::Str(spec.characters.clone()))
        .with(
            "lines",
            Value::Array(vec![Value::Object(
                Message::new()
                    .with("lineType", Value::Enum(0)) // PLAIN
                    .with("styleId", Value::Int(0))
                    .with("indentationLevel", Value::Int(0))
                    .with("sourceDirectionality", Value::Enum(0)) // AUTO
                    .with("listStartOffset", Value::Int(0))
                    .with("isFirstLineOfList", Value::Bool(false)),
            )]),
        );

    let baseline = Message::new()
        .with("position", crate::scene::vec2(0.0, baseline_y))
        .with("width", Value::Float(width))
        .with("lineY", Value::Float(0.0))
        .with("lineHeight", Value::Float(line_height))
        .with("lineAscent", Value::Float(ascent))
        .with("firstCharacter", Value::Uint(0))
        .with("endCharacter", Value::Uint(char_count as u32));

    let font_meta = Message::new()
        .with("key", Value::Object(font_name.clone()))
        .with(
            "fontLineHeight",
            Value::Float(
                (font.ascender as f32 - font.descender as f32 + font.line_gap as f32) / upm,
            ),
        )
        .with("fontStyle", Value::Enum(0)) // NORMAL
        .with("fontWeight", Value::Int(weight));

    let derived = Message::new()
        .with("layoutSize", crate::scene::vec2(width, line_height))
        .with("baselines", Value::Array(vec![Value::Object(baseline)]))
        .with(
            "glyphs",
            Value::Array(glyphs.into_iter().map(Value::Object).collect()),
        )
        .with(
            "fontMetaData",
            Value::Array(vec![Value::Object(font_meta)]),
        )
        .with("truncationStartIndex", Value::Int(-1))
        .with("truncatedHeight", Value::Float(-1.0))
        .with(
            "logicalIndexToCharacterOffsetMap",
            Value::Array(logical.into_iter().map(Value::Float).collect()),
        );

    Ok(Layout {
        width,
        height: line_height,
        line_height,
        font_name: Value::Object(font_name),
        text_data: Value::Object(text_data),
        derived: Value::Object(derived),
    })
}

fn simplify_style(raw: &str) -> String {
    let lower = raw.to_ascii_lowercase();
    let italic = lower.contains("italic") || lower.contains("oblique");
    // Check the heavier-than-bold names before plain "bold": "SemiBold" contains
    // "bold", and matching that first turned 600-weight text into 700.
    let face = if lower.contains("semibold") || lower.contains("demibold") {
        "SemiBold"
    } else if lower.contains("medium") {
        "Medium"
    } else if lower.contains("bold") {
        "Bold"
    } else {
        "Regular"
    };
    match (face, italic) {
        ("Regular", true) => "Italic".into(),
        (face, true) => format!("{face} Italic"),
        (face, false) => face.into(),
    }
}

/// CSS weight that goes with a face name, for `fontMetaData.fontWeight`.
fn weight_of_style(style: &str) -> i32 {
    match style {
        "Medium" => 500,
        "SemiBold" | "SemiBold Italic" => 600,
        "Bold" | "Bold Italic" => 700,
        _ => 400,
    }
}
