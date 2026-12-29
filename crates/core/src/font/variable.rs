//! Variable font instances at a requested CSS weight.
//!
//! Google Fonts (and many `@font-face` rules) serve variable files whose
//! default instance is not the weight the page asks for: `Source Sans 3` at
//! `font-weight: 400` is a file whose `wght` axis defaults to 200
//! ("ExtraLight"), and the browser moves the axis to 400. Rendering the
//! default outlines would paste thin text. Static fonts keep the hand-written
//! `glyf`/`CFF` paths in [`super`]; only fonts with a `wght` axis asked for a
//! non-default value go through skrifa here, drawing unhinted outlines and
//! advances at that location in font units.
//!
//! Kerning comes from the font's GPOS `kern` feature; for variable instances
//! `TrueType::kern` adds the ItemVariationStore deltas evaluated at this
//! instance's normalized coordinates.

use super::{u16_at, u32_at, Contour, Seg};
use crate::Error;
use skrifa::{Font, GlyphId, PathSink, ScalerFont, Tag};

pub struct Variable {
    scaler: ScalerFont,
    /// Font units per em, for the cubic-to-quadratic tolerance.
    upm: f32,
    /// Normalized axis coordinates of this instance (font axis order), for
    /// evaluating `ItemVariationStore` deltas (variable GPOS kerning).
    coords: Vec<f32>,
}

/// Value of the `wght` axis the instance was built at, or `None` when the
/// font is not variable in weight or the request is already the default.
pub fn instantiate(data: &[u8], weight: f32) -> Result<Option<Variable>, Error> {
    let base = Font::new(data.to_vec(), 0)
        .ok_or_else(|| Error("variable font: could not read the font".into()))?;
    let Some(axis) = base.axes().get_by_tag(Tag::new(b"wght")) else {
        return Ok(None);
    };
    let target = weight.clamp(axis.min_value(), axis.max_value().max(axis.min_value()));
    if (target - axis.default_value()).abs() < 0.01 {
        return Ok(None);
    }
    let font = base.instance_builder().variations([("wght", target)]).build();
    let upm = font.units_per_em() as f32;
    let coords: Vec<f32> = font.normalized_coords().iter().map(|c| c.to_f32()).collect();
    let scaler = ScalerFont::unhinted(font, None);
    Ok(Some(Variable { scaler, upm, coords }))
}

impl Variable {
    pub fn normalized_coords(&self) -> &[f32] {
        &self.coords
    }

    /// Varied advance width in font units.
    pub fn advance_width(&self, gid: u16) -> f32 {
        // Shaping resolves advances in whole font units (Google's static
        // instances are the variable font with advances rounded the same way).
        self.scaler
            .linear_glyph_metrics()
            .h_advance(GlyphId::new(gid as u32))
            .round()
    }

    /// Varied contours in font units, y up.
    pub fn contours(&self, gid: u16) -> Result<Vec<Contour>, Error> {
        let glyph = GlyphId::new(gid as u32);
        let Some(outline) = self.scaler.outline(glyph) else {
            return Ok(Vec::new());
        };
        let mut pen = Pen {
            contours: Vec::new(),
            current: None,
            last: [0.0, 0.0],
            tol: self.upm * 0.0003,
        };
        outline
            .draw(skrifa::DrawMemory::Scratch, &mut pen)
            .map_err(|e| Error(format!("variable glyph {gid} draw failed: {e}")))?;
        pen.end();
        Ok(pen.contours)
    }
}

/// One delta from an `ItemVariationStore` (format 1) at normalized
/// coordinates. `outer`/`inner` are the delta-set indices stored in a
/// VariationIndex table (`deltaSetOuterIndex`, `deltaSetInnerIndex`).
/// Returns `None` when the indices or tables are out of range.
pub fn item_delta(
    data: &[u8],
    store: usize,
    outer: u16,
    inner: u16,
    coords: &[f32],
) -> Option<i32> {
    if u16_at(data, store).ok()? != 1 {
        return None;
    }
    let region_list = store.checked_add(u32_at(data, store + 2).ok()? as usize)?;
    let data_count = u16_at(data, store + 6).ok()? as usize;
    if outer as usize >= data_count {
        return None;
    }
    let ivd = store.checked_add(u32_at(data, store + 8 + outer as usize * 4).ok()? as usize)?;
    let item_count = u16_at(data, ivd).ok()? as usize;
    let word_delta_count = u16_at(data, ivd + 2).ok()?;
    let region_index_count = u16_at(data, ivd + 4).ok()? as usize;
    if inner as usize >= item_count || region_index_count == 0 {
        return None;
    }
    let long_words = word_delta_count & 0x8000 != 0;
    let word_count = (word_delta_count & 0x7fff) as usize;
    if word_count > region_index_count {
        return None;
    }
    let word_size = if long_words { 4 } else { 2 };
    let short_size = if long_words { 2 } else { 1 };
    let record_size = word_count * word_size + (region_index_count - word_count) * short_size;
    let record = ivd
        .checked_add(6 + region_index_count * 2)?
        .checked_add(inner as usize * record_size)?;

    let axis_count = u16_at(data, region_list).ok()? as usize;
    let region_count = u16_at(data, region_list + 2).ok()? as usize;
    let regions = region_list + 4;

    let mut total = 0.0f32;
    let mut at = record;
    for r in 0..region_index_count {
        let delta: i32 = if r < word_count {
            let v = if long_words {
                u32_at(data, at).ok()? as i32
            } else {
                u16_at(data, at).ok()? as i16 as i32
            };
            at += word_size;
            v
        } else {
            let v = if long_words {
                u16_at(data, at).ok()? as i16 as i32
            } else {
                super::u8_at(data, at).ok()? as i8 as i32
            };
            at += short_size;
            v
        };
        if delta == 0 {
            continue;
        }
        let region_index = u16_at(data, ivd + 6 + r * 2).ok()? as usize;
        if region_index >= region_count {
            continue;
        }
        let mut scalar = 1.0f32;
        let mut ra = regions + region_index * axis_count * 6;
        for axis in 0..axis_count {
            let f = |v: u16| v as i16 as f32 / 16384.0;
            let start = f(u16_at(data, ra).ok()?);
            let peak = f(u16_at(data, ra + 2).ok()?);
            let end = f(u16_at(data, ra + 4).ok()?);
            ra += 6;
            let coord = coords.get(axis).copied().unwrap_or(0.0);
            if start > peak || peak > end {
                scalar = 0.0;
                break;
            }
            if peak == 0.0 {
                continue;
            }
            if coord < start || coord > end {
                scalar = 0.0;
                break;
            }
            if coord == peak {
                continue;
            }
            scalar *= if coord < peak {
                (coord - start) / (peak - start)
            } else {
                (end - coord) / (end - peak)
            };
        }
        total += delta as f32 * scalar;
    }
    Some(total.round() as i32)
}

struct Pen {
    contours: Vec<Contour>,
    current: Option<Contour>,
    last: [f32; 2],
    tol: f32,
}

impl Pen {
    fn end(&mut self) {
        if let Some(mut c) = self.current.take() {
            if !c.segs.is_empty() {
                // The static readers emit the closing line back to the start;
                // skrifa leaves the contour implicitly closed.
                if (self.last[0] - c.start[0]).abs() > 1e-6
                    || (self.last[1] - c.start[1]).abs() > 1e-6
                {
                    c.segs.push(Seg::Line(c.start));
                }
                self.contours.push(c);
            }
        }
    }
}

impl PathSink for Pen {
    fn move_to(&mut self, x: f32, y: f32) {
        self.end();
        self.current = Some(Contour {
            start: [x, y],
            segs: Vec::new(),
        });
        self.last = [x, y];
    }

    fn line_to(&mut self, x: f32, y: f32) {
        if let Some(c) = &mut self.current {
            if (self.last[0] - x).abs() > 1e-6 || (self.last[1] - y).abs() > 1e-6 {
                c.segs.push(Seg::Line([x, y]));
                self.last = [x, y];
            }
        }
    }

    fn quad_to(&mut self, cx0: f32, cy0: f32, x: f32, y: f32) {
        if let Some(c) = &mut self.current {
            c.segs.push(Seg::Quad([cx0, cy0], [x, y]));
            self.last = [x, y];
        }
    }

    fn curve_to(&mut self, cx0: f32, cy0: f32, cx1: f32, cy1: f32, x: f32, y: f32) {
        let Some(c) = &mut self.current else { return };
        let p0 = self.last;
        let p3 = [x, y];
        let mut quads = Vec::new();
        super::cff::cubic_to_quads(p0, [cx0, cy0], [cx1, cy1], p3, self.tol, 0, &mut quads);
        for (q, end) in quads {
            c.segs.push(Seg::Quad(q, end));
        }
        self.last = p3;
    }

    fn close(&mut self) {
        self.end();
    }
}
