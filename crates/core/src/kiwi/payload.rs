//! The `fig-kiwi` container + Windows CF_HTML clipboard assembly.
//!
//! Container layout (all little endian):
//! ```text
//! 0   8   "fig-kiwi"
//! 8   4   version (u32, e.g. 110)
//! 12  4   schema chunk length
//! 16  n   schema chunk  (raw deflate)
//! +0  4   message chunk length
//! +4  m   message chunk (zstd, or raw deflate)
//! ```

use super::bytes::{err, Result};
use super::media::{self, ChunkEncoding};
use super::schema::Schema;

pub const MAGIC: &[u8; 8] = b"fig-kiwi";

/// Closing marker of the embedded fig-kiwi payload.
pub const FIGMA_END: &str = "(/figma)-->";

#[derive(Debug, Clone)]
pub struct Payload {
    pub version: u32,
    pub schema: Schema,
    /// Compressed bytes exactly as they travel in the clipboard.
    pub schema_chunk: Vec<u8>,
    pub message_chunk: Vec<u8>,
}

impl Payload {
    pub fn decode(raw: &[u8]) -> Result<Payload> {
        if raw.len() < 16 || &raw[0..8] != MAGIC {
            return err("not a fig-kiwi payload (bad magic)");
        }
        let version = u32::from_le_bytes(raw[8..12].try_into().unwrap());
        let schema_len = u32::from_le_bytes(raw[12..16].try_into().unwrap()) as usize;
        let schema_start = 16;
        let schema_end = schema_start + schema_len;
        if raw.len() < schema_end + 4 {
            return err("fig-kiwi payload truncated inside schema chunk");
        }
        let schema_chunk = raw[schema_start..schema_end].to_vec();
        let msg_len =
            u32::from_le_bytes(raw[schema_end..schema_end + 4].try_into().unwrap()) as usize;
        let msg_start = schema_end + 4;
        let msg_end = msg_start + msg_len;
        if raw.len() < msg_end {
            return err("fig-kiwi payload truncated inside message chunk");
        }
        let message_chunk = raw[msg_start..msg_end].to_vec();
        let schema = Schema::decode(&media::inflate_raw(&schema_chunk)?)?;
        Ok(Payload {
            version,
            schema,
            schema_chunk,
            message_chunk,
        })
    }

    /// Decode the (compressed) message chunk into raw kiwi bytes.
    pub fn message_bytes(&self) -> Result<Vec<u8>> {
        if self.message_chunk.starts_with(&media::ZSTD_MAGIC) {
            media::zstd_decompress(&self.message_chunk)
        } else {
            media::inflate_raw(&self.message_chunk)
        }
    }

    /// Build a payload from a schema + already-encoded kiwi message bytes.
    pub fn build(
        version: u32,
        schema: Schema,
        message_bytes: &[u8],
        encoding: ChunkEncoding,
    ) -> Result<Payload> {
        // The schema chunk is raw deflate in every Figma payload observed, while
        // the message chunk is zstd. Figma is strict about the container it reads
        // back, so keep that split instead of using one codec for both.
        //
        // One more difference to keep in mind: Figma's own schema chunk is larger
        // (35855 vs 31305 bytes) because it compresses with zstd at a different
        // level, but the inflated bytes are identical, so the codec is not what
        // decides whether a paste is accepted.
        let schema_chunk = media::deflate_raw(&schema.encode()?)?;
        let message_chunk = match encoding {
            ChunkEncoding::Zstd => media::zstd_compress(message_bytes)?,
            ChunkEncoding::Deflate => media::deflate_raw(message_bytes)?,
        };
        Ok(Payload {
            version,
            schema,
            schema_chunk,
            message_chunk,
        })
    }

    pub fn to_vec(&self) -> Vec<u8> {
        let mut out =
            Vec::with_capacity(16 + self.schema_chunk.len() + 4 + self.message_chunk.len());
        out.extend_from_slice(MAGIC);
        out.extend_from_slice(&self.version.to_le_bytes());
        out.extend_from_slice(&(self.schema_chunk.len() as u32).to_le_bytes());
        out.extend_from_slice(&self.schema_chunk);
        out.extend_from_slice(&(self.message_chunk.len() as u32).to_le_bytes());
        out.extend_from_slice(&self.message_chunk);
        out
    }
}

pub fn base64_encode(data: &[u8]) -> String {
    const TABLE: &[u8; 64] =
        b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((data.len() + 2) / 3 * 4);
    for chunk in data.chunks(3) {
        let b1 = chunk[0] as u32;
        let b2 = *chunk.get(1).unwrap_or(&0) as u32;
        let b3 = *chunk.get(2).unwrap_or(&0) as u32;
        let n = (b1 << 16) | (b2 << 8) | b3;
        out.push(TABLE[(n >> 18) as usize & 63] as char);
        out.push(TABLE[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 {
            TABLE[(n >> 6) as usize & 63] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[n as usize & 63] as char
        } else {
            '='
        });
    }
    out
}

pub fn base64_decode(s: &str) -> Result<Vec<u8>> {
    fn value(b: u8) -> Result<u32> {
        Ok(match b {
            b'A'..=b'Z' => (b - b'A') as u32,
            b'a'..=b'z' => (b - b'a') as u32 + 26,
            b'0'..=b'9' => (b - b'0') as u32 + 52,
            b'+' => 62,
            b'/' => 63,
            other => return err(format!("invalid base64 character {other}")),
        })
    }
    let clean: Vec<u8> = s
        .bytes()
        .filter(|b| !matches!(b, b'\r' | b'\n' | b' ' | b'\t'))
        .collect();
    let mut out = Vec::with_capacity(clean.len() / 4 * 3);
    for quad in clean.chunks(4) {
        if quad.len() < 2 {
            return err("truncated base64 group");
        }
        let mut n = 0u32;
        let mut pad = 0;
        for (i, &b) in quad.iter().enumerate() {
            if b == b'=' {
                pad += 1;
                n <<= 6;
            } else {
                if pad > 0 {
                    return err("base64 padding appears before data");
                }
                n = (n << 6) | value(b)?;
                let _ = i;
            }
        }
        out.push((n >> 16) as u8);
        if pad < 2 {
            out.push((n >> 8) as u8);
        }
        if pad < 1 {
            out.push(n as u8);
        }
    }
    Ok(out)
}

/// `<!--(figmeta)....(/figmeta)-->` JSON that rides along in the fragment.
#[derive(Debug, Clone)]
pub struct Meta {
    pub file_key: String,
    pub paste_id: i64,
    pub data_type: String,
    pub editor_type: String,
    pub environment: String,
    pub selected_node_data: String,
}

impl Meta {
    pub fn new(paste_id: i64, selected_node_data: impl Into<String>) -> Self {
        Self {
            file_key: String::new(),
            paste_id,
            data_type: "scene".into(),
            editor_type: "design".into(),
            environment: "www.figma.com".into(),
            selected_node_data: selected_node_data.into(),
        }
    }

    /// Also mirror the file key into figmeta. Figma reads it from both places.
    pub fn with_file_key(mut self, file_key: impl Into<String>) -> Self {
        self.file_key = file_key.into();
        self
    }

    pub fn to_json(&self) -> String {
        format!(
            "{{\"fileKey\":\"{}\",\"pasteID\":{},\"dataType\":\"{}\",\"editorType\":\"{}\",\"environment\":\"{}\",\"selectedNodeData\":\"{}\",\"imageHashes\":{{}}}}\n",
            self.file_key, self.paste_id, self.data_type, self.editor_type, self.environment,
            self.selected_node_data
        )
    }
}

/// Build the full CF_HTML document Windows expects on the clipboard.
pub fn build_cf_html(payload: &[u8], meta: &Meta) -> String {
    build_cf_html_inner(payload, meta, None)
}

/// Same as [`build_cf_html`] but also emits rendered markup after the payload
/// spans.
///
/// This matters more than it looks: every clipboard document Figma itself writes
/// carries a rendered copy of the scene as `<span style="...">` runs after the
/// `data-buffer` block. A payload-only fragment is silently ignored on paste,
/// which is exactly the bug that made hand-authored scenes fail even when the
/// fig-kiwi bytes were byte-identical to a working capture.
pub fn build_cf_html_with_text(payload: &[u8], meta: &Meta, fallback: &str) -> String {
    build_cf_html_inner(payload, meta, Some(fallback))
}

fn build_cf_html_inner(payload: &[u8], meta: &Meta, fallback: Option<&str>) -> String {
    let meta_b64 = base64_encode(meta.to_json().as_bytes());
    let payload_b64 = base64_encode(payload);
    let mut body = format!(
        "<meta charset=\"utf-8\"><span data-metadata=\"<!--(figmeta){meta_b64}(/figmeta)-->\"></span><span data-buffer=\"<!--(figma){payload_b64}(/figma)-->\"></span>"
    );
    if let Some(text) = fallback {
        // Already-rendered markup is passed through; plain text gets wrapped in
        // spans. `rename` hands us raw markup from the source document.
        if text.trim_start().starts_with('<') {
            body.push_str(text);
        } else {
            body.push_str(&text_fallback_html(text));
        }
    }
    let prefix = "<html>\r\n<body>\r\n<!--StartFragment-->";
    let suffix = "<!--EndFragment-->\r\n</body>\r\n</html>";

    // Offsets are measured in bytes *without* the BOM, which is what Figma's own
    // writer does (verified against a real capture: declared = actual - 3).
    // StartFragment points just past `<!--StartFragment-->`.
    let mut offsets = (0usize, 0usize, 0usize, 0usize);
    let mut out = String::new();
    for _ in 0..3 {
        let header = cf_html_header(offsets);
        let start_html = header.len();
        let start_fragment = start_html + prefix.len();
        let end_fragment = start_fragment + body.len();
        let end_html = end_fragment + suffix.len();
        offsets = (start_html, end_html, start_fragment, end_fragment);
        out = format!("{header}{prefix}{body}{suffix}");
    }
    // Windows clipboard documents written by Figma start with a UTF-8 BOM, and
    // Chromium's CF_HTML reader keys off it. Without the BOM the fragment is
    // parsed but the fig-kiwi payload is dropped, so paste silently does nothing.
    format!("\u{feff}{out}")
}

/// Render `text` the way Figma renders its own clipboard fallback: one styled
/// span per line, lines separated by `<br>`.
pub fn text_fallback_html(text: &str) -> String {
    let mut out = String::new();
    for (i, line) in text.split('\n').enumerate() {
        if i > 0 {
            out.push_str("<br>");
        }
        if line.is_empty() {
            continue;
        }
        out.push_str("<span style=\"font-size: 14px; white-space: pre-wrap;\">");
        out.push_str(&escape_html(line));
        out.push_str("</span>");
    }
    out
}

fn escape_html(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            other => out.push(other),
        }
    }
    out
}

/// Everything that follows the `data-buffer` span, verbatim.
///
/// Figma's own clipboard documents carry a rendered copy of the scene there, and
/// a fragment without it is ignored on paste. `rename` needs to carry this across
/// unchanged, so it copies raw markup instead of re-rendering text (re-rendering
/// loses font sizes, bold runs and the exact `<br>` placement).
pub fn extract_fallback_markup(html: &str) -> String {
    let after = match html.find(FIGMA_END) {
        Some(i) => &html[i + FIGMA_END.len()..],
        None => return String::new(),
    };
    // skip the rest of the data-buffer span itself: `"></span>`
    let body = match after.find("</span>") {
        Some(i) => &after[i + "</span>".len()..],
        None => after,
    };
    let end = body.find("<!--EndFragment-->").unwrap_or(body.len());
    body[..end].to_string()
}

/// Plain-text rendering of `fallback_markup`, for logging and tests.
pub fn extract_fallback_text(html: &str) -> String {
    let after = match html.find(FIGMA_END) {
        Some(i) => &html[i + FIGMA_END.len()..],
        None => html,
    };    let end = after.find("<!--EndFragment-->").unwrap_or(after.len());
    let body = &after[..end];

    let mut out = String::new();
    let mut rest = body;
    while let Some(open) = rest.find('>') {
        let text_start = open + 1;
        if text_start >= rest.len() {
            break;
        }
        let tail = &rest[text_start..];
        let mut line = String::new();
        for ch in tail.chars() {
            if ch == '<' {
                break;
            }
            line.push(ch);
        }
        if !line.is_empty() {
            if !out.is_empty() {
                out.push('\n');
            }
            out.push_str(&unescape_html(&line));
        }
        match tail.find('<') {
            Some(next) => {
                let after_tag = &tail[next..];
                // skip the tag itself
                match after_tag.find('>') {
                    Some(close) => {
                        // `<br>` means a new line even without text
                        if after_tag[..=close].eq_ignore_ascii_case("<br>") && !out.is_empty() {
                            out.push('\n');
                        }
                        rest = &after_tag[close + 1..];
                    }
                    None => break,
                }
            }
            None => break,
        }
    }
    out.trim_matches('\n').to_string()
}

fn unescape_html(s: &str) -> String {
    s.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&amp;", "&")
}

fn cf_html_header(o: (usize, usize, usize, usize)) -> String {
    format!(
        "Version:0.9\r\nStartHTML:{:010}\r\nEndHTML:{:010}\r\nStartFragment:{:010}\r\nEndFragment:{:010}\r\n",
        o.0, o.1, o.2, o.3
    )
}

/// Pull the fig-kiwi payload back out of a CF_HTML document.
pub fn extract_from_cf_html(html: &str) -> Result<Vec<u8>> {
    let start_tag = "<!--(figma)";
    let end_tag = "(/figma)-->";
    let start = html
        .find(start_tag)
        .ok_or_else(|| super::bytes::Error("no figma payload marker in fragment".into()))?;
    let from = start + start_tag.len();
    let end = html[from..]
        .find(end_tag)
        .ok_or_else(|| super::bytes::Error("figma payload marker not terminated".into()))?;
    base64_decode(&html[from..from + end])
}

pub fn extract_meta_from_cf_html(html: &str) -> Option<String> {
    let start_tag = "<!--(figmeta)";
    let end_tag = "(/figmeta)-->";
    let start = html.find(start_tag)? + start_tag.len();
    let end = html[start..].find(end_tag)?;
    Some(String::from_utf8_lossy(&base64_decode(&html[start..start + end]).ok()?).to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_roundtrip() {
        for data in [&b""[..], b"a", b"ab", b"abc", b"hello world!", &[0u8, 255, 128, 1]] {
            let enc = base64_encode(data);
            assert_eq!(base64_decode(&enc).unwrap(), data.to_vec());
        }
    }

    #[test]
    fn cf_html_offsets_are_consistent() {
        let html = build_cf_html(&[1, 2, 3], &Meta::new(42, "0:99501|4|0|0"));

        // The document must open with a UTF-8 BOM: Figma's own clipboard writer
        // emits one and Chromium drops the payload without it.
        assert_eq!(html.chars().next(), Some('\u{feff}'));

        // Offsets are byte counts from the start of the document *excluding* the
        // BOM, measured against a real Figma capture: there, every declared offset
        // equals the actual byte offset minus three.
        let bom = '\u{feff}'.len_utf8();
        let field = |name: &str| -> usize {
            let pat = format!("{name}:");
            let i = html.find(&pat).unwrap() + pat.len();
            html[i..i + 10].parse().unwrap()
        };
        let (sh, eh, sf, ef) = (
            field("StartHTML"),
            field("EndHTML"),
            field("StartFragment"),
            field("EndFragment"),
        );

        let bytes = html.as_bytes();
        let actual_html = html.find("<html>").unwrap();
        let actual_fragment = html.find("<!--StartFragment-->").unwrap()
            + "<!--StartFragment-->".len();
        let actual_end_fragment = html.find("<!--EndFragment-->").unwrap();
        let actual_end_html = bytes.len();

        assert_eq!(sh, actual_html - bom);
        assert_eq!(sf, actual_fragment - bom);
        assert_eq!(ef, actual_end_fragment - bom);
        assert_eq!(eh, actual_end_html - bom);
        assert!(html.starts_with("\u{feff}Version:0.9\r\n"));
        assert!(ef > sf && ef < eh);
    }
}
