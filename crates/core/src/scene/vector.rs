//! Figma vector networks (`vectorData.vectorNetworkBlob`).
//!
//! A `VECTOR` node carries its geometry in a binary blob referenced by index
//! from `vectorData.vectorNetworkBlob`:
//!
//! ```text
//! u32 vertexCount, u32 segmentCount, u32 regionCount        (12 bytes)
//! vertex  (12 B): u32 styleID(0), f32 x, f32 y
//! segment (28 B): u32 styleID(0), u32 startVertex, f32 tStartX, f32 tStartY,
//!                 u32 endVertex, f32 tEndX, f32 tEndY
//! region: u32 (styleID << 1) | windingBit, u32 loopCount,
//!         loopCount x { u32 segCount, u32 segIndex[segCount] }
//! u32 0                                                     (trailing word)
//! ```
//!
//! Coordinates are node-local pixels (same units as the node `size`). Tangents
//! are offsets relative to their vertex, in the same units — not normalised.
//! A segment with both tangents zero is a straight line. A region's loops list
//! **segment indices** in traversal order, each a closed chain of segments:
//! the fixture sample closes loop `0..15` with segment `15 -> 16` where vertex
//! `16` duplicates vertex `0`; Figma's own SVG paste closes `3 -> 0` directly.
//! The region word's low bit is `1` for non-zero and `0` for even-odd winding
//! (the fixture sample is word `1`, a Figma Desktop even-odd paste is word
//! `0`); the upper bits are a style override id, 0 here. Layout from the
//! `VECTOR` node in `fixtures/template/figma-message.zst` and a Figma Desktop
//! SVG paste; see `docs/VECTOR-NODES.md`.

use crate::kiwi::bytes::{err, Result};

/// One vertex: a point in node-local pixels.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Vertex {
    pub x: f32,
    pub y: f32,
}

/// A segment from `start` to `end` with cubic handle offsets relative to the
/// respective vertex. Zero offsets make a straight line.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Segment {
    pub start: u32,
    pub t_start: (f32, f32),
    pub end: u32,
    pub t_end: (f32, f32),
}

/// A filled region: one or more closed loops of segment indices, filled with
/// `winding_rule` (`0` non-zero, `1` even-odd — the kiwi `WindingRule` enum).
#[derive(Debug, Clone, PartialEq)]
pub struct Region {
    pub winding_rule: u32,
    pub loops: Vec<Vec<u32>>,
}

/// A whole vector network, independent of the binary blob.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct VectorNetwork {
    pub vertices: Vec<Vertex>,
    pub segments: Vec<Segment>,
    pub regions: Vec<Region>,
}

impl VectorNetwork {
    /// Encode to the blob layout above.
    pub fn encode(&self) -> Vec<u8> {
        let mut out =
            Vec::with_capacity(12 + 12 * self.vertices.len() + 28 * self.segments.len() + 4);
        out.extend_from_slice(&(self.vertices.len() as u32).to_le_bytes());
        out.extend_from_slice(&(self.segments.len() as u32).to_le_bytes());
        out.extend_from_slice(&(self.regions.len() as u32).to_le_bytes());
        for v in &self.vertices {
            out.extend_from_slice(&0u32.to_le_bytes());
            out.extend_from_slice(&v.x.to_le_bytes());
            out.extend_from_slice(&v.y.to_le_bytes());
        }
        for s in &self.segments {
            out.extend_from_slice(&0u32.to_le_bytes());
            out.extend_from_slice(&s.start.to_le_bytes());
            out.extend_from_slice(&s.t_start.0.to_le_bytes());
            out.extend_from_slice(&s.t_start.1.to_le_bytes());
            out.extend_from_slice(&s.end.to_le_bytes());
            out.extend_from_slice(&s.t_end.0.to_le_bytes());
            out.extend_from_slice(&s.t_end.1.to_le_bytes());
        }
        for r in &self.regions {
            // styleID 0 in the upper bits; low bit 1 = non-zero, 0 = even-odd.
            let word: u32 = if r.winding_rule == 0 { 1 } else { 0 };
            out.extend_from_slice(&word.to_le_bytes());
            out.extend_from_slice(&(r.loops.len() as u32).to_le_bytes());
            for lp in &r.loops {
                out.extend_from_slice(&(lp.len() as u32).to_le_bytes());
                for &i in lp {
                    out.extend_from_slice(&i.to_le_bytes());
                }
            }
        }
        out.extend_from_slice(&0u32.to_le_bytes());
        out
    }

    /// Decode from the blob layout. Returns an error on truncated data or
    /// indices out of range.
    pub fn decode(bytes: &[u8]) -> Result<Self> {
        let mut r = Reader::new(bytes);
        let vertex_count = r.u32()? as usize;
        let segment_count = r.u32()? as usize;
        let region_count = r.u32()? as usize;
        let mut vertices = Vec::with_capacity(vertex_count.min(4096));
        for _ in 0..vertex_count {
            let _flag = r.u32()?;
            let x = r.f32()?;
            let y = r.f32()?;
            vertices.push(Vertex { x, y });
        }
        let mut segments = Vec::with_capacity(segment_count.min(4096));
        for _ in 0..segment_count {
            let _flag = r.u32()?;
            let start = r.u32()?;
            let sx = r.f32()?;
            let sy = r.f32()?;
            let end = r.u32()?;
            let ex = r.f32()?;
            let ey = r.f32()?;
            segments.push(Segment {
                start,
                t_start: (sx, sy),
                end,
                t_end: (ex, ey),
            });
        }
        let mut regions = Vec::with_capacity(region_count.min(1024));
        for _ in 0..region_count {
            let word = r.u32()?;
            let winding_rule = if word & 1 == 1 { 0 } else { 1 };
            let loop_count = r.u32()? as usize;
            let mut loops = Vec::with_capacity(loop_count.min(256));
            for _ in 0..loop_count {
                let n = r.u32()? as usize;
                let mut lp = Vec::with_capacity(n.min(4096));
                for _ in 0..n {
                    lp.push(r.u32()?);
                }
                loops.push(lp);
            }
            regions.push(Region {
                winding_rule,
                loops,
            });
        }
        // Trailing word is 0 in every observed blob; tolerate its absence.
        if r.remaining() >= 4 {
            let _tail = r.u32()?;
        }
        let net = Self {
            vertices,
            segments,
            regions,
        };
        net.validate()?;
        Ok(net)
    }

    /// Check that every index is in range and that each region loop is a
    /// closed chain of segments. Figma's reader traps on a network that breaks
    /// these rules (a loop listing a vertex index, or a chain that never comes
    /// back to its start), so a network that fails this must never be emitted.
    pub fn validate(&self) -> Result<()> {
        let nv = self.vertices.len();
        for s in &self.segments {
            if s.start as usize >= nv || s.end as usize >= nv {
                return err("vector network segment index out of range");
            }
        }
        for rg in &self.regions {
            if rg.loops.is_empty() {
                return err("vector network region has no loops");
            }
            for lp in &rg.loops {
                if lp.is_empty() {
                    return err("vector network loop has no segments");
                }
                for &i in lp {
                    if i as usize >= self.segments.len() {
                        return err("vector network region segment index out of range");
                    }
                }
                for (k, &i) in lp.iter().enumerate() {
                    let a = self.segments[i as usize];
                    let b = self.segments[lp[(k + 1) % lp.len()] as usize];
                    // A closed chain may end on a duplicated vertex, so the
                    // joint is compared by position, not by index.
                    if self.vertices[a.end as usize] != self.vertices[b.start as usize] {
                        return err("vector network loop is not a closed chain of segments");
                    }
                }
            }
        }
        Ok(())
    }

    /// Bounding box of the vertices as `(min_x, min_y, max_x, max_y)`.
    pub fn bounds(&self) -> Option<(f32, f32, f32, f32)> {
        let mut it = self.vertices.iter();
        let first = it.next()?;
        let (mut x0, mut y0, mut x1, mut y1) = (first.x, first.y, first.x, first.y);
        for v in it {
            x0 = x0.min(v.x);
            y0 = y0.min(v.y);
            x1 = x1.max(v.x);
            y1 = y1.max(v.y);
        }
        Some((x0, y0, x1, y1))
    }
}

/// A tiny little-endian reader for the fixed-width blob words.
struct Reader<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> Reader<'a> {
    fn new(bytes: &'a [u8]) -> Self {
        Self { bytes, pos: 0 }
    }
    fn remaining(&self) -> usize {
        self.bytes.len().saturating_sub(self.pos)
    }
    fn take(&mut self, n: usize) -> Result<&'a [u8]> {
        if self.remaining() < n {
            return err("vector network blob truncated");
        }
        let s = &self.bytes[self.pos..self.pos + n];
        self.pos += n;
        Ok(s)
    }
    fn u32(&mut self) -> Result<u32> {
        let b = self.take(4)?;
        Ok(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    }
    fn f32(&mut self) -> Result<f32> {
        let b = self.take(4)?;
        Ok(f32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn square_network_round_trips() {
        let net = VectorNetwork {
            vertices: vec![
                Vertex { x: 0.0, y: 0.0 },
                Vertex { x: 10.0, y: 0.0 },
                Vertex { x: 10.0, y: 10.0 },
                Vertex { x: 0.0, y: 10.0 },
                Vertex { x: 0.0, y: 0.0 },
            ],
            segments: vec![
                Segment {
                    start: 0,
                    t_start: (0.0, 0.0),
                    end: 1,
                    t_end: (0.0, 0.0),
                },
                Segment {
                    start: 1,
                    t_start: (0.0, 0.0),
                    end: 2,
                    t_end: (0.0, 0.0),
                },
                Segment {
                    start: 2,
                    t_start: (0.0, 0.0),
                    end: 3,
                    t_end: (0.0, 0.0),
                },
                Segment {
                    start: 3,
                    t_start: (0.0, 0.0),
                    end: 4,
                    t_end: (0.0, 0.0),
                },
            ],
            regions: vec![Region {
                winding_rule: 0,
                loops: vec![vec![0, 1, 2, 3]],
            }],
        };
        let blob = net.encode();
        assert_eq!(blob.len(), 12 + 12 * 5 + 28 * 4 + 8 + 4 + 16 + 4);
        assert_eq!(VectorNetwork::decode(&blob).unwrap(), net);
        assert_eq!(net.bounds(), Some((0.0, 0.0, 10.0, 10.0)));
    }

    #[test]
    fn validate_rejects_loops_that_are_not_closed_segment_chains() {
        let mut net = VectorNetwork {
            vertices: vec![
                Vertex { x: 0.0, y: 0.0 },
                Vertex { x: 10.0, y: 0.0 },
                Vertex { x: 10.0, y: 10.0 },
                Vertex { x: 0.0, y: 0.0 },
            ],
            segments: vec![
                Segment {
                    start: 0,
                    t_start: (0.0, 0.0),
                    end: 1,
                    t_end: (0.0, 0.0),
                },
                Segment {
                    start: 1,
                    t_start: (0.0, 0.0),
                    end: 2,
                    t_end: (0.0, 0.0),
                },
                Segment {
                    start: 2,
                    t_start: (0.0, 0.0),
                    end: 3,
                    t_end: (0.0, 0.0),
                },
            ],
            regions: vec![Region {
                winding_rule: 0,
                loops: vec![vec![0, 1, 2]],
            }],
        };
        assert!(net.validate().is_ok());
        // A loop listing a vertex index past the segment table (the old hole
        // bug: loop [5,6,7,8] with only 8 segments) must be rejected.
        net.regions = vec![Region {
            winding_rule: 1,
            loops: vec![vec![0, 1, 2, 3]],
        }];
        assert!(net.validate().is_err());
        assert!(VectorNetwork::decode(&net.encode()).is_err());
        // An open chain is not a loop.
        net.regions = vec![Region {
            winding_rule: 0,
            loops: vec![vec![0, 1]],
        }];
        assert!(net.validate().is_err());
        // Even-odd clears the low bit of the region word, non-zero sets it.
        let region_at = 12 + 12 * 4 + 28 * 3;
        net.regions = vec![Region {
            winding_rule: 1,
            loops: vec![vec![0, 1, 2]],
        }];
        let blob = net.encode();
        assert_eq!(u32::from_le_bytes(blob[region_at..region_at + 4].try_into().unwrap()), 0);
        assert_eq!(VectorNetwork::decode(&blob).unwrap().regions[0].winding_rule, 1);
        net.regions = vec![Region {
            winding_rule: 0,
            loops: vec![vec![0, 1, 2]],
        }];
        let blob = net.encode();
        assert_eq!(u32::from_le_bytes(blob[region_at..region_at + 4].try_into().unwrap()), 1);
        assert_eq!(VectorNetwork::decode(&blob).unwrap().regions[0].winding_rule, 0);
    }

    #[test]
    fn decode_rejects_truncated_and_out_of_range() {
        assert!(VectorNetwork::decode(&[1, 0, 0]).is_err());
        let mut net = VectorNetwork {
            vertices: vec![Vertex { x: 0.0, y: 0.0 }],
            segments: vec![Segment {
                start: 0,
                t_start: (0.0, 0.0),
                end: 3,
                t_end: (0.0, 0.0),
            }],
            regions: vec![],
        };
        assert!(VectorNetwork::decode(&net.encode()).is_err());
        net.segments[0].end = 0;
        assert!(VectorNetwork::decode(&net.encode()).is_ok());
    }
}
