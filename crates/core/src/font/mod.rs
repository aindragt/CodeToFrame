//! Dependency-free TrueType/sfnt reader.
//!
//! Supports: `head`, `hhea`, `maxp`, `hmtx`, `cmap` (formats 4 and 12), `name`,
//! `loca`/`glyf` (TrueType outlines, simple + composite glyphs) or `CFF `
//! (Type 2 charstrings, converted to quadratic segments), and `GPOS`/`kern`.
//! Font collections (`.ttc`) are read as their first face. WOFF 1.0 and WOFF
//! 2.0 containers are unwrapped to sfnt first. TrueType variable fonts with a
//! `wght` axis can be instanced at a requested weight (skrifa, unhinted).
//! CFF2 (variable) fonts are rejected with a clear error.

pub mod blob;
pub mod cff;
pub mod variable;
pub mod webfont;

use super::Error;

fn u8_at(d: &[u8], o: usize) -> Result<u8, Error> {
    d.get(o)
        .copied()
        .ok_or_else(|| Error(format!("font read out of bounds at {o}")))
}

fn u16_at(d: &[u8], o: usize) -> Result<u16, Error> {
    Ok(u16::from_be_bytes([u8_at(d, o)?, u8_at(d, o + 1)?]))
}

fn i8_at(d: &[u8], o: usize) -> Result<i8, Error> {
    Ok(u8_at(d, o)? as i8)
}

fn i16_at(d: &[u8], o: usize) -> Result<i16, Error> {
    Ok(i16::from_be_bytes([u8_at(d, o)?, u8_at(d, o + 1)?]))
}

fn u32_at(d: &[u8], o: usize) -> Result<u32, Error> {
    Ok(u32::from_be_bytes([
        u8_at(d, o)?,
        u8_at(d, o + 1)?,
        u8_at(d, o + 2)?,
        u8_at(d, o + 3)?,
    ]))
}

#[derive(Debug, Clone, Copy)]
struct Table {
    offset: usize,
    length: usize,
}

/// One drawing command, coordinates in font units (y up).
#[derive(Debug, Clone, PartialEq)]
pub enum Seg {
    Line([f32; 2]),
    Quad([f32; 2], [f32; 2]),
}

/// A contour: start point plus segments; implicitly closed.
#[derive(Debug, Clone, PartialEq)]
pub struct Contour {
    pub start: [f32; 2],
    pub segs: Vec<Seg>,
}

pub struct TrueType {
    data: Vec<u8>,
    tables: Vec<(String, Table)>,
    pub units_per_em: u16,
    pub ascender: i16,
    pub descender: i16,
    pub line_gap: i16,
    pub num_glyphs: u16,
    num_h_metrics: u16,
    index_to_loc_format: i16,
    cmap_sub: usize,
    cmap_format: u16,
    /// Present for `OTTO` fonts whose outlines live in a `CFF ` table; `glyf`
    /// fonts leave this empty.
    cff: Option<cff::CffFont>,
    /// Kerning lookups from the `kern` OpenType feature, in feature order.
    /// Each lookup holds its PairPos subtables in order; the first matching
    /// subtable of a lookup is applied, and every lookup contributes.
    gpos_kern: Vec<Vec<GposPairSub>>,
    /// Set when the font has a `wght` axis and was asked for a non-default
    /// weight; outlines and advances then come from this instance instead of
    /// the static tables above.
    variable: Option<variable::Variable>,
    /// Absolute offset of GDEF's `ItemVariationStore` (GDEF v1.3+), used to
    /// add variation deltas to GPOS kerning values of variable instances.
    var_store: Option<usize>,
}

/// A PairPos subtable of `GPOS` (lookup type 2, directly or through a type 9
/// extension wrapper), pointing at its absolute offset in the font data.
#[derive(Debug, Clone, Copy)]
struct GposPairSub {
    at: usize,
    /// 1 = individual pairs, 2 = class matrix.
    format: u16,
}

/// Read the XAdvance field of a ValueRecord, which depends on which earlier
/// fields the subtable's `valueFormat` declares.
fn x_advance_at(d: &[u8], rec: usize, value_format: u16) -> Option<i16> {
    if value_format & 0x0004 == 0 {
        return Some(0);
    }
    let words = (value_format & 0x0001 != 0) as usize + (value_format & 0x0002 != 0) as usize;
    i16_at(d, rec + words * 2).ok()
}

/// Collect the PairPos subtables of every lookup referenced by a `kern`
/// feature in `GPOS` (lookup order as listed by the feature). Extension
/// lookups (type 9) are unwrapped to their real subtable. Offsets that do not
/// fit the data end the scan quietly: a damaged GPOS just means no kerning.
fn parse_gpos_kern(data: &[u8], gpos: usize) -> Vec<Vec<GposPairSub>> {
    let read = || -> Option<Vec<Vec<GposPairSub>>> {
        if u32_at(data, gpos).ok()? >> 16 != 1 {
            return None;
        }
        let feature_list = gpos.checked_add(u16_at(data, gpos + 6).ok()? as usize)?;
        let lookup_list = gpos.checked_add(u16_at(data, gpos + 8).ok()? as usize)?;
        let feature_count = u16_at(data, feature_list).ok()? as usize;
        let mut wanted: Vec<usize> = Vec::new();
        for i in 0..feature_count {
            let rec = feature_list + 2 + i * 6;
            if data.get(rec..rec + 4)? != b"kern" {
                continue;
            }
            let feat = feature_list.checked_add(u16_at(data, rec + 4).ok()? as usize)?;
            let count = u16_at(data, feat + 2).ok()? as usize;
            for k in 0..count {
                let idx = u16_at(data, feat + 4 + k * 2).ok()? as usize;
                if !wanted.contains(&idx) {
                    wanted.push(idx);
                }
            }
        }
        let lookup_count = u16_at(data, lookup_list).ok()? as usize;
        let mut out = Vec::new();
        for idx in wanted {
            if idx >= lookup_count {
                continue;
            }
            let lookup = lookup_list.checked_add(u16_at(data, lookup_list + 2 + idx * 2).ok()? as usize)?;
            let lookup_type = u16_at(data, lookup).ok()?;
            let sub_count = u16_at(data, lookup + 4).ok()? as usize;
            let mut subs = Vec::new();
            for s in 0..sub_count {
                let Ok(rel) = u16_at(data, lookup + 6 + s * 2) else {
                    break;
                };
                let Some(mut sub) = lookup.checked_add(rel as usize) else {
                    break;
                };
                let mut kind = lookup_type;
                while kind == 9 {
                    let Ok(ext_kind) = u16_at(data, sub + 2) else { break };
                    let Ok(ext_off) = u32_at(data, sub + 4) else { break };
                    let Some(real) = sub.checked_add(ext_off as usize) else { break };
                    sub = real;
                    kind = ext_kind;
                }
                if kind != 2 {
                    continue;
                }
                let Ok(format) = u16_at(data, sub) else { continue };
                if format != 1 && format != 2 {
                    continue;
                }
                // Coverage must be readable, otherwise the subtable is junk.
                let Ok(cov_rel) = u16_at(data, sub + 2) else { continue };
                let Some(cov) = sub.checked_add(cov_rel as usize) else { continue };
                if cov.checked_add(4).map_or(true, |end| end > data.len()) {
                    continue;
                }
                subs.push(GposPairSub { at: sub, format });
            }
            if !subs.is_empty() {
                out.push(subs);
            }
        }
        Some(out)
    };
    read().unwrap_or_default()
}

impl TrueType {
    /// Parse a font at its default instance.
    pub fn parse(data: Vec<u8>) -> Result<TrueType, Error> {
        Self::parse_weighted(data, None)
    }

    /// Parse a font, moving a variable font's `wght` axis to `weight` when
    /// given. Static fonts (and requests equal to the axis default) ignore
    /// `weight` and keep the static tables.
    pub fn parse_weighted(data: Vec<u8>, weight: Option<f32>) -> Result<TrueType, Error> {
        let mut font = Self::parse_static(data)?;
        if let Some(w) = weight {
            font.variable = variable::instantiate(&font.data, w)?;
        }
        Ok(font)
    }

    fn parse_static(mut data: Vec<u8>) -> Result<TrueType, Error> {
        data = webfont::unwrap(data)?;
        let tag = u32_at(&data, 0)?;
        let is_sfnt = tag == 0x0001_0000
            || &data[0..4] == b"true"
            || &data[0..4] == b"ttcf"
            || &data[0..4] == b"OTTO";
        if !is_sfnt {
            return Err(Error("not an sfnt font (unknown signature)".into()));
        }
        // A font collection (.ttc) starts with a `ttcf` header that lists the
        // offset of each face's sfnt table directory. Table offsets inside the
        // collection stay absolute (from the start of the file), so reading
        // the first face only means starting at its directory.
        let base = if &data[0..4] == b"ttcf" {
            let faces = u32_at(&data, 8)? as usize;
            if faces == 0 {
                return Err(Error("font collection (.ttc) contains no fonts".into()));
            }
            let first = u32_at(&data, 12)? as usize;
            // The directory must sit after the header and inside the file.
            if first < 16 || first + 12 > data.len() {
                return Err(Error("font collection (.ttc) has an invalid face offset".into()));
            }
            first
        } else {
            0
        };

        let num_tables = u16_at(&data, base + 4)? as usize;
        let mut tables = Vec::with_capacity(num_tables);
        for i in 0..num_tables {
            let rec = base + 12 + i * 16;
            let tag = String::from_utf8_lossy(&data[rec..rec + 4]).to_string();
            let table = Table {
                offset: u32_at(&data, rec + 8)? as usize,
                length: u32_at(&data, rec + 12)? as usize,
            };
            tables.push((tag, table));
        }

        let find = |name: &str| -> Option<Table> {
            tables
                .iter()
                .find(|(t, _)| t == name)
                .map(|(_, t)| *t)
        };

        if find("CFF2").is_some() {
            return Err(Error(
                "this is a CFF2 (variable) OpenType font; variable fonts are not supported yet"
                    .into(),
            ));
        }
        let has_cff = find("CFF ").is_some();
        let mut needed = vec!["head", "hhea", "maxp", "hmtx", "cmap"];
        if has_cff {
            needed.push("CFF ");
        } else {
            needed.push("loca");
            needed.push("glyf");
        }
        for need in needed {
            if find(need).is_none() {
                return Err(Error(format!("font is missing the `{need}` table")));
            }
        }

        let head = find("head").unwrap();
        let units_per_em = u16_at(&data, head.offset + 18)?;
        let index_to_loc_format = i16_at(&data, head.offset + 50)?;

        let cff = if has_cff {
            let table = find("CFF ").unwrap();
            Some(cff::parse(&data, table.offset, units_per_em)?)
        } else {
            None
        };

        let hhea = find("hhea").unwrap();
        let ascender = i16_at(&data, hhea.offset + 4)?;
        let descender = i16_at(&data, hhea.offset + 6)?;
        let line_gap = i16_at(&data, hhea.offset + 8)?;
        let num_h_metrics = u16_at(&data, hhea.offset + 34)?;

        let num_glyphs = u16_at(&data, find("maxp").unwrap().offset + 4)?;

        // Pick the best Unicode cmap subtable: prefer format 12 (full range),
        // then format 4.
        let cmap = find("cmap").unwrap();
        let num_sub = u16_at(&data, cmap.offset + 2)? as usize;
        let mut best: Option<(usize, u16, u8)> = None; // (offset, format, score)
        for i in 0..num_sub {
            let rec = cmap.offset + 4 + i * 8;
            let platform = u16_at(&data, rec)?;
            let encoding = u16_at(&data, rec + 2)?;
            let sub = cmap.offset + u32_at(&data, rec + 4)? as usize;
            let format = u16_at(&data, sub)?;
            if format != 4 && format != 12 {
                continue;
            }
            let unicode = matches!(
                (platform, encoding),
                (3, 1) | (3, 10) | (0, _)
            );
            if !unicode {
                continue;
            }
            let mut score: u8 = 0;
            if format == 12 {
                score += 2;
            }
            if platform == 3 && encoding == 10 {
                score += 2;
            }
            if best.map_or(true, |(_, _, s)| score > s) {
                best = Some((sub, format, score));
            }
        }
        let (cmap_sub, cmap_format) = match best {
            Some((off, fmt, _)) => (off, fmt),
            None => {
                return Err(Error(
                    "font has no usable Unicode cmap subtable (format 4 or 12)".into(),
                ))
            }
        };

        let gpos_kern = match find("GPOS") {
            Some(t) => parse_gpos_kern(&data, t.offset),
            None => Vec::new(),
        };

        // GDEF v1.3 carries the ItemVariationStore whose deltas move GPOS
        // kerning values in variable fonts: header fields up to the 32-bit
        // itemVarStoreOffset are 2+2+2+2+2+2+2 = 14 bytes.
        let var_store = find("GDEF").and_then(|t| -> Option<usize> {
            if u16_at(&data, t.offset).ok()? != 1 || u16_at(&data, t.offset + 2).ok()? < 3 {
                return None;
            }
            let off = u32_at(&data, t.offset + 14).ok()? as usize;
            if off == 0 {
                return None;
            }
            t.offset.checked_add(off)
        });

        Ok(TrueType {
            data,
            tables,
            units_per_em,
            ascender,
            descender,
            line_gap,
            num_glyphs,
            num_h_metrics,
            index_to_loc_format,
            cmap_sub,
            cmap_format,
            cff,
            gpos_kern,
            variable: None,
            var_store,
        })
    }

    fn table(&self, name: &str) -> Option<Table> {
        self.tables
            .iter()
            .find(|(t, _)| t == name)
            .map(|(_, t)| *t)
    }

    fn loca(&self, gid: u16) -> Result<usize, Error> {
        let loca = self.table("loca").unwrap();
        let i = gid as usize;
        if self.index_to_loc_format == 0 {
            Ok(u16_at(&self.data, loca.offset + i * 2)? as usize * 2)
        } else {
            Ok(u32_at(&self.data, loca.offset + i * 4)? as usize)
        }
    }

    pub fn advance_width(&self, gid: u16) -> f32 {
        if let Some(v) = &self.variable {
            return v.advance_width(gid);
        }
        let hmtx = match self.table("hmtx") {
            Some(t) => t,
            None => return 0.0,
        };
        let idx = gid.min(self.num_h_metrics.saturating_sub(1)) as usize;
        u16_at(&self.data, hmtx.offset + idx * 4).unwrap_or(0) as f32
    }

    /// Kerning adjustment between two glyphs, in font units.
    ///
    /// Reads the `GPOS` `kern` feature (PairPos formats 1 and 2, including
    /// extension lookups) when the font has one, otherwise falls back to the
    /// legacy `kern` table (format 0). Within one lookup the first subtable
    /// that matches the pair wins; adjustments from separate lookups add up.
    /// Only horizontal advances are read (value record field XAdvance), which
    /// is what the `kern` feature uses in practice.
    pub fn kern(&self, left: u16, right: u16) -> Option<i16> {
        if !self.gpos_kern.is_empty() {
            let mut total: i32 = 0;
            for lookup in &self.gpos_kern {
                for sub in lookup {
                    if let Some(v) = self.gpos_pair_value(*sub, left, right) {
                        total += v as i32;
                        break;
                    }
                }
            }
            return Some(total.clamp(i16::MIN as i32, i16::MAX as i32) as i16);
        }
        let kern = self.table("kern")?;
        let d = &self.data;
        let version = u16_at(d, kern.offset).ok()?;
        // Apple's version is 1.0 with a 32-bit header; Microsoft's is 0.
        if version != 0 {
            return None;
        }
        let num_tables = u16_at(d, kern.offset + 2).ok()? as usize;
        let mut at = kern.offset + 4;
        for _ in 0..num_tables {
            let length = u16_at(d, at + 2).ok()? as usize;
            let coverage = u16_at(d, at + 4).ok()?;
            let format = coverage >> 8;
            // Bit 0 of the low byte means horizontal; format 0 is the sorted pair
            // list, the only format in practical use.
            if format == 0 && (coverage & 0x1) != 0 {
                let pairs = u16_at(d, at + 6).ok()? as usize;
                let base = at + 14;
                let key = ((left as u32) << 16) | right as u32;
                // Pairs are sorted by the combined key; binary search it.
                let (mut lo, mut hi) = (0usize, pairs);
                while lo < hi {
                    let mid = (lo + hi) / 2;
                    let entry = base + mid * 6;
                    let entry_key = ((u16_at(d, entry).ok()? as u32) << 16)
                        | u16_at(d, entry + 2).ok()? as u32;
                    if entry_key == key {
                        return Some(u16_at(d, entry + 4).ok()? as i16);
                    }
                    if entry_key < key {
                        lo = mid + 1;
                    } else {
                        hi = mid;
                    }
                }
            }
            if length == 0 {
                break;
            }
            at += length;
        }
        None
    }

    /// Coverage index of `gid` in a Coverage table (format 1 or 2), or `None`
    /// when the glyph is not covered.
    fn coverage_index(&self, cov: usize, gid: u16) -> Option<u16> {
        let d = &self.data;
        match u16_at(d, cov).ok()? {
            1 => {
                let count = u16_at(d, cov + 2).ok()? as usize;
                let (mut lo, mut hi) = (0usize, count);
                while lo < hi {
                    let mid = (lo + hi) / 2;
                    let g = u16_at(d, cov + 4 + mid * 2).ok()?;
                    if g == gid {
                        return Some(mid as u16);
                    }
                    if g < gid {
                        lo = mid + 1;
                    } else {
                        hi = mid;
                    }
                }
                None
            }
            2 => {
                let count = u16_at(d, cov + 2).ok()? as usize;
                let (mut lo, mut hi) = (0usize, count);
                while lo < hi {
                    let mid = (lo + hi) / 2;
                    let rec = cov + 4 + mid * 6;
                    let start = u16_at(d, rec).ok()?;
                    let end = u16_at(d, rec + 2).ok()?;
                    if gid < start {
                        hi = mid;
                    } else if gid > end {
                        lo = mid + 1;
                    } else {
                        let first = u16_at(d, rec + 4).ok()?;
                        return Some(first + (gid - start));
                    }
                }
                None
            }
            _ => None,
        }
    }

    /// Class of `gid` in a ClassDef table (format 1 or 2); glyphs outside any
    /// range belong to class 0.
    fn class_of(&self, cd: usize, gid: u16) -> Option<u16> {
        let d = &self.data;
        match u16_at(d, cd).ok()? {
            1 => {
                let start = u16_at(d, cd + 2).ok()?;
                let count = u16_at(d, cd + 4).ok()?;
                if gid >= start && gid < start.saturating_add(count) {
                    u16_at(d, cd + 6 + (gid - start) as usize * 2).ok()
                } else {
                    Some(0)
                }
            }
            2 => {
                let count = u16_at(d, cd + 2).ok()? as usize;
                let (mut lo, mut hi) = (0usize, count);
                while lo < hi {
                    let mid = (lo + hi) / 2;
                    let rec = cd + 4 + mid * 6;
                    let start = u16_at(d, rec).ok()?;
                    let end = u16_at(d, rec + 2).ok()?;
                    if gid < start {
                        hi = mid;
                    } else if gid > end {
                        lo = mid + 1;
                    } else {
                        return u16_at(d, rec + 4).ok();
                    }
                }
                Some(0)
            }
            _ => None,
        }
    }

    /// Adjustment of one PairPos subtable for `(left, right)`. `None` means the
    /// subtable does not match (so the next subtable of the lookup may try);
    /// `Some(0)` means it matched with a zero adjustment and the lookup stops.
    fn gpos_pair_value(&self, sub: GposPairSub, left: u16, right: u16) -> Option<i16> {
        let d = &self.data;
        let at = sub.at;
        let cov = at.checked_add(u16_at(d, at + 2).ok()? as usize)?;
        let ci = self.coverage_index(cov, left)?;
        let vf1 = u16_at(d, at + 4).ok()?;
        let vf2 = u16_at(d, at + 6).ok()?;
        let size1 = 2 * (vf1 & 0xff).count_ones() as usize;
        let size2 = 2 * (vf2 & 0xff).count_ones() as usize;
        if sub.format == 1 {
            let count = u16_at(d, at + 8).ok()? as usize;
            if ci as usize >= count {
                return None;
            }
            let ps = at.checked_add(u16_at(d, at + 10 + ci as usize * 2).ok()? as usize)?;
            let n = u16_at(d, ps).ok()? as usize;
            let rec_size = 2 + size1 + size2;
            let (mut lo, mut hi) = (0usize, n);
            while lo < hi {
                let mid = (lo + hi) / 2;
                let rec = ps + 2 + mid * rec_size;
                let glyph = u16_at(d, rec).ok()?;
                if glyph == right {
                    return self.x_advance_value(rec + 2, vf1, ps);
                }
                if glyph < right {
                    lo = mid + 1;
                } else {
                    hi = mid;
                }
            }
            None
        } else {
            let cd1 = at.checked_add(u16_at(d, at + 8).ok()? as usize)?;
            let cd2 = at.checked_add(u16_at(d, at + 10).ok()? as usize)?;
            let c1 = u16_at(d, at + 12).ok()? as usize;
            let c2 = u16_at(d, at + 14).ok()? as usize;
            let k1 = self.class_of(cd1, left)? as usize;
            let k2 = self.class_of(cd2, right)? as usize;
            if k1 >= c1 || k2 >= c2 {
                return None;
            }
            let rec = at
                .checked_add(16)?
                .checked_add((k1 * c2 + k2) * (size1 + size2))?;
            self.x_advance_value(rec, vf1, at)
        }
    }

    /// XAdvance of one ValueRecord plus its variation delta when the font is
    /// instanced and the record carries an `XAdvDevice` offset. `base` is the
    /// table device offsets are relative to: the PairSet for PairPos format 1,
    /// the PairPos subtable for format 2.
    fn x_advance_value(&self, rec: usize, value_format: u16, base: usize) -> Option<i16> {
        let value = x_advance_at(&self.data, rec, value_format)? as i32;
        let delta = self.x_advance_delta(rec, value_format, base).unwrap_or(0);
        Some((value + delta).clamp(i16::MIN as i32, i16::MAX as i32) as i16)
    }

    fn x_advance_delta(&self, rec: usize, value_format: u16, base: usize) -> Option<i32> {
        let variable = self.variable.as_ref()?;
        let store = self.var_store?;
        if value_format & 0x0040 == 0 {
            return None;
        }
        // Fields before XAdvDevice: XPlacement, YPlacement, XAdvance,
        // YAdvance, XPlaDevice, YPlaDevice.
        let mut before = 0usize;
        for bit in [0x0001u16, 0x0002, 0x0004, 0x0008, 0x0010, 0x0020] {
            if value_format & bit != 0 {
                before += 1;
            }
        }
        let dev_rel = u16_at(&self.data, rec + before * 2).ok()? as usize;
        if dev_rel == 0 {
            return None;
        }
        let dev = base.checked_add(dev_rel)?;
        let outer = u16_at(&self.data, dev).ok()?;
        let inner = u16_at(&self.data, dev + 2).ok()?;
        // Only a VariationIndex table moves scalable outlines; pixel-size
        // Device tables apply when hinting at specific ppem values.
        if u16_at(&self.data, dev + 4).ok()? != 0x8000 {
            return None;
        }
        variable::item_delta(&self.data, store, outer, inner, variable.normalized_coords())
    }

    pub fn glyph_for_char(&self, ch: char) -> Option<u16> {
        let cp = ch as u32;
        let gid = match self.cmap_format {
            4 => self.cmap4(cp),
            12 => self.cmap12(cp),
            _ => 0,
        };
        if gid == 0 && cp != 0 {
            None
        } else {
            Some(gid)
        }
    }

    fn cmap4(&self, cp: u32) -> u16 {
        if cp > 0xffff {
            return 0;
        }
        let sub = self.cmap_sub;
        let d = &self.data;
        let seg_count_x2 = match u16_at(d, sub + 6) {
            Ok(v) => v as usize,
            Err(_) => return 0,
        };
        let seg_count = seg_count_x2 / 2;
        let end_codes = sub + 14;
        let start_codes = end_codes + seg_count_x2 + 2;
        let id_deltas = start_codes + seg_count_x2;
        let id_range_offsets = id_deltas + seg_count_x2;

        for i in 0..seg_count {
            let end = match u16_at(d, end_codes + i * 2) {
                Ok(v) => v as u32,
                Err(_) => return 0,
            };
            if cp > end {
                continue;
            }
            let start = match u16_at(d, start_codes + i * 2) {
                Ok(v) => v as u32,
                Err(_) => return 0,
            };
            if cp < start {
                return 0;
            }
            let delta = match i16_at(d, id_deltas + i * 2) {
                Ok(v) => v as i32,
                Err(_) => return 0,
            };
            let range_offset = match u16_at(d, id_range_offsets + i * 2) {
                Ok(v) => v as usize,
                Err(_) => return 0,
            };
            if range_offset == 0 {
                return ((cp as i32 + delta) & 0xffff) as u16;
            }
            let addr = id_range_offsets + i * 2 + range_offset + (cp - start) as usize * 2;
            let g = match u16_at(d, addr) {
                Ok(v) => v,
                Err(_) => return 0,
            };
            if g == 0 {
                return 0;
            }
            return ((g as i32 + delta) & 0xffff) as u16;
        }
        0
    }

    fn cmap12(&self, cp: u32) -> u16 {
        let sub = self.cmap_sub;
        let d = &self.data;
        let n_groups = match u32_at(d, sub + 12) {
            Ok(v) => v as usize,
            Err(_) => return 0,
        };
        let groups = sub + 16;
        for i in 0..n_groups {
            let g = groups + i * 12;
            let start = match u32_at(d, g) {
                Ok(v) => v,
                Err(_) => return 0,
            };
            let end = match u32_at(d, g + 4) {
                Ok(v) => v,
                Err(_) => return 0,
            };
            if cp < start || cp > end {
                continue;
            }
            let start_gid = match u32_at(d, g + 8) {
                Ok(v) => v,
                Err(_) => return 0,
            };
            return (start_gid + (cp - start)) as u16;
        }
        0
    }

    /// Contours of a glyph in font units, y up. Empty for space-like glyphs.
    pub fn glyph_contours(&self, gid: u16) -> Result<Vec<Contour>, Error> {
        self.glyph_contours_depth(gid, 0)
    }

    fn glyph_contours_depth(&self, gid: u16, depth: u32) -> Result<Vec<Contour>, Error> {
        if depth > 8 {
            return Err(Error("composite glyph nesting too deep".into()));
        }
        if let Some(v) = &self.variable {
            return v.contours(gid);
        }
        if let Some(cff) = &self.cff {
            return cff.contours(&self.data, gid);
        }
        let glyf = self.table("glyf").unwrap();
        let start = glyf.offset + self.loca(gid)?;
        let end = glyf.offset + if gid + 1 <= self.num_glyphs {
            self.loca(gid + 1)?
        } else {
            glyf.length
        };
        if end <= start {
            return Ok(Vec::new());
        }
        let d = self.data.clone();
        let slice = &d[start..end.min(d.len())];
        let n_contours = i16_at(slice, 0)?;
        if n_contours < 0 {
            return self.composite_contours(slice, depth);
        }
        self.simple_contours(slice, n_contours as usize)
    }

    fn simple_contours(&self, g: &[u8], n_contours: usize) -> Result<Vec<Contour>, Error> {
        let mut p = 10;
        let mut end_pts = Vec::with_capacity(n_contours);
        for i in 0..n_contours {
            end_pts.push(u16_at(g, p + i * 2)? as usize);
        }
        p += n_contours * 2;
        let instr_len = u16_at(g, p)? as usize;
        p += 2 + instr_len;

        let num_points = end_pts.last().map(|e| e + 1).unwrap_or(0);
        let mut flags = vec![0u8; num_points];
        let mut i = 0;
        while i < num_points {
            let f = u8_at(g, p)?;
            p += 1;
            flags[i] = f;
            i += 1;
            if f & 0x08 != 0 {
                let mut repeat = u8_at(g, p)?;
                p += 1;
                while repeat > 0 && i < num_points {
                    flags[i] = f;
                    i += 1;
                    repeat -= 1;
                }
            }
        }

        let mut xs = vec![0i32; num_points];
        let mut x = 0i32;
        for i in 0..num_points {
            let f = flags[i];
            if f & 0x02 != 0 {
                let v = u8_at(g, p)? as i32;
                p += 1;
                x += if f & 0x10 != 0 { v } else { -v };
            } else if f & 0x10 == 0 {
                x += i16_at(g, p)? as i32;
                p += 2;
            }
            xs[i] = x;
        }
        let mut ys = vec![0i32; num_points];
        let mut y = 0i32;
        for i in 0..num_points {
            let f = flags[i];
            if f & 0x04 != 0 {
                let v = u8_at(g, p)? as i32;
                p += 1;
                y += if f & 0x20 != 0 { v } else { -v };
            } else if f & 0x20 == 0 {
                y += i16_at(g, p)? as i32;
                p += 2;
            }
            ys[i] = y;
        }

        let mut contours = Vec::with_capacity(n_contours);
        let mut first = 0usize;
        for &last_pt in &end_pts {
            let mut pts = Vec::with_capacity(last_pt + 1 - first);
            for i in first..=last_pt {
                pts.push((xs[i] as f32, ys[i] as f32, flags[i] & 0x01 != 0));
            }
            first = last_pt + 1;
            if let Some(c) = normalize_contour(&pts) {
                contours.push(c);
            }
        }
        Ok(contours)
    }

    fn composite_contours(&self, g: &[u8], depth: u32) -> Result<Vec<Contour>, Error> {
        let mut p = 10;
        let mut out = Vec::new();
        loop {
            let flags = u16_at(g, p)?;
            let glyph_index = u16_at(g, p + 2)?;
            p += 4;

            let (arg1, arg2) = if flags & 0x0001 != 0 {
                let a = i16_at(g, p)? as f32;
                let b = i16_at(g, p + 2)? as f32;
                p += 4;
                (a, b)
            } else {
                // Byte args are signed even when they hold x/y offsets.
                let a = i8_at(g, p)? as f32;
                let b = i8_at(g, p + 1)? as f32;
                p += 2;
                (a, b)
            };

            let (dx, dy) = if flags & 0x0002 != 0 {
                (arg1, arg2)
            } else {
                // point matching: treat as offset (approximation used by many renderers
                // for accented Latin; a full implementation needs the component points)
                (arg1, arg2)
            };

            let (a, b, c, dd) = if flags & 0x0008 != 0 {
                let scale = i16_at(g, p)? as f32 / 16384.0;
                p += 2;
                (scale, 0.0, 0.0, scale)
            } else if flags & 0x0040 != 0 {
                let sx = i16_at(g, p)? as f32 / 16384.0;
                let sy = i16_at(g, p + 2)? as f32 / 16384.0;
                p += 4;
                (sx, 0.0, 0.0, sy)
            } else if flags & 0x0080 != 0 {
                let sx = i16_at(g, p)? as f32 / 16384.0;
                let s01 = i16_at(g, p + 2)? as f32 / 16384.0;
                let s10 = i16_at(g, p + 4)? as f32 / 16384.0;
                let sy = i16_at(g, p + 6)? as f32 / 16384.0;
                p += 8;
                (sx, s01, s10, sy)
            } else {
                (1.0, 0.0, 0.0, 1.0)
            };

            let parts = self.glyph_contours_depth(glyph_index, depth + 1)?;
            for mut contour in parts {
                let apply = |pt: [f32; 2]| -> [f32; 2] {
                    [pt[0] * a + pt[1] * c + dx, pt[0] * b + pt[1] * dd + dy]
                };
                contour.start = apply(contour.start);
                for seg in &mut contour.segs {
                    match seg {
                        Seg::Line(p0) => *p0 = apply(*p0),
                        Seg::Quad(p0, p1) => {
                            *p0 = apply(*p0);
                            *p1 = apply(*p1);
                        }
                    }
                }
                out.push(contour);
            }

            if flags & 0x0020 == 0 {
                break;
            }
        }
        Ok(out)
    }

    /// Family name from the `name` table: typographic family (nameID 16) when
    /// present, else nameID 1. Prefers the Windows UTF-16 record.
    ///
    /// The two differ in real fonts: static Inter weights store "Inter Medium"
    /// in nameID 1 with subfamily "Regular", and keep the family everyone
    /// actually sees ("Inter") in nameID 16.
    pub fn family_name(&self) -> Option<String> {
        self.name_string(&[16, 1])
    }

    /// Subfamily name: typographic subfamily (nameID 17) when present, else
    /// nameID 2. That is where "Medium"/"SemiBold"/"Bold" live for fonts that
    /// link their weights through RIBBI naming.
    pub fn subfamily_name(&self) -> Option<String> {
        self.name_string(&[17, 2])
    }

    fn name_string(&self, ids: &[u16]) -> Option<String> {
        let name = self.table("name")?;
        let count = u16_at(&self.data, name.offset + 2).ok()? as usize;
        let string_offset = u16_at(&self.data, name.offset + 4).ok()? as usize;
        let mut fallback = None;
        for &wanted in ids {
            for i in 0..count {
                let rec = name.offset + 6 + i * 12;
                let platform = u16_at(&self.data, rec).ok()?;
                let name_id = u16_at(&self.data, rec + 6).ok()?;
                let length = u16_at(&self.data, rec + 8).ok()? as usize;
                let off = u16_at(&self.data, rec + 10).ok()? as usize;
                if name_id != wanted {
                    continue;
                }
                let start = name.offset + string_offset + off;
                let Some(raw) = self.data.get(start..start + length) else {
                    continue;
                };
                let value = if platform == 3 || platform == 0 {
                    let mut s = String::new();
                    let mut k = 0;
                    while k + 1 < raw.len() {
                        let cu = u16::from_be_bytes([raw[k], raw[k + 1]]);
                        s.push(char::from_u32(cu as u32).unwrap_or('\u{fffd}'));
                        k += 2;
                    }
                    s
                } else {
                    String::from_utf8_lossy(raw).to_string()
                };
                let value = value.trim().to_string();
                if value.is_empty() {
                    continue;
                }
                if platform == 3 || platform == 0 {
                    return Some(value);
                }
                if fallback.is_none() {
                    fallback = Some(value);
                }
            }
            // Do not step down to the legacy id if the preferred one exists.
            if fallback.is_some() {
                return fallback;
            }
        }
        fallback
    }
}

/// Convert a TrueType point list into a contour of line/quadratic segments.
fn normalize_contour(pts: &[(f32, f32, bool)]) -> Option<Contour> {
    let n = pts.len();
    if n == 0 {
        return None;
    }

    let mut owned: Vec<(f32, f32, bool)> = pts.to_vec();
    // `position` returning `None` means every point is off-curve, which is legal
    // in TrueType. Fall through and synthesize an on-curve point between the
    // first two instead of giving up on the contour.
    let start_idx = match owned.iter().position(|p| p.2) {
        Some(i) => i,
        None => {
            let a = owned[0];
            let b = owned[1 % owned.len()];
            owned.insert(0, ((a.0 + b.0) / 2.0, (a.1 + b.1) / 2.0, true));
            0
        }
    };
    let n = owned.len();

    let mut seq: Vec<(f32, f32, bool)> = Vec::with_capacity(n + 1);
    for i in 0..=n {
        seq.push(owned[(start_idx + i) % n]);
    }

    let start = [seq[0].0, seq[0].1];
    let mut segs = Vec::new();
    let mut control: Option<(f32, f32)> = None;

    for &(px, py, on) in &seq[1..] {
        if on {
            if let Some((cx, cy)) = control.take() {
                segs.push(Seg::Quad([cx, cy], [px, py]));
            } else {
                segs.push(Seg::Line([px, py]));
            }
        } else {
            if let Some((cx, cy)) = control {
                let mid = ((cx + px) / 2.0, (cy + py) / 2.0);
                segs.push(Seg::Quad([cx, cy], [mid.0, mid.1]));
            }
            control = Some((px, py));
        }
    }
    if let Some((cx, cy)) = control {
        segs.push(Seg::Quad([cx, cy], start));
    }

    Some(Contour { start, segs })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn contour_bounds(c: &Contour) -> (f32, f32, f32, f32) {
        let (mut x0, mut x1) = (c.start[0], c.start[0]);
        let (mut y0, mut y1) = (c.start[1], c.start[1]);
        let mut hit = |p: [f32; 2]| {
            x0 = x0.min(p[0]);
            x1 = x1.max(p[0]);
            y0 = y0.min(p[1]);
            y1 = y1.max(p[1]);
        };
        for seg in &c.segs {
            match seg {
                Seg::Line(p) => hit(*p),
                Seg::Quad(p0, p1) => {
                    hit(*p0);
                    hit(*p1);
                }
            }
        }
        (x0, x1, y0, y1)
    }

    #[test]
    fn inter_dotted_i_dot_sits_over_stem() {
        // Inter composes 'i' from dotless-i plus a dot shifted by a signed
        // byte offset (-16, 0). Reading that byte unsigned threw the dot
        // ~250 units to the right and detached it from the stem.
        let font = TrueType::parse(include_bytes!("../../assets/fonts/Inter-Bold.ttf").to_vec()).unwrap();
        let gid = font.glyph_for_char('i').unwrap();
        let contours = font.glyph_contours(gid).unwrap();
        assert_eq!(contours.len(), 2, "Inter 'i' is a two-component composite");
        let mut stem = contour_bounds(&contours[0]);
        let mut dot = contour_bounds(&contours[1]);
        if stem.2 > dot.2 {
            std::mem::swap(&mut stem, &mut dot);
        }
        let stem_cx = (stem.0 + stem.1) / 2.0;
        let dot_cx = (dot.0 + dot.1) / 2.0;
        assert!(stem.3 < dot.2, "dot must sit above the stem: {:?} {:?}", stem, dot);
        assert!(
            (stem_cx - dot_cx).abs() < 60.0,
            "dot center {dot_cx} must sit over stem center {stem_cx} (stem={stem:?}, dot={dot:?})"
        );
    }

    /// Wrap standalone TrueType files into a `.ttc` collection: a `ttcf`
    /// header, one directory offset per face, then the files back to back with
    /// every table offset rebased to the start of the collection.
    fn build_ttc(fonts: &[&[u8]]) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(b"ttcf");
        out.extend_from_slice(&0x0001_0000u32.to_be_bytes());
        out.extend_from_slice(&(fonts.len() as u32).to_be_bytes());
        let mut at = 12 + 4 * fonts.len();
        for f in fonts {
            out.extend_from_slice(&(at as u32).to_be_bytes());
            at += f.len();
        }
        for f in fonts {
            let start = out.len();
            out.extend_from_slice(f);
            let num_tables = u16::from_be_bytes([f[4], f[5]]) as usize;
            for i in 0..num_tables {
                let rec = start + 12 + i * 16 + 8;
                let old = u32::from_be_bytes([out[rec], out[rec + 1], out[rec + 2], out[rec + 3]]);
                let new = old + start as u32;
                out[rec..rec + 4].copy_from_slice(&new.to_be_bytes());
            }
        }
        out
    }

    #[test]
    fn ttc_reads_first_face_with_kerning_and_outlines() {
        let regular = include_bytes!("../../assets/fonts/Inter-Regular.ttf");
        let bold = include_bytes!("../../assets/fonts/Inter-Bold.ttf");
        let ttc = build_ttc(&[regular.as_slice(), bold.as_slice()]);
        let font = TrueType::parse(ttc).unwrap();
        let plain_regular = TrueType::parse(regular.to_vec()).unwrap();
        let plain_bold = TrueType::parse(bold.to_vec()).unwrap();

        assert_eq!(font.family_name(), plain_regular.family_name());
        assert_eq!(font.subfamily_name().as_deref(), Some("Regular"));
        let ga = font.glyph_for_char('A').unwrap();
        let gv = font.glyph_for_char('V').unwrap();
        assert_eq!(font.advance_width(ga), plain_regular.advance_width(ga));
        assert_ne!(
            font.advance_width(ga),
            plain_bold.advance_width(ga),
            "the collection must resolve face 0, not face 1"
        );
        assert_eq!(font.kern(ga, gv), plain_regular.kern(ga, gv));
        assert!(font.kern(ga, gv).is_some(), "GPOS kern must survive the rebased offsets");
        assert_eq!(
            font.glyph_contours(ga).unwrap(),
            plain_regular.glyph_contours(ga).unwrap()
        );
        assert_eq!(font.num_glyphs, plain_regular.num_glyphs);
    }

    #[test]
    fn ttc_takes_the_face_the_header_points_at() {
        let regular = include_bytes!("../../assets/fonts/Inter-Regular.ttf");
        let bold = include_bytes!("../../assets/fonts/Inter-Bold.ttf");
        // Bold first: the first face of the collection is now Bold.
        let ttc = build_ttc(&[bold.as_slice(), regular.as_slice()]);
        let font = TrueType::parse(ttc).unwrap();
        let plain_bold = TrueType::parse(bold.to_vec()).unwrap();
        assert_eq!(font.subfamily_name().as_deref(), Some("Bold"));
        assert_eq!(
            font.advance_width(font.glyph_for_char('A').unwrap()),
            plain_bold.advance_width(plain_bold.glyph_for_char('A').unwrap())
        );
    }

    #[test]
    fn ttc_rejects_empty_and_truncated_collections() {
        let mut zero = b"ttcf".to_vec();
        zero.extend_from_slice(&0x0001_0000u32.to_be_bytes());
        zero.extend_from_slice(&0u32.to_be_bytes());
        zero.extend_from_slice(&0u32.to_be_bytes());
        assert!(TrueType::parse(zero).is_err());

        // One face, but its directory offset points past the end of the file.
        let mut past = b"ttcf".to_vec();
        past.extend_from_slice(&0x0001_0000u32.to_be_bytes());
        past.extend_from_slice(&1u32.to_be_bytes());
        past.extend_from_slice(&16u32.to_be_bytes());
        past.extend_from_slice(&[0u8; 8]);
        assert!(TrueType::parse(past).is_err());
    }

    #[test]
    fn reads_first_face_of_system_ttc_if_present() {
        // Cambria (face 0 = Cambria, face 1 = Cambria Math), TrueType outlines.
        let path = r"C:\Windows\Fonts\cambria.ttc";
        let Ok(bytes) = std::fs::read(path) else {
            eprintln!("skipping: {path} not available");
            return;
        };
        let font = TrueType::parse(bytes).unwrap();
        assert_eq!(font.family_name().as_deref(), Some("Cambria"));
        let gid = font.glyph_for_char('A').unwrap();
        assert!(!font.glyph_contours(gid).unwrap().is_empty());
        assert!(font.advance_width(gid) > 0.0);
        // Accented composite glyph.
        let gid = font.glyph_for_char('é').unwrap();
        assert!(font.glyph_contours(gid).unwrap().len() >= 2);
    }

    #[test]
    fn reads_segoe_ui_if_present() {
        let path = r"C:\Windows\Fonts\segoeui.ttf";
        let Ok(bytes) = std::fs::read(path) else {
            eprintln!("skipping: {path} not available");
            return;
        };
        let font = TrueType::parse(bytes).unwrap();
        assert_eq!(font.units_per_em, 2048);
        assert_eq!(font.family_name().as_deref(), Some("Segoe UI"));

        let gid = font.glyph_for_char('A').unwrap();
        let contours = font.glyph_contours(gid).unwrap();
        assert!(!contours.is_empty());
        assert!(font.advance_width(gid) > 0.0);

        // Composites (accented letters) must resolve too.
        let gid = font.glyph_for_char('é').unwrap();
        let contours = font.glyph_contours(gid).unwrap();
        assert!(contours.len() >= 2, "accent composite should have 2+ contours");
    }

    #[test]
    fn cff_otf_reads_outlines_subroutines_and_kerning() {
        // Source Sans 3 Regular subset (OFL), glyphs .notdef A T V o eacute.
        // Its charstrings call both global and local subroutines; expected
        // bounds and advances come from fontTools on the same file.
        let bytes = include_bytes!("../../assets/fonts/SourceSans3-Regular-subset.otf");
        assert_eq!(&bytes[0..4], b"OTTO");
        let font = TrueType::parse(bytes.to_vec()).unwrap();
        assert_eq!(font.units_per_em, 1000);
        assert_eq!(font.family_name().as_deref(), Some("Source Sans 3"));
        assert_eq!(font.subfamily_name().as_deref(), Some("Regular"));
        assert_eq!(font.num_glyphs, 6);

        // (char, advance, bounds x0 y0 x1 y1 from fontTools)
        let expected: &[(char, f32, [f32; 4])] = &[
            ('A', 544.0, [3.0, 0.0, 541.0, 656.0]),
            ('V', 515.0, [0.0, 0.0, 515.0, 656.0]),
            ('T', 536.0, [28.0, 0.0, 508.0, 656.0]),
            ('o', 542.0, [46.0, -12.0, 496.0, 498.0]),
            ('é', 496.0, [45.0, -12.0, 458.0, 735.0]),
        ];
        for &(ch, advance, want) in expected {
            let gid = font.glyph_for_char(ch).unwrap_or_else(|| panic!("no cmap entry for {ch}"));
            assert_eq!(font.advance_width(gid), advance, "advance of {ch}");
            let contours = font.glyph_contours(gid).unwrap();
            assert!(!contours.is_empty(), "{ch} has outlines");
            // Exact bounds of lines and quadratic segments (CFF cubics were
            // subdivided to quadratics within 0.3 units at 1000 upm).
            let mut lo = [f32::MAX; 2];
            let mut hi = [f32::MIN; 2];
            let hit = |lo: &mut [f32; 2], hi: &mut [f32; 2], p: [f32; 2]| {
                lo[0] = lo[0].min(p[0]);
                lo[1] = lo[1].min(p[1]);
                hi[0] = hi[0].max(p[0]);
                hi[1] = hi[1].max(p[1]);
            };
            for c in &contours {
                let mut cur = c.start;
                hit(&mut lo, &mut hi, cur);
                for seg in &c.segs {
                    match seg {
                        Seg::Line(p) => {
                            hit(&mut lo, &mut hi, *p);
                            cur = *p;
                        }
                        Seg::Quad(ctrl, p) => {
                            hit(&mut lo, &mut hi, *p);
                            for axis in 0..2 {
                                let (a, b, e) = (cur[axis], ctrl[axis], p[axis]);
                                let den = a - 2.0 * b + e;
                                if den.abs() > 1e-6 {
                                    let t = (a - b) / den;
                                    if t > 0.0 && t < 1.0 {
                                        let u = 1.0 - t;
                                        let v = u * u * a + 2.0 * u * t * b + t * t * e;
                                        lo[axis] = lo[axis].min(v);
                                        hi[axis] = hi[axis].max(v);
                                    }
                                }
                            }
                            cur = *p;
                        }
                    }
                }
            }
            let got = [lo[0], lo[1], hi[0], hi[1]];
            for k in 0..4 {
                assert!(
                    (got[k] - want[k]).abs() < 1.0,
                    "{ch} bounds {got:?} vs fontTools {want:?}"
                );
            }
        }

        // GPOS `kern` feature carried over by the subset: A/V -14, A/T -55,
        // T/o -66, V/V +10; the class matrix covers o/A with a zero adjustment.
        let pair = |a: char, b: char| {
            font.kern(font.glyph_for_char(a).unwrap(), font.glyph_for_char(b).unwrap())
        };
        assert_eq!(pair('A', 'V'), Some(-14));
        assert_eq!(pair('A', 'T'), Some(-55));
        assert_eq!(pair('T', 'o'), Some(-66));
        assert_eq!(pair('V', 'V'), Some(10));
        assert_eq!(pair('o', 'A'), Some(0));

        // A CFF2 (variable) table is rejected with a clear message instead of
        // being read as CFF 1. Tag "CFF " -> "CFF2" keeps the same table size.
        let mut cff2 = bytes.to_vec();
        let num_tables = u16::from_be_bytes([bytes[4], bytes[5]]) as usize;
        let rec = (0..num_tables)
            .map(|i| 12 + i * 16)
            .find(|&r| &bytes[r..r + 4] == b"CFF ")
            .expect("subset has a CFF table record");
        cff2[rec..rec + 4].copy_from_slice(b"CFF2");
        let err = match TrueType::parse(cff2) {
            Ok(_) => panic!("CFF2 must be rejected"),
            Err(e) => e.to_string(),
        };
        assert!(err.contains("CFF2"), "unexpected error: {err}");
    }

    #[test]
    fn woff_and_woff2_unwrap_to_the_same_font() {
        // Same Source Sans 3 subset saved as OTF, WOFF 1.0 and WOFF 2.0 by
        // fontTools (the WOFF2 is CFF-flavored, so the decoder must preserve
        // OTTO + CFF, not assume glyf outlines).
        let otf = TrueType::parse(
            include_bytes!("../../assets/fonts/SourceSans3-Regular-subset.otf").to_vec(),
        )
        .unwrap();
        for (label, bytes) in [
            ("woff", &include_bytes!("../../assets/fonts/SourceSans3-Regular-subset.woff")[..]),
            ("woff2", &include_bytes!("../../assets/fonts/SourceSans3-Regular-subset.woff2")[..]),
        ] {
            let font = TrueType::parse(bytes.to_vec()).unwrap_or_else(|e| panic!("{label}: {e}"));
            assert_eq!(font.family_name().as_deref(), Some("Source Sans 3"), "{label}");
            assert_eq!(font.subfamily_name().as_deref(), Some("Regular"), "{label}");
            assert_eq!(font.units_per_em, 1000, "{label}");
            assert_eq!(font.num_glyphs, 6, "{label}");
            for ch in ['A', 'T', 'V', 'o', '\u{e9}'] {
                let a = otf.glyph_for_char(ch).unwrap();
                let b = font.glyph_for_char(ch).unwrap_or_else(|| panic!("{label}: no {ch}"));
                assert_eq!(font.advance_width(b), otf.advance_width(a), "{label} advance {ch}");
                assert_eq!(
                    font.glyph_contours(b).unwrap(),
                    otf.glyph_contours(a).unwrap(),
                    "{label} outlines of {ch}"
                );
            }
            let pair = |f: &TrueType, x: char, y: char| {
                f.kern(f.glyph_for_char(x).unwrap(), f.glyph_for_char(y).unwrap())
            };
            assert_eq!(pair(&font, 'A', 'V'), Some(-14), "{label} kern A/V");
            assert_eq!(pair(&font, 'T', 'o'), Some(-66), "{label} kern T/o");
        }

        // A damaged container fails with a readable error, never a panic.
        for (label, bytes) in [
            ("woff", &include_bytes!("../../assets/fonts/SourceSans3-Regular-subset.woff")[..40]),
            ("woff2", &include_bytes!("../../assets/fonts/SourceSans3-Regular-subset.woff2")[..40]),
        ] {
            let err = match TrueType::parse(bytes.to_vec()) {
                Ok(_) => panic!("{label}: truncated container must fail"),
                Err(e) => e.to_string(),
            };
            assert!(err.contains("WOFF"), "{label}: unexpected error: {err}");
        }
    }

    #[test]
    fn variable_font_instances_match_static_weight_files() {
        // Source Sans 3 (OFL) cut down to 9 glyphs by fontTools from Google
        // Fonts' files: one variable WOFF2 (wght 200..900, default 200
        // "ExtraLight") and the static 400 and 700 instances Google serves.
        // Instancing the variable file at 400 and 700 must reproduce the
        // static files: outlines, advances and variable GPOS kerning.
        let variable = include_bytes!("../../assets/fonts/SourceSans3-Variable-subset.woff2");
        let default = TrueType::parse(variable.to_vec()).unwrap();
        let regular = TrueType::parse_weighted(variable.to_vec(), Some(400.0)).unwrap();
        let bold = TrueType::parse_weighted(variable.to_vec(), Some(700.0)).unwrap();
        let chars = [' ', 'A', 'T', 'V', 'a', 'e', 'o', '.'];
        for (w, bytes) in [
            (400.0f32, &include_bytes!("../../assets/fonts/SourceSans3-Wght400-subset.ttf")[..]),
            (700.0f32, &include_bytes!("../../assets/fonts/SourceSans3-Wght700-subset.ttf")[..]),
        ] {
            let v = TrueType::parse_weighted(variable.to_vec(), Some(w)).unwrap();
            let s = TrueType::parse(bytes.to_vec()).unwrap();
            for ch in chars {
                let gv = v.glyph_for_char(ch).unwrap();
                let gs = s.glyph_for_char(ch).unwrap();
                assert_eq!(v.advance_width(gv), s.advance_width(gs), "w{w} advance {ch}");
                assert_eq!(
                    v.glyph_contours(gv).unwrap(),
                    s.glyph_contours(gs).unwrap(),
                    "w{w} contours {ch}"
                );
            }
            let mut pairs = 0;
            for gx in 0..v.num_glyphs {
                for gy in 0..v.num_glyphs {
                    assert_eq!(v.kern(gx, gy), s.kern(gx, gy), "w{w} kern {gx}/{gy}");
                    pairs += 1;
                }
            }
            assert_eq!(pairs, 81);
        }

        // The axis really moves: 400 is not the 200 default and 700 is not 400.
        let a = |f: &TrueType| f.glyph_for_char('A').unwrap();
        assert_ne!(
            default.glyph_contours(a(&default)).unwrap(),
            regular.glyph_contours(a(&regular)).unwrap()
        );
        assert_ne!(
            regular.glyph_contours(a(&regular)).unwrap(),
            bold.glyph_contours(a(&bold)).unwrap()
        );
        // Variable kerning follows the weight (base GPOS values differ).
        let av = |f: &TrueType| f.kern(a(f), f.glyph_for_char('V').unwrap());
        assert_ne!(av(&regular), av(&bold));
        // Unknown weight requests clamp to the axis range instead of failing.
        assert!(TrueType::parse_weighted(variable.to_vec(), Some(50.0)).is_ok());
        assert!(TrueType::parse_weighted(variable.to_vec(), Some(2000.0)).is_ok());
    }
}
