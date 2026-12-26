//! Glyph outlines → Figma's glyph blob format.
//!
//! ```text
//! 0x00  end of current subpath (also valid as a leading opcode)
//! 0x01  moveTo   + 2 floats
//! 0x02  lineTo   + 2 floats
//! 0x03  quadTo   + 4 floats (control, end)
//! ```
//!
//! Coordinates are float32 in em units with y pointing up. Every contour must
//! explicitly return to its first point before the terminating `0x00`; Figma
//! will not close it for us.

use crate::font::Contour;

pub const OP_END: u8 = 0x00;
pub const OP_MOVE: u8 = 0x01;
pub const OP_LINE: u8 = 0x02;
pub const OP_QUAD: u8 = 0x03;

/// Encode contours (font units) into a Figma glyph blob, normalising by
/// `units_per_em`.
pub fn encode_glyph(contours: &[Contour], units_per_em: f32) -> Vec<u8> {
    let mut out = Vec::new();
    out.push(OP_END);

    for contour in contours {
        if contour.segs.is_empty() {
            continue;
        }
        let start = [
            contour.start[0] / units_per_em,
            contour.start[1] / units_per_em,
        ];
        out.push(OP_MOVE);
        push_point(&mut out, start);

        let mut last = start;
        for seg in &contour.segs {
            match seg {
                crate::font::Seg::Line(p) => {
                    let p = [p[0] / units_per_em, p[1] / units_per_em];
                    out.push(OP_LINE);
                    push_point(&mut out, p);
                    last = p;
                }
                crate::font::Seg::Quad(c, p) => {
                    let c = [c[0] / units_per_em, c[1] / units_per_em];
                    let p = [p[0] / units_per_em, p[1] / units_per_em];
                    out.push(OP_QUAD);
                    push_point(&mut out, c);
                    push_point(&mut out, p);
                    last = p;
                }
            }
        }

        if (last[0] - start[0]).abs() > 1e-6 || (last[1] - start[1]).abs() > 1e-6 {
            out.push(OP_LINE);
            push_point(&mut out, start);
        }
        out.push(OP_END);
    }

    out
}

fn push_point(out: &mut Vec<u8>, p: [f32; 2]) {
    out.extend_from_slice(&p[0].to_le_bytes());
    out.extend_from_slice(&p[1].to_le_bytes());
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::font::TrueType;

    #[test]
    fn segoe_glyph_blob_is_well_formed() {
        let Ok(bytes) = std::fs::read(r"C:\Windows\Fonts\segoeui.ttf") else {
            return;
        };
        let font = TrueType::parse(bytes).unwrap();
        let gid = font.glyph_for_char('H').unwrap();
        let contours = font.glyph_contours(gid).unwrap();
        let blob = encode_glyph(&contours, font.units_per_em as f32);

        assert_eq!(blob[0], OP_END);
        assert_eq!(blob[1], OP_MOVE);
        assert!(blob.len() > 4 * 2);
        // Blob must end with a close opcode.
        assert_eq!(*blob.last().unwrap(), OP_END);

        // Every opcode must be followed by the right number of coordinate bytes.
        let mut i = 0;
        while i < blob.len() {
            let op = blob[i];
            i += 1;
            let floats = match op {
                OP_END => 0,
                OP_MOVE | OP_LINE => 2,
                OP_QUAD => 4,
                other => panic!("unexpected opcode {other:#x} at {}", i - 1),
            };
            i += floats * 4;
        }
        assert_eq!(i, blob.len());
    }
}
