//! Assemble a complete paste `Message` from built nodes.
//!
//! The rules that make Figma accept a hand-authored payload (all proven in
//! `spikes/clipboard-dump/FINDINGS.md`):
//! - `pasteID` and `pasteFileKey` must be fresh; reusing Figma's own values makes
//!   it ignore the payload tree.
//! - `DOCUMENT` keeps guid `0:0`, `CANVAS` keeps `0:1`.
//! - `pastePageId` points at the CANVAS guid.
//! - Fields the template carries that only make sense for real asset pastes
//!   (`pasteAssetType`, `publishedAssetGuids`, `clipboardSelectionRegions`) are
//!   dropped.

use crate::kiwi::{Message, Value};
use crate::scene::{Guid, Templates};
use crate::Error;

pub fn resolve(templates: &Templates, nodes: Vec<Message>, blobs: Vec<Vec<u8>>) -> Result<Message, Error> {
    let mut message = templates.base.clone();
    let paste_id = fresh_paste_id();

    message.set("sessionID", Value::Uint(0));
    message.set("pasteID", Value::Int(paste_id as i32));
    message.set("pasteFileKey", Value::Str(String::new()));
    message.set("pastePageId", Guid::CANVAS.value());
    message.set("isCut", Value::Bool(false));
    message.set("nodeChanges", Value::Array(nodes.into_iter().map(Value::Object).collect()));
    message.set(
        "blobs",
        Value::Array(
            blobs
                .into_iter()
                .map(|bytes| {
                    Value::Object(Message::new().with(
                        "bytes",
                        Value::Array(bytes.into_iter().map(Value::Byte).collect()),
                    ))
                })
                .collect(),
        ),
    );
    message.remove("pasteAssetType");
    message.remove("publishedAssetGuids");
    message.remove("clipboardSelectionRegions");

    Ok(message)
}

fn fresh_paste_id() -> u64 {
    crate::fresh::next_below(2_000_000_000)
}
