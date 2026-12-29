//! CFF (version 1) outlines for OpenType fonts with PostScript charstrings.
//!
//! Reads the `CFF ` table: INDEX structures, Top DICT, Private DICTs, local and
//! global subroutines, CID `FDArray`/`FDSelect`, and runs Type 2 charstrings.
//! Cubic curves are converted to quadratic segments (the only curve kind the
//! glyph blob format carries) by recursive subdivision until the approximation
//! error is below a small fraction of an em.
//!
//! Not supported: CFF2 (variable fonts) and the deprecated `seac` accent syntax
//! in `endchar` (the base and accent glyphs are not composed).

use super::{i16_at, u16_at, u32_at, u8_at, Contour, Error, Seg};

/// One font dictionary: a plain CFF font has one, a CID-keyed font one per FD.
#[derive(Debug, Clone)]
struct FontDict {
    local_subrs: Vec<(usize, usize)>,
    /// FontMatrix `[a b c d e f]`: glyph space → text space (em).
    matrix: [f32; 6],
}

pub struct CffFont {
    /// Charstring byte ranges, absolute offsets into the font file.
    charstrings: Vec<(usize, usize)>,
    global_subrs: Vec<(usize, usize)>,
    font_dicts: Vec<FontDict>,
    /// One font-dict index per glyph (CID fonts); empty means all use 0.
    fd_select: Vec<u8>,
    upm: f32,
}

fn be_u16(d: &[u8], at: usize) -> Option<u16> {
    u16_at(d, at).ok()
}

fn be_i16(d: &[u8], at: usize) -> Option<i16> {
    i16_at(d, at).ok()
}

fn be_u32(d: &[u8], at: usize) -> Option<u32> {
    u32_at(d, at).ok()
}

/// Parse a CFF INDEX starting at `at`: returns its entries as `(start, len)`
/// absolute ranges and the offset just past the INDEX.
fn parse_index(d: &[u8], at: usize) -> Option<(Vec<(usize, usize)>, usize)> {
    let count = be_u16(d, at)? as usize;
    if count == 0 {
        return Some((Vec::new(), at.checked_add(2)?));
    }
    let off_size = u8_at(d, at + 2).ok()? as usize;
    if !(1..=4).contains(&off_size) {
        return None;
    }
    let offsets_at = at.checked_add(3)?;
    let read_off = |i: usize| -> Option<usize> {
        let p = offsets_at.checked_add(i.checked_mul(off_size)?)?;
        let mut v = 0usize;
        for k in 0..off_size {
            v = (v << 8) | u8_at(d, p.checked_add(k)?).ok()? as usize;
        }
        Some(v)
    };
    let data_base = offsets_at.checked_add((count + 1).checked_mul(off_size)?)?;
    if read_off(0)? != 1 {
        return None;
    }
    // CFF offsets are 1-based from the byte before the data.
    let data0 = data_base.checked_sub(1)?;
    let mut entries = Vec::with_capacity(count);
    let mut prev = 1usize;
    for i in 1..=count {
        let off = read_off(i)?;
        if off < prev {
            return None;
        }
        let start = data0.checked_add(prev)?;
        let end = data0.checked_add(off)?;
        if end > d.len() {
            return None;
        }
        entries.push((start, end - start));
        prev = off;
    }
    let end_of_index = data0.checked_add(prev)?;
    Some((entries, end_of_index))
}

/// Parse a DICT into `(operator, operands)` pairs. Two-byte operators
/// (`12 x`) are returned as `0x0c00 | x`.
fn parse_dict(d: &[u8], start: usize, len: usize) -> Result<Vec<(u16, Vec<f32>)>, Error> {
    let end = start
        .checked_add(len)
        .ok_or_else(|| Error("CFF DICT out of bounds".into()))?;
    if end > d.len() {
        return Err(Error("CFF DICT out of bounds".into()));
    }
    let mut out = Vec::new();
    let mut stack: Vec<f32> = Vec::new();
    let mut i = start;
    while i < end {
        let b0 = d[i];
        if b0 >= 32 || b0 == 28 || b0 == 29 || b0 == 30 {
            let (v, n) = dict_number(d, i, end)?;
            stack.push(v);
            i += n;
            continue;
        }
        i += 1;
        let op = if b0 == 12 {
            if i >= end {
                return Err(Error("CFF DICT truncated".into()));
            }
            let b1 = d[i];
            i += 1;
            0x0c00 | b1 as u16
        } else {
            b0 as u16
        };
        out.push((op, std::mem::take(&mut stack)));
        // Guard against absurd operand piles (malformed fonts) growing forever.
        if stack.capacity() > 64 {
            stack.shrink_to(8);
        }
    }
    Ok(out)
}

fn dict_number(d: &[u8], at: usize, end: usize) -> Result<(f32, usize), Error> {
    let b0 = d[at];
    let need = |n: usize| -> Result<(), Error> {
        if at + n > end {
            Err(Error("CFF DICT number truncated".into()))
        } else {
            Ok(())
        }
    };
    match b0 {
        28 => {
            need(3)?;
            Ok((be_i16(d, at + 1).ok_or_else(|| Error("CFF DICT".into()))? as f32, 3))
        }
        29 => {
            need(5)?;
            let v = be_u32(d, at + 1).ok_or_else(|| Error("CFF DICT".into()))? as i32;
            Ok((v as f32, 5))
        }
        30 => {
            // Real number: nibbles until 0xf. 0xa '.', 0xb 'E', 0xc 'E-', 0xe '-'.
            let mut s = String::new();
            let mut i = at + 1;
            'outer: loop {
                if i >= end {
                    return Err(Error("CFF DICT real truncated".into()));
                }
                let byte = d[i];
                i += 1;
                for nib in [byte >> 4, byte & 0x0f] {
                    match nib {
                        0..=9 => s.push((b'0' + nib) as char),
                        0xa => s.push('.'),
                        0xb => s.push('E'),
                        0xc => s.push_str("E-"),
                        0xe => s.push('-'),
                        0xf => break 'outer,
                        _ => return Err(Error("CFF DICT real has reserved nibble".into())),
                    }
                }
            }
            let v: f32 = s
                .parse()
                .map_err(|_| Error(format!("CFF DICT real `{s}` is not a number")))?;
            Ok((v, i - at))
        }
        32..=246 => Ok(((b0 as i32 - 139) as f32, 1)),
        247..=250 => {
            need(2)?;
            Ok((((b0 as i32 - 247) * 256 + d[at + 1] as i32 + 108) as f32, 2))
        }
        251..=254 => {
            need(2)?;
            Ok(((-(b0 as i32 - 251) * 256 - d[at + 1] as i32 - 108) as f32, 2))
        }
        _ => Err(Error(format!("CFF DICT bad number byte {b0:#x}"))),
    }
}

fn last_arg(args: &[f32]) -> Option<f32> {
    args.last().copied()
}

struct PrivateInfo {
    local_subrs: Vec<(usize, usize)>,
}

fn parse_private(d: &[u8], start: usize, size: usize) -> Result<PrivateInfo, Error> {
    let ops = parse_dict(d, start, size)?;
    let mut local_subrs = Vec::new();
    for (op, args) in &ops {
        if *op == 19 {
            if let Some(rel) = last_arg(args) {
                if rel > 0.0 {
                    let at = start
                        .checked_add(rel as usize)
                        .ok_or_else(|| Error("CFF Subrs offset overflow".into()))?;
                    let (subrs, _) = parse_index(d, at)
                        .ok_or_else(|| Error("CFF Subrs INDEX is damaged".into()))?;
                    local_subrs = subrs;
                }
            }
        }
    }
    Ok(PrivateInfo { local_subrs })
}

fn private_range(args: &[f32]) -> Option<(usize, usize)> {
    if args.len() >= 2 {
        let size = args[args.len() - 2];
        let offset = args[args.len() - 1];
        if size >= 0.0 && offset >= 0.0 {
            return Some((size as usize, offset as usize));
        }
    }
    None
}

/// Parse the `CFF ` table at `cff_offset` inside a font whose `head` declares
/// `units_per_em`.
pub fn parse(data: &[u8], cff_offset: usize, units_per_em: u16) -> Result<CffFont, Error> {
    let bad = |what: &str| Error(format!("CFF table is damaged ({what})"));
    let major = u8_at(data, cff_offset).map_err(|_| bad("header"))?;
    if major != 1 {
        return Err(Error(format!(
            "CFF version {major} is not supported (only CFF 1 outlines)"
        )));
    }
    let hdr_size = u8_at(data, cff_offset + 2).map_err(|_| bad("header"))? as usize;
    if hdr_size < 4 {
        return Err(bad("header size"));
    }
    let (_, after_names) =
        parse_index(data, cff_offset + hdr_size).ok_or_else(|| bad("Name INDEX"))?;
    let (top_dicts, after_top) = parse_index(data, after_names).ok_or_else(|| bad("Top DICT"))?;
    let (_, after_strings) = parse_index(data, after_top).ok_or_else(|| bad("String INDEX"))?;
    let (global_subrs, _) =
        parse_index(data, after_strings).ok_or_else(|| bad("Global Subr INDEX"))?;
    let top = *top_dicts.first().ok_or_else(|| bad("empty Top DICT INDEX"))?;
    let top_ops = parse_dict(data, top.0, top.1)?;

    let mut charstrings_rel: Option<usize> = None;
    let mut private: Option<(usize, usize)> = None;
    let mut matrix: [f32; 6] = [0.001, 0.0, 0.0, 0.001, 0.0, 0.0];
    let mut fdarray_rel: Option<usize> = None;
    let mut fdselect_rel: Option<usize> = None;
    for (op, args) in &top_ops {
        match *op {
            17 => charstrings_rel = last_arg(args).map(|v| v.max(0.0) as usize),
            18 => private = private_range(args),
            0x0c07 => {
                if args.len() >= 6 {
                    matrix = [args[0], args[1], args[2], args[3], args[4], args[5]];
                }
            }
            0x0c24 => fdarray_rel = last_arg(args).map(|v| v.max(0.0) as usize),
            0x0c25 => fdselect_rel = last_arg(args).map(|v| v.max(0.0) as usize),
            _ => {}
        }
    }

    let cs_at = cff_offset
        .checked_add(charstrings_rel.ok_or_else(|| bad("no CharStrings operator"))?)
        .ok_or_else(|| bad("CharStrings offset"))?;
    let (charstrings, _) =
        parse_index(data, cs_at).ok_or_else(|| bad("CharStrings INDEX"))?;
    if charstrings.is_empty() {
        return Err(bad("no charstrings"));
    }

    let mut font_dicts: Vec<FontDict> = Vec::new();
    let mut fd_select: Vec<u8> = Vec::new();

    // A CID-keyed font lists its font dictionaries in FDArray and picks one per
    // glyph through FDSelect; every other font has the single Private DICT of
    // the Top DICT.
    if let (Some(fda_rel), Some(fds_rel)) = (fdarray_rel, fdselect_rel) {
        let fda_at = cff_offset
            .checked_add(fda_rel)
            .ok_or_else(|| bad("FDArray offset"))?;
        let (fd_dicts, _) = parse_index(data, fda_at).ok_or_else(|| bad("FDArray INDEX"))?;
        for fd in fd_dicts {
            let ops = parse_dict(data, fd.0, fd.1)?;
            let mut fd_matrix = matrix;
            let mut fd_private: Option<(usize, usize)> = None;
            for (op, args) in &ops {
                match *op {
                    18 => fd_private = private_range(args),
                    0x0c07 => {
                        if args.len() >= 6 {
                            fd_matrix = [args[0], args[1], args[2], args[3], args[4], args[5]];
                        }
                    }
                    _ => {}
                }
            }
            let local_subrs = match fd_private {
                Some((size, off)) => {
                    let at = cff_offset
                        .checked_add(off)
                        .ok_or_else(|| bad("Private DICT offset"))?;
                    parse_private(data, at, size)?.local_subrs
                }
                None => Vec::new(),
            };
            font_dicts.push(FontDict {
                local_subrs,
                matrix: fd_matrix,
            });
        }
        if font_dicts.is_empty() {
            return Err(bad("empty FDArray"));
        }
        let fds_at = cff_offset
            .checked_add(fds_rel)
            .ok_or_else(|| bad("FDSelect offset"))?;
        fd_select = parse_fd_select(data, fds_at, charstrings.len())
            .ok_or_else(|| bad("FDSelect"))?;
    } else {
        let local_subrs = match private {
            Some((size, off)) => {
                let at = cff_offset
                    .checked_add(off)
                    .ok_or_else(|| bad("Private DICT offset"))?;
                parse_private(data, at, size)?.local_subrs
            }
            None => Vec::new(),
        };
        font_dicts.push(FontDict {
            local_subrs,
            matrix,
        });
    }

    Ok(CffFont {
        charstrings,
        global_subrs,
        font_dicts,
        fd_select,
        upm: units_per_em as f32,
    })
}

fn parse_fd_select(d: &[u8], at: usize, n_glyphs: usize) -> Option<Vec<u8>> {
    let format = u8_at(d, at).ok()?;
    match format {
        0 => {
            let mut out = Vec::with_capacity(n_glyphs);
            for g in 0..n_glyphs {
                out.push(u8_at(d, at + 1 + g).ok()?);
            }
            Some(out)
        }
        3 => {
            let n_ranges = be_u16(d, at + 1)? as usize;
            let ranges_at = at + 3;
            let sentinel = be_u16(d, ranges_at + n_ranges * 3)? as usize;
            let mut out = vec![0u8; n_glyphs];
            for r in 0..n_ranges {
                let rec = ranges_at + r * 3;
                let first = be_u16(d, rec)? as usize;
                let fd = u8_at(d, rec + 2).ok()?;
                let next = if r + 1 < n_ranges {
                    be_u16(d, rec + 3)? as usize
                } else {
                    sentinel
                };
                for g in first..next.min(n_glyphs) {
                    out[g] = fd;
                }
            }
            Some(out)
        }
        _ => None,
    }
}

/// Approximate a cubic Bezier `p0..p3` with quadratic segments, subdividing
/// until the single-quadratic error bound is under `tol`.
pub(super) fn cubic_to_quads(
    p0: [f32; 2],
    p1: [f32; 2],
    p2: [f32; 2],
    p3: [f32; 2],
    tol: f32,
    depth: u32,
    out: &mut Vec<([f32; 2], [f32; 2])>,
) {
    // The best single-quadratic control point and the max deviation bound
    // sqrt(3)/36 * |third difference|.
    let dx = p0[0] - 3.0 * p1[0] + 3.0 * p2[0] - p3[0];
    let dy = p0[1] - 3.0 * p1[1] + 3.0 * p2[1] - p3[1];
    let err = (dx * dx + dy * dy).sqrt() * 0.048_112_5;
    if err <= tol || depth >= 12 {
        let q = [
            (3.0 * p1[0] - p0[0] + 3.0 * p2[0] - p3[0]) * 0.25,
            (3.0 * p1[1] - p0[1] + 3.0 * p2[1] - p3[1]) * 0.25,
        ];
        out.push((q, p3));
        return;
    }
    let mid = |a: [f32; 2], b: [f32; 2]| [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
    let p01 = mid(p0, p1);
    let p12 = mid(p1, p2);
    let p23 = mid(p2, p3);
    let p012 = mid(p01, p12);
    let p123 = mid(p12, p23);
    let p0123 = mid(p012, p123);
    cubic_to_quads(p0, p01, p012, p0123, tol, depth + 1, out);
    cubic_to_quads(p0123, p123, p23, p3, tol, depth + 1, out);
}

enum Flow {
    Continue,
    Return,
    End,
}

struct Interp<'a> {
    data: &'a [u8],
    global_subrs: &'a [(usize, usize)],
    local_subrs: &'a [(usize, usize)],
    matrix: [f32; 6],
    upm: f32,
    tol: f32,
    stack: Vec<f32>,
    trans: [f32; 32],
    x: f32,
    y: f32,
    cur: Option<Contour>,
    out: Vec<Contour>,
    n_stems: usize,
    width_done: bool,
    rng: u32,
}

impl<'a> Interp<'a> {
    fn tp(&self, x: f32, y: f32) -> [f32; 2] {
        let m = &self.matrix;
        [
            (m[0] * x + m[2] * y + m[4]) * self.upm,
            (m[1] * x + m[3] * y + m[5]) * self.upm,
        ]
    }

    fn close_contour(&mut self) {
        if let Some(c) = self.cur.take() {
            if !c.segs.is_empty() {
                self.out.push(c);
            }
        }
    }

    fn move_to(&mut self, x: f32, y: f32) {
        self.close_contour();
        self.cur = Some(Contour {
            start: self.tp(x, y),
            segs: Vec::new(),
        });
    }

    fn ensure_started(&mut self) {
        if self.cur.is_none() {
            let (x, y) = (self.x, self.y);
            self.move_to(x, y);
        }
    }

    fn line_to(&mut self, x: f32, y: f32) {
        self.ensure_started();
        let p = self.tp(x, y);
        if let Some(c) = &mut self.cur {
            c.segs.push(Seg::Line(p));
        }
    }

    fn curve_to(&mut self, c1: (f32, f32), c2: (f32, f32), p3: (f32, f32)) {
        self.ensure_started();
        let p0 = self.tp(self.x, self.y);
        let c1 = self.tp(c1.0, c1.1);
        let c2 = self.tp(c2.0, c2.1);
        let p3 = self.tp(p3.0, p3.1);
        let mut quads = Vec::new();
        cubic_to_quads(p0, c1, c2, p3, self.tol, 0, &mut quads);
        if let Some(c) = &mut self.cur {
            for (ctrl, end) in quads {
                c.segs.push(Seg::Quad(ctrl, end));
            }
        }
    }

    fn rrcurve(&mut self, dx1: f32, dy1: f32, dx2: f32, dy2: f32, dx3: f32, dy3: f32) {
        let c1 = (self.x + dx1, self.y + dy1);
        let c2 = (c1.0 + dx2, c1.1 + dy2);
        let end = (c2.0 + dx3, c2.1 + dy3);
        self.curve_to(c1, c2, end);
        self.x = end.0;
        self.y = end.1;
    }

    fn take_stack(&mut self) -> Vec<f32> {
        std::mem::take(&mut self.stack)
    }

    /// Pop the operand stack for an operator that ends the optional glyph
    /// width (first stack-clearing operator of a charstring). `even_odd` is
    /// the parity the operator's own operands have: 0 for `rmoveto`, stems and
    /// `endchar`, 1 for `hmoveto` and `vmoveto`. When the count parity differs
    /// the first argument is the width delta and is dropped.
    fn pop_all_width(&mut self, even_odd: bool) -> Vec<f32> {
        let mut args = std::mem::take(&mut self.stack);
        if !self.width_done {
            self.width_done = true;
            if !args.is_empty() && ((args.len() % 2 == 1) != even_odd) {
                args.remove(0);
            }
        }
        args
    }

    fn subr_bias(count: usize) -> i32 {
        if count < 1240 {
            107
        } else if count < 33900 {
            1131
        } else {
            32768
        }
    }

    fn call_subr(
        &mut self,
        code: &[u8],
        i: &mut usize,
        global: bool,
        depth: u32,
    ) -> Result<Flow, Error> {
        let raw = self
            .stack
            .pop()
            .ok_or_else(|| Error("CFF callsubr without index".into()))?;
        let (table, bias) = if global {
            (self.global_subrs, Self::subr_bias(self.global_subrs.len()))
        } else {
            (self.local_subrs, Self::subr_bias(self.local_subrs.len()))
        };
        let idx = raw as i32 + bias;
        if idx < 0 || idx as usize >= table.len() {
            return Err(Error(format!("CFF subroutine index {idx} out of range")));
        }
        let (start, len) = table[idx as usize];
        let end = start
            .checked_add(len)
            .filter(|e| *e <= self.data.len())
            .ok_or_else(|| Error("CFF subroutine out of bounds".into()))?;
        let slice_end = end;
        // `self` is borrowed mutably by run; copy the small subroutine range.
        let _ = (code, i);
        let sub = &self.data[start..slice_end];
        // Safety of aliasing: `sub` borrows self.data immutably while run needs
        // &mut self. Copy the subroutine bytes (subroutines are tiny).
        let owned = sub.to_vec();
        let flow = self.run(&owned, depth + 1)?;
        match flow {
            Flow::Return | Flow::Continue => Ok(Flow::Continue),
            Flow::End => Ok(Flow::End),
        }
    }

    fn run(&mut self, code: &[u8], depth: u32) -> Result<Flow, Error> {
        if depth > 12 {
            return Err(Error("CFF subroutine nesting too deep".into()));
        }
        let mut i = 0usize;
        while i < code.len() {
            let b0 = code[i];
            if b0 >= 32 || b0 == 28 || b0 == 255 {
                let (v, n) = charstring_number(code, i)?;
                if self.stack.len() < 513 {
                    self.stack.push(v);
                }
                i += n;
                continue;
            }
            i += 1;
            let op: u16 = if b0 == 12 {
                if i >= code.len() {
                    return Err(Error("CFF charstring truncated".into()));
                }
                let b1 = code[i];
                i += 1;
                0x0c00 | b1 as u16
            } else {
                b0 as u16
            };
            match op {
                // hstem, vstem, hstemhm, vstemhm
                1 | 3 | 18 | 23 => {
                    let args = self.pop_all_width(false);
                    self.n_stems += args.len() / 2;
                }
                // hintmask, cntrmask: stem args (if any) then the mask bytes
                19 | 20 => {
                    let args = self.pop_all_width(false);
                    self.n_stems += args.len() / 2;
                    let mask = (self.n_stems + 7) / 8;
                    if i + mask > code.len() {
                        return Err(Error("CFF hintmask runs past the charstring".into()));
                    }
                    i += mask;
                }
                // rmoveto
                21 => {
                    let args = self.pop_all_width(false);
                    if args.len() < 2 {
                        return Err(Error("CFF rmoveto needs 2 operands".into()));
                    }
                    self.x += args[args.len() - 2];
                    self.y += args[args.len() - 1];
                    let (x, y) = (self.x, self.y);
                    self.move_to(x, y);
                }
                // hmoveto
                22 => {
                    let args = self.pop_all_width(true);
                    let dx = *args.last().ok_or_else(|| Error("CFF hmoveto needs 1 operand".into()))?;
                    self.x += dx;
                    let (x, y) = (self.x, self.y);
                    self.move_to(x, y);
                }
                // vmoveto
                4 => {
                    let args = self.pop_all_width(true);
                    let dy = *args.last().ok_or_else(|| Error("CFF vmoveto needs 1 operand".into()))?;
                    self.y += dy;
                    let (x, y) = (self.x, self.y);
                    self.move_to(x, y);
                }
                // rlineto
                5 => {
                    let args = self.take_stack();
                    let mut k = 0;
                    while k + 1 < args.len() {
                        self.x += args[k];
                        self.y += args[k + 1];
                        let (x, y) = (self.x, self.y);
                        self.line_to(x, y);
                        k += 2;
                    }
                }
                // hlineto (6) / vlineto (7): alternating axes
                6 | 7 => {
                    let args = self.take_stack();
                    let mut horizontal = op == 6;
                    for a in args {
                        if horizontal {
                            self.x += a;
                        } else {
                            self.y += a;
                        }
                        let (x, y) = (self.x, self.y);
                        self.line_to(x, y);
                        horizontal = !horizontal;
                    }
                }
                // rrcurveto
                8 => {
                    let args = self.take_stack();
                    let mut k = 0;
                    while k + 5 < args.len() {
                        self.rrcurve(args[k], args[k + 1], args[k + 2], args[k + 3], args[k + 4], args[k + 5]);
                        k += 6;
                    }
                }
                // callsubr (10) / return (11)
                10 => {
                    if let Flow::End = self.call_subr(code, &mut i, false, depth)? {
                        return Ok(Flow::End);
                    }
                }
                11 => return Ok(Flow::Return),
                // escape operators
                0x0c0c => {
                    // div
                    let b = self.stack.pop().ok_or_else(|| Error("CFF div".into()))?;
                    let a = self.stack.pop().ok_or_else(|| Error("CFF div".into()))?;
                    self.stack.push(if b != 0.0 { a / b } else { 0.0 });
                }
                0x0c0e => {
                    // neg
                    if let Some(a) = self.stack.pop() {
                        self.stack.push(-a);
                    }
                }
                0x0c03 => {
                    // and
                    let b = self.stack.pop().unwrap_or(0.0);
                    let a = self.stack.pop().unwrap_or(0.0);
                    self.stack.push(if a != 0.0 && b != 0.0 { 1.0 } else { 0.0 });
                }
                0x0c04 => {
                    // or
                    let b = self.stack.pop().unwrap_or(0.0);
                    let a = self.stack.pop().unwrap_or(0.0);
                    self.stack.push(if a != 0.0 || b != 0.0 { 1.0 } else { 0.0 });
                }
                0x0c05 => {
                    // not
                    let a = self.stack.pop().unwrap_or(0.0);
                    self.stack.push(if a == 0.0 { 1.0 } else { 0.0 });
                }
                0x0c09 => {
                    // abs
                    if let Some(a) = self.stack.pop() {
                        self.stack.push(a.abs());
                    }
                }
                0x0c0a => {
                    // add
                    let b = self.stack.pop().unwrap_or(0.0);
                    let a = self.stack.pop().unwrap_or(0.0);
                    self.stack.push(a + b);
                }
                0x0c0b => {
                    // sub
                    let b = self.stack.pop().unwrap_or(0.0);
                    let a = self.stack.pop().unwrap_or(0.0);
                    self.stack.push(a - b);
                }
                0x0c0f => {
                    // eq
                    let b = self.stack.pop().unwrap_or(0.0);
                    let a = self.stack.pop().unwrap_or(0.0);
                    self.stack.push(if a == b { 1.0 } else { 0.0 });
                }
                0x0c12 => {
                    // drop
                    self.stack.pop();
                }
                0x0c14 => {
                    // put
                    let idx = self.stack.pop().unwrap_or(0.0) as i32;
                    let val = self.stack.pop().unwrap_or(0.0);
                    if (0..32).contains(&idx) {
                        self.trans[idx as usize] = val;
                    }
                }
                0x0c15 => {
                    // get
                    let idx = self.stack.pop().unwrap_or(0.0) as i32;
                    let val = if (0..32).contains(&idx) {
                        self.trans[idx as usize]
                    } else {
                        0.0
                    };
                    self.stack.push(val);
                }
                0x0c16 => {
                    // ifelse: s1 s2 v1 v2 -> s1 if v1 <= v2 else s2
                    let v2 = self.stack.pop().unwrap_or(0.0);
                    let v1 = self.stack.pop().unwrap_or(0.0);
                    let s2 = self.stack.pop().unwrap_or(0.0);
                    let s1 = self.stack.pop().unwrap_or(0.0);
                    self.stack.push(if v1 <= v2 { s1 } else { s2 });
                }
                0x0c17 => {
                    // random: deterministic value in (0, 1]
                    self.rng = self.rng.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                    let v = ((self.rng >> 8) as f32 + 1.0) / 16_777_217.0;
                    self.stack.push(v);
                }
                0x0c18 => {
                    // mul
                    let b = self.stack.pop().unwrap_or(0.0);
                    let a = self.stack.pop().unwrap_or(0.0);
                    self.stack.push(a * b);
                }
                0x0c1a => {
                    // sqrt
                    if let Some(a) = self.stack.pop() {
                        self.stack.push(a.max(0.0).sqrt());
                    }
                }
                0x0c1b => {
                    // dup
                    if let Some(&a) = self.stack.last() {
                        self.stack.push(a);
                    }
                }
                0x0c1c => {
                    // exch
                    let n = self.stack.len();
                    if n >= 2 {
                        self.stack.swap(n - 1, n - 2);
                    }
                }
                0x0c1d => {
                    // index
                    let idx = self.stack.pop().unwrap_or(0.0) as i32;
                    let n = self.stack.len() as i32;
                    let at = if idx < 0 { n - 1 } else { n - 1 - idx };
                    let v = if at >= 0 && (at as usize) < self.stack.len() {
                        self.stack[at as usize]
                    } else {
                        0.0
                    };
                    self.stack.push(v);
                }
                0x0c1e => {
                    // roll: n j roll
                    let j = self.stack.pop().unwrap_or(0.0) as i32;
                    let n = self.stack.pop().unwrap_or(0.0) as i32;
                    let n = n.max(0) as usize;
                    if n > 0 && n <= self.stack.len() {
                        let start = self.stack.len() - n;
                        let shift = j.rem_euclid(n as i32) as usize;
                        self.stack[start..].rotate_right(shift);
                    }
                }
                // endchar
                14 => {
                    let args = self.pop_all_width(false);
                    // 4 extra args are the deprecated seac form; the base and
                    // accent glyphs are not composed (see module docs).
                    let _ = args;
                    self.close_contour();
                    return Ok(Flow::End);
                }
                // rcurveline
                24 => {
                    let args = self.take_stack();
                    if args.len() < 8 {
                        return Err(Error("CFF rcurveline needs 8+ operands".into()));
                    }
                    let n = args.len();
                    let mut k = 0;
                    while k + 5 < n - 2 {
                        self.rrcurve(args[k], args[k + 1], args[k + 2], args[k + 3], args[k + 4], args[k + 5]);
                        k += 6;
                    }
                    self.x += args[n - 2];
                    self.y += args[n - 1];
                    let (x, y) = (self.x, self.y);
                    self.line_to(x, y);
                }
                // rlinecurve
                25 => {
                    let args = self.take_stack();
                    let n = args.len();
                    if n < 8 {
                        return Err(Error("CFF rlinecurve needs 8+ operands".into()));
                    }
                    let mut k = 0;
                    while k + 1 < n - 6 {
                        self.x += args[k];
                        self.y += args[k + 1];
                        let (x, y) = (self.x, self.y);
                        self.line_to(x, y);
                        k += 2;
                    }
                    self.rrcurve(args[n - 6], args[n - 5], args[n - 4], args[n - 3], args[n - 2], args[n - 1]);
                }
                // vvcurveto
                26 => {
                    let args = self.take_stack();
                    let mut k = 0;
                    let mut dx1 = 0.0;
                    if args.len() % 2 == 1 {
                        dx1 = args.get(0).copied().unwrap_or(0.0);
                        k = 1;
                    }
                    while k + 3 < args.len() {
                        self.rrcurve(dx1, args[k], args[k + 1], args[k + 2], 0.0, args[k + 3]);
                        dx1 = 0.0;
                        k += 4;
                    }
                }
                // hhcurveto
                27 => {
                    let args = self.take_stack();
                    let mut k = 0;
                    let mut dy1 = 0.0;
                    if args.len() % 2 == 1 {
                        dy1 = args.get(0).copied().unwrap_or(0.0);
                        k = 1;
                    }
                    while k + 3 < args.len() {
                        self.rrcurve(args[k], dy1, args[k + 1], args[k + 2], args[k + 3], 0.0);
                        dy1 = 0.0;
                        k += 4;
                    }
                }
                // vhcurveto (30) / hvcurveto (31)
                30 | 31 => {
                    let args = self.take_stack();
                    let mut k = 0;
                    let mut horizontal = op == 31;
                    while args.len() - k >= 4 {
                        let a = args[k];
                        let b = args[k + 1];
                        let c = args[k + 2];
                        let d = args[k + 3];
                        k += 4;
                        let extra = if args.len() - k == 1 {
                            let e = args[k];
                            k += 1;
                            e
                        } else {
                            0.0
                        };
                        // The optional final operand extends the axis of the
                        // last control point: dx3 for hvcurveto, dy3 for
                        // vhcurveto (Type 2 spec, alternating curve operators).
                        if horizontal {
                            self.rrcurve(a, 0.0, b, c, extra, d);
                        } else {
                            self.rrcurve(0.0, a, b, c, d, extra);
                        }
                        horizontal = !horizontal;
                    }
                }
                // callgsubr
                29 => {
                    if let Flow::End = self.call_subr(code, &mut i, true, depth)? {
                        return Ok(Flow::End);
                    }
                }
                // hflex (12 34)
                0x0c22 => {
                    let a = self.take_stack();
                    if a.len() < 7 {
                        return Err(Error("CFF hflex needs 7 operands".into()));
                    }
                    self.rrcurve(a[0], 0.0, a[1], a[2], a[3], 0.0);
                    self.rrcurve(a[4], 0.0, a[5], -a[2], a[6], 0.0);
                }
                // flex (12 35)
                0x0c23 => {
                    let a = self.take_stack();
                    if a.len() < 13 {
                        return Err(Error("CFF flex needs 13 operands".into()));
                    }
                    self.rrcurve(a[0], a[1], a[2], a[3], a[4], a[5]);
                    self.rrcurve(a[6], a[7], a[8], a[9], a[10], a[11]);
                }
                // hflex1 (12 36)
                0x0c24 => {
                    let a = self.take_stack();
                    if a.len() < 9 {
                        return Err(Error("CFF hflex1 needs 9 operands".into()));
                    }
                    let dy6 = -(a[1] + a[3] + a[7]);
                    self.rrcurve(a[0], a[1], a[2], a[3], a[4], 0.0);
                    self.rrcurve(a[5], 0.0, a[6], a[7], a[8], dy6);
                }
                // flex1 (12 37)
                0x0c25 => {
                    let a = self.take_stack();
                    if a.len() < 11 {
                        return Err(Error("CFF flex1 needs 11 operands".into()));
                    }
                    let dx = a[0] + a[2] + a[4] + a[6] + a[8];
                    let dy = a[1] + a[3] + a[5] + a[7] + a[9];
                    let (dx6, dy6) = if dx.abs() > dy.abs() {
                        (a[10], -dy)
                    } else {
                        (-dx, a[10])
                    };
                    self.rrcurve(a[0], a[1], a[2], a[3], a[4], a[5]);
                    self.rrcurve(a[6], a[7], a[8], a[9], dx6, dy6);
                }
                // dotsection (12 0) and unknown/vendor operators are ignored.
                _ => {}
            }
        }
        Ok(Flow::Continue)
    }
}

/// Decode one Type 2 charstring number at `at`; returns value and byte count.
fn charstring_number(code: &[u8], at: usize) -> Result<(f32, usize), Error> {
    let trunc = || Error("CFF charstring number truncated".into());
    let b0 = code[at];
    match b0 {
        28 => {
            if at + 3 > code.len() {
                return Err(trunc());
            }
            let v = i16::from_be_bytes([code[at + 1], code[at + 2]]);
            Ok((v as f32, 3))
        }
        32..=246 => Ok(((b0 as i32 - 139) as f32, 1)),
        247..=250 => {
            if at + 2 > code.len() {
                return Err(trunc());
            }
            Ok((((b0 as i32 - 247) * 256 + code[at + 1] as i32 + 108) as f32, 2))
        }
        251..=254 => {
            if at + 2 > code.len() {
                return Err(trunc());
            }
            Ok(((-(b0 as i32 - 251) * 256 - code[at + 1] as i32 - 108) as f32, 2))
        }
        255 => {
            if at + 5 > code.len() {
                return Err(trunc());
            }
            let v = i32::from_be_bytes([code[at + 1], code[at + 2], code[at + 3], code[at + 4]]);
            Ok((v as f32 / 65536.0, 5))
        }
        _ => Err(Error(format!("CFF charstring bad number byte {b0:#x}"))),
    }
}

impl CffFont {
    pub fn glyph_count(&self) -> usize {
        self.charstrings.len()
    }

    /// Contours of glyph `gid` in font units (y up).
    pub fn contours(&self, data: &[u8], gid: u16) -> Result<Vec<Contour>, Error> {
        let &(start, len) = self
            .charstrings
            .get(gid as usize)
            .ok_or_else(|| Error(format!("glyph id {gid} is outside the CFF CharStrings")))?;
        let end = start
            .checked_add(len)
            .filter(|e| *e <= data.len())
            .ok_or_else(|| Error("CFF charstring out of bounds".into()))?;
        let fd = self
            .fd_select
            .get(gid as usize)
            .map(|&f| f as usize)
            .unwrap_or(0);
        let dict = self
            .font_dicts
            .get(fd)
            .or_else(|| self.font_dicts.first())
            .ok_or_else(|| Error("CFF font has no font dictionary".into()))?;
        let mut interp = Interp {
            data,
            global_subrs: &self.global_subrs,
            local_subrs: &dict.local_subrs,
            matrix: dict.matrix,
            upm: self.upm,
            // 0.3 design units at 1000 upm ≈ 0.0003 em, 0.03 px at 100 px.
            tol: 0.0003 * self.upm,
            stack: Vec::new(),
            trans: [0.0; 32],
            x: 0.0,
            y: 0.0,
            cur: None,
            out: Vec::new(),
            n_stems: 0,
            width_done: false,
            rng: 0x1234_5678,
        };
        let code = &data[start..end];
        if code.is_empty() {
            return Ok(Vec::new());
        }
        // Run on a copy so the interpreter can call subroutines without
        // holding a borrow of `self.data` across `&mut self`.
        let owned = code.to_vec();
        interp.run(&owned, 0)?;
        interp.close_contour();
        Ok(interp.out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn index_parsing_handles_empty_and_single_entry() {
        // Empty INDEX: just count = 0.
        assert_eq!(parse_index(&[0, 0], 0).unwrap().0.len(), 0);
        // One entry "ab": count=1, offSize=1, offsets [1, 3], data "ab".
        let buf = [0u8, 1, 1, 1, 3, b'a', b'b'];
        let (entries, end) = parse_index(&buf, 0).unwrap();
        assert_eq!(entries, vec![(5, 2)]);
        assert_eq!(end, 7);
        // Offsets must start at 1 and be non-decreasing.
        let bad = [0u8, 1, 1, 2, 3, b'a', b'b'];
        assert!(parse_index(&bad, 0).is_none());
    }

    #[test]
    fn dict_numbers_cover_integers_reals_and_long_ints() {
        // 139 -> 0; 107 -> -32; 247,0 -> 108; 251,0 -> -108; 28 0xff 0x38 -> -200.
        let dict = [139u8, 107, 247, 0, 251, 0, 28, 0xff, 0x38, 29, 0xff, 0xff, 0xff, 0x9c, 17];
        let ops = parse_dict(&dict, 0, dict.len()).unwrap();
        assert_eq!(ops.len(), 1);
        assert_eq!(ops[0].0, 17);
        assert_eq!(ops[0].1, vec![0.0, -32.0, 108.0, -108.0, -200.0, -100.0]);
        // Real: 1.5e2 = nibbles 1, a, 5, b, 2, f -> bytes 0x1a 0x5b 0x2f.
        let real = parse_dict(&[30, 0x1a, 0x5b, 0x2f, 17], 0, 5).unwrap();
        assert_eq!(real[0].1, vec![150.0]);
    }

    #[test]
    fn cubic_approximation_stays_within_tolerance() {
        // A quarter circle of radius 100 (standard cubic control distance).
        let k = 55.228;
        let quads: Vec<([f32; 2], [f32; 2])> = Vec::new();
        let mut out = quads;
        cubic_to_quads([100.0, 0.0], [100.0, k], [k, 100.0], [0.0, 100.0], 0.05, 0, &mut out);
        assert!(!out.is_empty() && out.len() <= 16);
        // Sample the cubic and check the nearest point on the quadratic chain.
        let cubic = |t: f32| -> [f32; 2] {
            let u = 1.0 - t;
            let p = |a: f32, b: f32, c: f32, d: f32| {
                u * u * u * a + 3.0 * u * u * t * b + 3.0 * u * t * t * c + t * t * t * d
            };
            [p(100.0, 100.0, k, 0.0), p(0.0, k, 100.0, 100.0)]
        };
        let mut worst = 0.0f32;
        let mut prev = [100.0, 0.0];
        // Each quadratic covers an equal slice of the cubic's parameter range.
        let slice = 1.0 / out.len() as f32;
        for (k, (q, end)) in out.iter().enumerate() {
            for s in 1..20 {
                let f = s as f32 / 20.0;
                let u = 1.0 - f;
                let pt = [
                    u * u * prev[0] + 2.0 * u * f * q[0] + f * f * end[0],
                    u * u * prev[1] + 2.0 * u * f * q[1] + f * f * end[1],
                ];
                let c = cubic((k as f32 + f) * slice);
                let d = ((pt[0] - c[0]).powi(2) + (pt[1] - c[1]).powi(2)).sqrt();
                worst = worst.max(d);
            }
            prev = *end;
        }
        assert!(worst < 0.06, "cubic vs quad chain deviation {worst}");
    }
}
