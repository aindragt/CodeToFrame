//! Text layout: real-font glyphs → `derivedTextData`.
//!
//! Figma does not lay text out on paste — it renders whatever `derivedTextData`
//! says. So we compute every line break, glyph position, advance and baseline
//! ourselves, and ship the outlines as blobs.
//!
//! Multi-line shape follows a wrapped text layer copied out of Figma
//! (`spikes/clipboard-dump/out/20261228-125133`):
//! - `textData.lines` stays one entry per paragraph, even when it wraps;
//! - `baselines` gets one entry per visual line, with `firstCharacter` /
//!   `endCharacter` as character indices, `lineY` growing by `lineHeight`, and
//!   `position.y` set to that line's baseline;
//! - the space a line breaks at stays at the end of the previous line;
//! - glyph `position` is node-local, so x restarts at every line and y is the
//!   line's baseline;
//! - `logicalIndexToCharacterOffsetMap` is the pen x within the char's line.

use crate::font::{blob, TrueType};
use crate::kiwi::{Message, Value};
use crate::scene::{Rgba, ScrollBehavior};
use crate::Error;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TextAlign {
    Left,
    Center,
    Right,
}

impl TextAlign {
    pub fn from_name(name: &str) -> Self {
        match name {
            "center" => TextAlign::Center,
            "right" => TextAlign::Right,
            _ => TextAlign::Left,
        }
    }
}

#[derive(Debug, Clone)]
pub struct TextSpec {
    pub characters: String,
    pub position: (f32, f32),
    pub size: f32,
    pub color: Rgba,
    /// CSS node opacity (0..=1); 1 means leave node opacity untouched.
    pub opacity: f32,
    /// Line height multiple; 1.25 is the convention used in testing.
    pub line_height_multiple: f32,
    /// Baseline of the first line, measured from the node's top. When set by
    /// the caller (from the browser's actual baseline), it overrides the
    /// font-metrics formula so the baseline lands exactly where the page drew
    /// it even when our bundled font metrics differ from the page's font.
    pub baseline: Option<f32>,
    /// Fixed box width. `None` lays each paragraph out on a single line.
    pub width: Option<f32>,
    /// Box height as measured by the caller (what Figma puts in `size.y`).
    /// `None` uses the sum of the line heights.
    pub box_height: Option<f32>,
    pub align: TextAlign,
    /// Which face to resolve when the caller passes a family name.
    pub font: FontSource,
    /// CSS weight applied to a variable font's `wght` axis. `None` keeps the
    /// font's default instance.
    pub axis_weight: Option<f32>,
    /// Family / style / weight to record in Figma metadata when the caller
    /// matched a page `@font-face` (the file's own name table may name another
    /// instance, e.g. Google's "Source Sans 3 ExtraLight" variable file used
    /// at weight 400).
    pub label: Option<FontLabel>,
    /// Extra advance added after every glyph (CSS `letter-spacing`, px).
    pub letter_spacing: f32,
    /// CSS `text-decoration-line` flags; Figma draws the decoration itself.
    pub underline: bool,
    pub strikethrough: bool,
    /// Position inside a scrolling frame (fixed / sticky / scrolls).
    pub scroll_behavior: ScrollBehavior,
}

#[derive(Debug, Clone)]
pub struct FontLabel {
    pub family: String,
    pub style: String,
    pub weight: i32,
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
            opacity: 1.0,
            line_height_multiple: 1.25,
            baseline: None,
            width: None,
            box_height: None,
            align: TextAlign::Left,
            font: FontSource::TrueTypeBytes(font_bytes),
            axis_weight: None,
            label: None,
            letter_spacing: 0.0,
            underline: false,
            strikethrough: false,
            scroll_behavior: ScrollBehavior::Scrolls,
        }
    }

    pub fn letter_spacing(mut self, px: f32) -> Self {
        self.letter_spacing = px;
        self
    }

    pub fn underline(mut self, on: bool) -> Self {
        self.underline = on;
        self
    }

    pub fn strikethrough(mut self, on: bool) -> Self {
        self.strikethrough = on;
        self
    }

    pub fn scroll_behavior(mut self, behavior: ScrollBehavior) -> Self {
        self.scroll_behavior = behavior;
        self
    }

    pub fn axis_weight(mut self, weight: Option<f32>) -> Self {
        self.axis_weight = weight;
        self
    }

    pub fn label(mut self, label: Option<FontLabel>) -> Self {
        self.label = label;
        self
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

    pub fn opacity(mut self, opacity: f32) -> Self {
        self.opacity = opacity;
        self
    }

    pub fn baseline(mut self, baseline: f32) -> Self {
        self.baseline = Some(baseline);
        self
    }

    pub fn line_height(mut self, multiple: f32) -> Self {
        self.line_height_multiple = multiple;
        self
    }

    /// Wrap to a fixed box width (in pixels).
    pub fn width(mut self, width: f32) -> Self {
        self.width = Some(width);
        self
    }

    pub fn box_height(mut self, height: f32) -> Self {
        self.box_height = Some(height);
        self
    }

    pub fn align(mut self, align: TextAlign) -> Self {
        self.align = align;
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

/// Lay out paragraphs, wrapping to `spec.width` when set, and append glyph
/// blobs to the shared pool.
pub fn layout(spec: &TextSpec, blobs: &mut Vec<Vec<u8>>) -> Result<Layout, Error> {
    let FontSource::TrueTypeBytes(bytes) = &spec.font;
    let font = TrueType::parse_weighted((**bytes).clone(), spec.axis_weight)?;
    let upm = font.units_per_em as f32;

    let family = spec
        .label
        .as_ref()
        .map(|l| l.family.clone())
        .unwrap_or_else(|| font.family_name().unwrap_or_else(|| "Inter".to_string()));
    let style = spec
        .label
        .as_ref()
        .map(|l| l.style.clone())
        .unwrap_or_else(|| {
            font.subfamily_name()
                .map(|s| simplify_style(&s))
                .unwrap_or_else(|| "Regular".to_string())
        });
    let weight = spec
        .label
        .as_ref()
        .map(|l| l.weight)
        .unwrap_or_else(|| weight_of_style(&style));

    let line_height = spec.size * spec.line_height_multiple;
    let ascent = (font.ascender as f32 / upm) * spec.size;
    let descent = (-font.descender as f32 / upm) * spec.size;
    let baseline_in_line = spec
        .baseline
        .unwrap_or((line_height - (ascent + descent)) / 2.0 + ascent);

    // Resolve every character once: glyph id, advance (em and px), and the kern
    // against the previous character (px). Breaks never kern across lines.
    let chars: Vec<char> = spec.characters.chars().collect();
    let n = chars.len();
    let mut gids: Vec<Option<u16>> = Vec::with_capacity(n);
    let mut advance: Vec<f32> = Vec::with_capacity(n);
    let mut advance_em: Vec<f32> = Vec::with_capacity(n);
    let mut kern: Vec<f32> = Vec::with_capacity(n);
    for (i, ch) in chars.iter().enumerate() {
        let gid = if *ch == '\n' { None } else { font.glyph_for_char(*ch) };
        gids.push(gid);
        let em = gid.map(|g| font.advance_width(g) / upm).unwrap_or(0.0);
        advance_em.push(em);
        advance.push(em * spec.size + spec.letter_spacing);

        let prev = if i > 0 { gids[i - 1] } else { None };
        let k = match (prev, gid) {
            // Kerning shifts a pair closer or further apart; it does not change
            // either glyph's own advance. Apply it before placing this glyph so
            // the outline, its reported position and the pen all agree.
            (Some(a), Some(b)) if chars[i - 1] != '\n' && *ch != '\n' => {
                font.kern(a, b).map(|k| k as f32 / upm * spec.size).unwrap_or(0.0)
            }
            _ => 0.0,
        };
        kern.push(k);
    }

    let lines = break_lines(&chars, &advance, &kern, spec.width);
    let line_count = lines.len().max(1) as f32;
    let content_height = line_count * line_height;
    let height = spec.box_height.unwrap_or(content_height);

    let mut glyphs = Vec::new();
    let mut logical = vec![0.0f32; n];
    let mut baselines = Vec::new();
    let mut missing: std::collections::BTreeSet<char> = std::collections::BTreeSet::new();
    let mut widest = 0.0f32;

    for (line_idx, &(start, end)) in lines.iter().enumerate() {
        let mut pen = 0.0f32;
        let mut pens: Vec<f32> = Vec::with_capacity(end.saturating_sub(start));
        for i in start..end {
            if i > start {
                pen += kern[i];
            }
            pens.push(pen);
            logical[i] = pen;
            pen += advance[i];
        }
        let line_width = pen;

        // Alignment uses the visible width: the trailing space a wrapped line
        // ends with must not pull centered text off-center.
        let mut visible = end;
        while visible > start && chars[visible - 1].is_whitespace() {
            visible -= 1;
        }
        let visible_width = if visible == end {
            line_width
        } else if visible > start {
            pens[visible - 1 - start] + advance[visible - 1]
        } else {
            0.0
        };
        let box_width = spec.width.unwrap_or(line_width);
        // Do not clamp negative offsets: when a substitute font is wider than
        // the CSS content box, centering must start before the box edge.
        let offset = match spec.align {
            TextAlign::Left => 0.0,
            TextAlign::Center => (box_width - visible_width) / 2.0,
            TextAlign::Right => box_width - visible_width,
        };
        let line_y = line_idx as f32 * line_height;
        let baseline_y = line_y + baseline_in_line;

        for i in start..end {
            let ch = chars[i];
            let Some(gid) = gids[i] else {
                if ch != '\n' && !ch.is_whitespace() {
                    missing.insert(ch);
                }
                continue;
            };
            if ch == '\n' || ch.is_whitespace() {
                continue;
            }
            let contours = font.glyph_contours(gid)?;
            if contours.is_empty() {
                continue;
            }
            blobs.push(blob::encode_glyph(&contours, upm));
            glyphs.push(
                Message::new()
                    .with("commandsBlob", Value::Uint((blobs.len() - 1) as u32))
                    .with("position", crate::scene::vec2(offset + pens[i - start], baseline_y))
                    .with("fontSize", Value::Float(spec.size))
                    .with("firstCharacter", Value::Uint(i as u32))
                    .with("advance", Value::Float(advance_em[i]))
                    .with("rotation", Value::Float(0.0)),
            );
        }

        baselines.push(Value::Object(
            Message::new()
                .with("position", crate::scene::vec2(offset, baseline_y))
                .with("width", Value::Float(line_width))
                .with("lineY", Value::Float(line_y))
                .with("lineHeight", Value::Float(line_height))
                .with("lineAscent", Value::Float(ascent))
                .with("firstCharacter", Value::Uint(start as u32))
                .with("endCharacter", Value::Uint(end as u32)),
        ));
        widest = widest.max(line_width);
    }

    if !missing.is_empty() {
        let list: String = missing.iter().collect();
        // Not fatal: Figma will show the rest of the string.
        eprintln!("warning: font has no glyph for: {list}");
    }

    let width = spec.width.unwrap_or(widest);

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
        .with("layoutSize", crate::scene::vec2(width, height))
        .with("baselines", Value::Array(baselines))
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
        height,
        line_height,
        font_name: Value::Object(font_name),
        text_data: Value::Object(text_data),
        derived: Value::Object(derived),
    })
}

/// Split characters into visual lines as `[start, end)` ranges.
///
/// `width = None` only breaks on explicit newlines. With a width, breaks happen
/// after spaces and the space stays on the line it ends, which is what Figma's
/// own wrapped output does. A single word wider than the box is kept whole and
/// allowed to overflow, matching CSS without `overflow-wrap: break-word`.
fn break_lines(
    chars: &[char],
    advance: &[f32],
    kern: &[f32],
    width: Option<f32>,
) -> Vec<(usize, usize)> {
    let n = chars.len();
    if n == 0 {
        return vec![(0, 0)];
    }

    let mut lines = Vec::new();
    let mut para_start = 0usize;
    loop {
        let mut para_end = para_start;
        while para_end < n && chars[para_end] != '\n' {
            para_end += 1;
        }

        match width {
            None => lines.push((para_start, para_end)),
            Some(limit) => {
                let mut s = para_start;
                if s == para_end {
                    lines.push((s, s)); // empty paragraph / line
                }
                while s < para_end {
                    let mut w = 0.0f32;
                    let mut i = s;
                    let mut last_space: Option<usize> = None;
                    while i < para_end {
                        let add = advance[i] + if i > s { kern[i] } else { 0.0 };
                        if i > s && w + add > limit {
                            break;
                        }
                        w += add;
                        i += 1;
                        if chars[i - 1] == ' ' {
                            last_space = Some(i);
                        }
                    }
                    if i >= para_end {
                        lines.push((s, para_end));
                        break;
                    }

                    // chars[i] is the first one that does not fit.
                    let end = if chars[i] == ' ' {
                        // A trailing space hangs past the edge, as in Figma's capture.
                        i + 1
                    } else if let Some(b) = last_space {
                        b
                    } else {
                        // One word wider than the box: keep it whole.
                        let mut j = i;
                        while j < para_end && chars[j] != ' ' {
                            j += 1;
                        }
                        if j < para_end {
                            j += 1; // take the following space too
                        }
                        j
                    };
                    lines.push((s, end));
                    s = end;
                }
            }
        }

        if para_end >= n {
            break;
        }
        para_start = para_end + 1; // skip the newline
    }
    lines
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
