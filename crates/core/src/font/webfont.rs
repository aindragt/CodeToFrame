//! Web font containers: WOFF 1.0 and WOFF 2.0 -> plain sfnt bytes.
//!
//! Pages almost never serve bare TTF/OTF; `@font-face` points at WOFF2 (brotli,
//! usually with transformed `glyf`/`loca` tables) or WOFF (zlib per table).
//! Both are unwrapped here before [`super::TrueType::parse`] reads tables, so
//! every existing outline/kerning path works unchanged.
//!
//! - WOFF 1.0 is just a table directory plus zlib-compressed tables; rebuilt
//!   with fresh checksums (including `head.checkSumAdjustment`).
//! - WOFF 2.0 is decoded by the pure-Rust `woff2-patched` crate (brotli + glyf
//!   reconstruction, TrueType, CFF and collections).

use super::{u16_at, u32_at};
use crate::Error;
use std::io::Read;

/// Largest font we are willing to reconstruct from a page-supplied container.
/// Inter's four bundled faces are ~0.4 MB each; CJK fonts reach a few MB.
const MAX_SFNT_BYTES: usize = 64 * 1024 * 1024;
const MAX_TABLES: usize = 4096;

fn checksum(bytes: &[u8]) -> u32 {
    let mut sum = 0u32;
    let mut chunks = bytes.chunks_exact(4);
    for c in &mut chunks {
        sum = sum.wrapping_add(u32::from_be_bytes([c[0], c[1], c[2], c[3]]));
    }
    let rest = chunks.remainder();
    if !rest.is_empty() {
        let mut last = [0u8; 4];
        last[..rest.len()].copy_from_slice(rest);
        sum = sum.wrapping_add(u32::from_be_bytes(last));
    }
    sum
}

/// Decode a WOFF 1.0 file into a single sfnt.
fn decode_woff(data: &[u8]) -> Result<Vec<u8>, Error> {
    if data.len() < 44 || &data[0..4] != b"wOFF" {
        return Err(Error("not a WOFF font".into()));
    }
    let flavor = u32_at(data, 4)?;
    let num_tables = u16_at(data, 12)? as usize;
    if num_tables == 0 || num_tables > MAX_TABLES {
        return Err(Error(format!("WOFF has an invalid table count ({num_tables})")));
    }
    if 44 + num_tables * 20 > data.len() {
        return Err(Error("WOFF table directory is truncated".into()));
    }

    struct Entry {
        tag: [u8; 4],
        offset: usize,
        comp_len: usize,
        orig_len: usize,
    }
    let mut entries = Vec::with_capacity(num_tables);
    for i in 0..num_tables {
        let rec = 44 + i * 20;
        let mut tag = [0u8; 4];
        tag.copy_from_slice(&data[rec..rec + 4]);
        let offset = u32_at(data, rec + 4)? as usize;
        let comp_len = u32_at(data, rec + 8)? as usize;
        let orig_len = u32_at(data, rec + 12)? as usize;
        if comp_len > orig_len {
            return Err(Error("WOFF table is larger compressed than uncompressed".into()));
        }
        if orig_len > MAX_SFNT_BYTES {
            return Err(Error("WOFF table is too large".into()));
        }
        let end = offset
            .checked_add(comp_len)
            .ok_or_else(|| Error("WOFF table offset overflows".into()))?;
        if end > data.len() {
            return Err(Error("WOFF table data is out of bounds".into()));
        }
        entries.push(Entry { tag, offset, comp_len, orig_len });
    }
    entries.sort_by_key(|e| e.tag);

    let total: usize = entries
        .iter()
        .try_fold(0usize, |acc, e| acc.checked_add((e.orig_len + 3) & !3))
        .ok_or_else(|| Error("WOFF font is too large".into()))?;
    if total > MAX_SFNT_BYTES {
        return Err(Error("WOFF font is too large".into()));
    }

    let header_end = 12 + num_tables * 16;
    let mut out = vec![0u8; header_end];
    let mut records: Vec<([u8; 4], u32, u32, u32)> = Vec::with_capacity(num_tables);
    let mut head_offset: Option<usize> = None;

    for e in &entries {
        let mut table = Vec::with_capacity(e.orig_len);
        if e.comp_len == e.orig_len {
            table.extend_from_slice(&data[e.offset..e.offset + e.comp_len]);
        } else {
            let mut z = flate2::read::ZlibDecoder::new(&data[e.offset..e.offset + e.comp_len]);
            z.read_to_end(&mut table)
                .map_err(|err| Error(format!("WOFF table zlib decode failed: {err}")))?;
            if table.len() != e.orig_len {
                return Err(Error("WOFF table decompressed to the wrong size".into()));
            }
        }

        let offset = out.len();
        if offset > u32::MAX as usize {
            return Err(Error("WOFF font is too large".into()));
        }
        let sum = if &e.tag == b"head" && table.len() >= 12 {
            // The head table checksum is defined with checkSumAdjustment zeroed.
            let mut copy = table.clone();
            copy[8..12].fill(0);
            checksum(&copy)
        } else {
            checksum(&table)
        };
        if &e.tag == b"head" {
            head_offset = Some(offset);
        }
        out.extend_from_slice(&table);
        while out.len() % 4 != 0 {
            out.push(0);
        }
        records.push((e.tag, sum, offset as u32, e.orig_len as u32));
    }

    // Offset table.
    let entry_selector = (usize::BITS - 1 - num_tables.leading_zeros()) as u16;
    let search_range = (1u16 << entry_selector) * 16;
    out[0..4].copy_from_slice(&flavor.to_be_bytes());
    out[4..6].copy_from_slice(&(num_tables as u16).to_be_bytes());
    out[6..8].copy_from_slice(&search_range.to_be_bytes());
    out[8..10].copy_from_slice(&entry_selector.to_be_bytes());
    out[10..12].copy_from_slice(&((num_tables as u16) * 16 - search_range).to_be_bytes());
    for (i, (tag, sum, offset, len)) in records.iter().enumerate() {
        let rec = 12 + i * 16;
        out[rec..rec + 4].copy_from_slice(tag);
        out[rec + 4..rec + 8].copy_from_slice(&sum.to_be_bytes());
        out[rec + 8..rec + 12].copy_from_slice(&offset.to_be_bytes());
        out[rec + 12..rec + 16].copy_from_slice(&len.to_be_bytes());
    }

    // Whole-font checkSumAdjustment (head bytes 8..12 are still zero here).
    if let Some(head) = head_offset {
        if head + 12 <= out.len() {
            out[head + 8..head + 12].fill(0);
            let adjustment = 0xB1B0_AFBAu32.wrapping_sub(checksum(&out));
            out[head + 8..head + 12].copy_from_slice(&adjustment.to_be_bytes());
        }
    }
    Ok(out)
}

/// Decode a WOFF 2.0 file into sfnt bytes (single font or a collection).
fn decode_woff2(data: &[u8]) -> Result<Vec<u8>, Error> {
    if data.len() < 48 || &data[0..4] != b"wOF2" {
        return Err(Error("not a WOFF2 font".into()));
    }
    let num_tables = u16_at(data, 12)? as usize;
    let total_sfnt = u32_at(data, 16)? as usize;
    if num_tables == 0 || num_tables > MAX_TABLES {
        return Err(Error(format!("WOFF2 has an invalid table count ({num_tables})")));
    }
    if total_sfnt == 0 || total_sfnt > MAX_SFNT_BYTES {
        return Err(Error("WOFF2 font is too large".into()));
    }
    let mut cursor = std::io::Cursor::new(data);
    woff2_patched::decode::convert_woff2_to_ttf(&mut cursor)
        .map_err(|e| Error(format!("WOFF2 decode failed: {e}")))
}

/// Unwrap WOFF/WOFF2; other data is returned untouched.
pub fn unwrap(data: Vec<u8>) -> Result<Vec<u8>, Error> {
    if data.starts_with(b"wOFF") {
        decode_woff(&data)
    } else if data.starts_with(b"wOF2") {
        decode_woff2(&data)
    } else {
        Ok(data)
    }
}
