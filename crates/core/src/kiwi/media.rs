//! Compression helpers for the two fig-kiwi chunk formats.
//!
//! The schema chunk is always raw deflate. The message chunk is zstd in every
//! payload Figma has produced so far, but Figma only cares that it can read the
//! bytes back, so we also support raw deflate there (useful on wasm, where the
//! zstd C library cannot be linked).

use super::bytes::Result;
// Only the zstd-free fallbacks below return an error directly.
#[cfg(not(feature = "zstd-chunks"))]
use super::bytes::err;

pub const ZSTD_MAGIC: [u8; 4] = [0x28, 0xb5, 0x2f, 0xfd];

pub fn inflate_raw(data: &[u8]) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    let mut decoder = flate2::read::DeflateDecoder::new(data);
    std::io::Read::read_to_end(&mut decoder, &mut out)
        .map_err(|e| super::bytes::Error(format!("inflate failed: {e}")))?;
    Ok(out)
}

pub fn deflate_raw(data: &[u8]) -> Result<Vec<u8>> {
    let mut encoder =
        flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::best());
    std::io::Write::write_all(&mut encoder, data)
        .map_err(|e| super::bytes::Error(format!("deflate failed: {e}")))?;
    encoder
        .finish()
        .map_err(|e| super::bytes::Error(format!("deflate failed: {e}")))
}

#[cfg(feature = "zstd-chunks")]
pub fn zstd_decompress(data: &[u8]) -> Result<Vec<u8>> {
    zstd::stream::decode_all(data).map_err(|e| super::bytes::Error(format!("zstd decode: {e}")))
}

/// Compression level used for message chunks.
///
/// Figma does not use one fixed level: a 40 KB capture recompresses
/// byte-identically at level 1, a 3 KB capture at level 3. Level choice therefore
/// does not decide whether a paste is accepted — the *frame shape* does (see
/// `zstd_compress`). This level produces a frame Figma accepts, verified by paste
/// in Figma Desktop.
#[cfg(feature = "zstd-chunks")]
pub const ZSTD_LEVEL: i32 = 3;

/// Compress exactly the way Figma does.
///
/// Figma's clipboard chunks are **single-segment** zstd frames: the header
/// carries the content size and the whole input fits one window. The streaming
/// encoder cannot know the size up front, so it emits a streaming frame instead
/// (frame header byte `0x00`, no content size). Use the one-shot bulk compressor:
/// it knows the full input length and produces the same frame Figma writes.
#[cfg(feature = "zstd-chunks")]
pub fn zstd_compress(data: &[u8]) -> Result<Vec<u8>> {
    let mut compressor = zstd::bulk::Compressor::new(ZSTD_LEVEL)
        .map_err(|e| super::bytes::Error(format!("zstd compressor: {e}")))?;
    compressor
        .compress(data)
        .map_err(|e| super::bytes::Error(format!("zstd compress: {e}")))
}

#[cfg(not(feature = "zstd-chunks"))]
pub fn zstd_decompress(_data: &[u8]) -> Result<Vec<u8>> {
    err("this build has no zstd support; re-encode chunks as raw deflate")
}

#[cfg(not(feature = "zstd-chunks"))]
pub fn zstd_compress(_data: &[u8]) -> Result<Vec<u8>> {
    err("this build has no zstd support; use ChunkEncoding::Deflate")
}

/// Which compression to use for the message chunk when writing payloads.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChunkEncoding {
    /// Same as every payload Figma itself writes.
    Zstd,
    /// Smaller dependency footprint (pure Rust, works on wasm).
    Deflate,
}

impl ChunkEncoding {
    pub fn is_available(self) -> bool {
        match self {
            ChunkEncoding::Zstd => cfg!(feature = "zstd-chunks"),
            ChunkEncoding::Deflate => true,
        }
    }
}

#[cfg(all(test, feature = "zstd-chunks"))]
mod tests {
    use super::*;

    /// Frame header descriptor of a zstd frame.
    ///
    /// `fhd >> 5 & 1` is the single-segment flag. Figma writes single-segment
    /// frames (`0x60`), and it rejects streaming frames (`0x00`) even when the
    /// inflated bytes are identical — see the note on `zstd_compress`.
    fn frame_header_descriptor(chunk: &[u8]) -> u8 {
        assert_eq!(&chunk[0..4], &ZSTD_MAGIC, "chunk is not a zstd frame");
        chunk[4]
    }

    fn single_segment(chunk: &[u8]) -> bool {
        (frame_header_descriptor(chunk) >> 5) & 1 == 1
    }

    #[test]
    fn zstd_frames_are_single_segment_like_figma() {
        // A range of sizes, including one larger than the 255-byte boundary where
        // the content-size field changes width, and one big enough to need several
        // blocks.
        for len in [0usize, 1, 200, 3002, 1 << 16] {
            let data = vec![b'x'; len];
            let chunk = zstd_compress(&data).unwrap();
            assert!(
                single_segment(&chunk),
                "len {len} produced a streaming frame (fhd=0x{:02x}); Figma only \
                 accepts single-segment frames",
                frame_header_descriptor(&chunk)
            );
            // The content size must be recorded, which is what makes the frame
            // single-segment in the first place.
            assert_eq!(zstd_decompress(&chunk).unwrap(), data);
        }
    }

    #[test]
    fn zstd_roundtrip_preserves_bytes() {
        // Not just the length: the exact bytes have to come back, since the
        // inflated message is what Figma parses.
        let data: Vec<u8> = (0..2048u32).map(|i| (i % 251) as u8).collect();
        let chunk = zstd_compress(&data).unwrap();
        assert_eq!(zstd_decompress(&chunk).unwrap(), data);
    }

    #[test]
    fn deflate_roundtrip_preserves_bytes() {
        let data: Vec<u8> = (0..2048u32).map(|i| (i % 197) as u8).collect();
        let chunk = deflate_raw(&data).unwrap();
        assert_eq!(inflate_raw(&chunk).unwrap(), data);
    }

    /// The real thing: recompress a genuine Figma message chunk and require the
    /// result to be a frame Figma's own decoder would accept.
    ///
    /// Figma does not use one fixed level — a 40 KB capture recompresses
    /// byte-identically at level 1, a 3 KB capture at level 3 — so byte equality
    /// is not a property we can hold. The property that *is* fixed, and the one
    /// that decides whether a paste is accepted, is the frame shape:
    ///
    ///  * single-segment (frame header `0x60`, not streaming `0x00`)
    ///  * content size recorded in the header
    ///  * no dictionary id, no checksum
    ///
    /// This is the check that would have caught the streaming-frame bug.
    #[test]
    fn recompressed_figma_message_has_the_frame_figma_accepts() {
        const FIGMA_CHUNK: &[u8] = include_bytes!("../../../../fixtures/template/figma-message.zst");

        let inflated = zstd_decompress(FIGMA_CHUNK).unwrap();
        let ours = zstd_compress(&inflated).unwrap();

        let theirs_fhd = frame_header_descriptor(FIGMA_CHUNK);
        let ours_fhd = frame_header_descriptor(&ours);

        assert_eq!(
            ours_fhd, theirs_fhd,
            "frame header differs: ours 0x{ours_fhd:02x}, Figma 0x{theirs_fhd:02x}"
        );
        assert!(single_segment(&ours), "ours is a streaming frame, not single-segment");

        // Single-segment implies the content size is in the header, and it must
        // say what we actually compressed.
        let content_size = parse_content_size(&ours);
        assert_eq!(content_size, Some(inflated.len() as u64));

        // And of course the payload has to survive the round trip intact.
        assert_eq!(zstd_decompress(&ours).unwrap(), inflated);
    }

    /// Read the content size out of a single-segment zstd frame header.
    ///
    /// Only the layouts we actually emit are handled; anything unexpected comes
    /// back as `None` so a test can fail loudly instead of guessing.
    fn parse_content_size(chunk: &[u8]) -> Option<u64> {
        let fhd = *chunk.get(4)?;
        if (fhd >> 5) & 1 != 1 {
            return None; // not single-segment: no content size in the header
        }
        if fhd & 3 != 0 {
            return None; // dictionary id present: layout differs
        }
        let fcs_flag = fhd >> 6;
        let mut at = 5usize;
        // Window descriptor is absent for single-segment frames.
        // Frame content size field width depends on the flag.
        let (width, base) = match fcs_flag {
            0 => {
                // The single-segment flag promotes a 0 flag to 1 byte.
                (1usize, 256u64)
            }
            1 => (2, 256),
            2 => (4, 0),
            _ => (8, 0),
        };
        let mut value = 0u64;
        for i in 0..width {
            value |= (*chunk.get(at + i)? as u64) << (8 * i);
        }
        at += width;
        let _ = at;
        Some(value + base)
    }
}
