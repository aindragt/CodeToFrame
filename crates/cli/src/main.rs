use std::process::ExitCode;
use std::sync::Arc;

use codeframe_core::kiwi::{bytes::Result, media};
use codeframe_core::scene::text::TextSpec;
use codeframe_core::{Element, Frame, Rect, Rgba, Scene, Templates, Payload};

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.is_empty() {
        usage();
        return ExitCode::FAILURE;
    }
    let result = match args[0].as_str() {
        "info" => info(&args[1..]),
        "roundtrip" => roundtrip(&args[1..]),
        "demo" => demo(&args[1..]),
        "verify" => verify(&args[1..]),
        "rename" => rename(&args[1..]),
        other => {
            eprintln!("unknown command `{other}`");
            usage();
            return ExitCode::FAILURE;
        }
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("error: {e}");
            ExitCode::FAILURE
        }
    }
}

fn usage() {
    eprintln!(
        "codeframe {} â€” Figma clipboard tooling

usage:
  codeframe info <clipboard.html>        inspect a CF_HTML payload
  codeframe roundtrip <clipboard.html>   decode + re-encode, require byte equality
  codeframe demo <out.html> [--font path] [--text text] [--size px]
                                         write a sample scene (frame + rect + text)
  codeframe verify <clipboard.html>      decode what we just built and report the scene
  codeframe rename <in.html> <out.html> [--name text] [--fresh-id]
                                         decode a real Figma payload, rename its root frame,
                                         rebuild the clipboard with Rust, optionally with a fresh pasteID",
        env!("CARGO_PKG_VERSION")
    );
}

fn read_payload(path: &str) -> Result<(Payload, Vec<u8>)> {
    let html = std::fs::read_to_string(path)
        .map_err(|e| codeframe_core::Error(format!("cannot read {path}: {e}")))?;
    let raw = codeframe_core::extract_from_cf_html(&html)?;
    let payload = Payload::decode(&raw)?;
    Ok((payload, raw))
}

fn info(args: &[String]) -> Result<()> {
    let path = first(args)?;
    let (payload, raw) = read_payload(path)?;
    let msg_bytes = payload.message_bytes()?;
    let compressed = payload.message_chunk.starts_with(&media::ZSTD_MAGIC);
    println!("file          {path}");
    println!("payload       {} bytes", raw.len());
    println!("version       {}", payload.version);
    println!(
        "schema        {} definitions ({} bytes deflated, {} inflated)",
        payload.schema.definitions.len(),
        payload.schema_chunk.len(),
        media::inflate_raw(&payload.schema_chunk)?.len()
    );
    println!(
        "message       {} bytes {} ({} compressed)",
        msg_bytes.len(),
        if compressed { "zstd" } else { "deflate" },
        payload.message_chunk.len()
    );
    Ok(())
}

fn roundtrip(args: &[String]) -> Result<()> {
    let path = first(args)?;
    let (payload, _) = read_payload(path)?;
    let original = payload.message_bytes()?;

    let codec = codeframe_core::Codec::new(&payload.schema);
    let message = codec.decode_by_name("Message", &original)?;
    let reencoded = codec.encode_by_name("Message", &message)?;

    if reencoded == original {
        println!(
            "ok: re-encoded message is byte-identical ({} bytes, {} top-level fields)",
            original.len(),
            message.fields.len()
        );
        let nodes = message.array("nodeChanges").map(|a| a.len()).unwrap_or_default();
        println!("nodeChanges   {nodes}");
        if let Some(blobs) = message.array("blobs") {
            println!("blobs         {}", blobs.len());
        }
        Ok(())
    } else {
        let first_diff = original
            .iter()
            .zip(reencoded.iter())
            .position(|(a, b)| a != b)
            .unwrap_or(original.len().min(reencoded.len()));
        Err(codeframe_core::Error(format!(
            "mismatch: original {} bytes, re-encoded {} bytes, first difference at offset {first_diff}",
            original.len(),
            reencoded.len()
        )))
    }
}

fn verify(args: &[String]) -> Result<()> {
    let path = first(args)?;
    let (payload, _) = read_payload(path)?;
    let codec = codeframe_core::Codec::new(&payload.schema);
    let message = codec.decode_by_name("Message", &payload.message_bytes()?)?;

    println!("pasteID       {}", message.int("pasteID").unwrap_or(-1));
    println!(
        "pastePageId   {:?}",
        message
            .sub("pastePageId")
            .map(|g| (g.uint("sessionID"), g.uint("localID")))
    );
    let nodes = message.array("nodeChanges").unwrap_or(&[]);
    println!("nodes         {}", nodes.len());
    for node in nodes {
        let Some(n) = node.as_message() else { continue };
        let guid = n
            .sub("guid")
            .map(|g| format!("{}:{}", g.uint("sessionID").unwrap_or(0), g.uint("localID").unwrap_or(0)))
            .unwrap_or_default();
        let size = n
            .sub("size")
            .map(|s| format!("{:.0}x{:.0}", s.float("x").unwrap_or(0.0), s.float("y").unwrap_or(0.0)))
            .unwrap_or_default();
        println!(
            "  {:<18} {:<28} {:<16} {:>10}",
            node_type_name(n.get("type")),
            n.text("name").unwrap_or(""),
            guid,
            size
        );
    }
    if let Some(blobs) = message.array("blobs") {
        println!("blobs         {}", blobs.len());
    }
    Ok(())
}

fn demo(args: &[String]) -> Result<()> {
    let out = first(args)?.to_string();
    let opt = |name: &str| -> Option<&str> {
        let i = args.iter().position(|a| a == name)?;
        args.get(i + 1).map(|s| s.as_str())
    };

    let font_path = opt("--font").unwrap_or(r"C:\Windows\Fonts\segoeui.ttf");
    let text = opt("--text").unwrap_or("Hello Figma");
    let size: f32 = opt("--size").and_then(|s| s.parse().ok()).unwrap_or(40.0);
    let session: Option<u32> = opt("--session").and_then(|s| s.parse().ok());
    let local_base: Option<u32> = opt("--local-base").and_then(|s| s.parse().ok());
    let no_text = args.iter().any(|a| a == "--no-text");
    let no_card = args.iter().any(|a| a == "--no-card");

    let font_bytes = std::fs::read(font_path)
        .map_err(|e| codeframe_core::Error(format!("cannot read font {font_path}: {e}")))?;
    let font_bytes = Arc::new(font_bytes);

    let mut children = Vec::new();
    if !no_card {
        children.push(Element::Rect(Rect {
            name: "Card".into(),
            size: (400.0, 140.0),
            position: (40.0, 90.0),
            fill: Some(Rgba::hex("#1e6f50")?),
            backgrounds: vec![],
            shadows: vec![],
            radius: 18.0,
            stroke: None,
            opacity: 1.0,
            scroll_behavior: Default::default(),
        }));
    }
    if !no_text {
        children.push(Element::Text(
            TextSpec::new(text.to_string(), font_bytes)
                .at(40.0, 24.0)
                .size(size)
                .color(Rgba::BLACK),
        ));
    }

    let scene = Scene {
        name: "CodeToFrame".into(),
        elements: vec![Element::Frame(Frame {
            name: "CodeToFrame".into(),
            size: (480.0, 260.0),
            position: (0.0, 0.0),
            fill: Some(Rgba::WHITE),
            backgrounds: vec![],
            shadows: vec![],
            radius: 0.0,
            stroke: None,
            opacity: 1.0,
            children,
            scroll: Default::default(),
            clip: false,
            scroll_behavior: Default::default(),
        })],
    };

    let templates = Templates::bundled()?;
    let output = codeframe_core::build_paste_with_options(
        &scene,
        &templates,
        codeframe_core::PasteOptions {
            session_id: session,
            local_id_base: local_base,
            ..Default::default()
        },
    )?;

    std::fs::write(&out, &output.html)
        .map_err(|e| codeframe_core::Error(format!("cannot write {out}: {e}")))?;

    println!("wrote {out}");
    println!(
        "pasteID={} root={}:{} nodes={} blobs={} payload={}B html={}B",
        output.paste_id,
        output.root.session,
        output.root.local,
        output.node_count,
        output.blob_count,
        output.payload_bytes,
        output.html.len()
    );
    Ok(())
}

fn rename(args: &[String]) -> Result<()> {
    let (input, out) = match (args.first(), args.get(1)) {
        (Some(i), Some(o)) => (i.as_str(), o.as_str()),
        _ => return Err(codeframe_core::Error("usage: codeframe rename <in.html> <out.html>".into())),
    };
    let opt = |name: &str| -> Option<&str> {
        let i = args.iter().position(|a| a == name)?;
        args.get(i + 1).map(|s| s.as_str())
    };
    let new_name = opt("--name").unwrap_or("Rust Rename Test");
    let fresh = args.iter().any(|a| a == "--fresh-id");
    // Exact control over the two fields that decide whether Figma treats this
    // as a fresh paste or as a replay of a registered copy session.
    let paste_id_arg: Option<i32> = opt("--paste-id").and_then(|s| s.parse().ok());
    let file_key_arg: Option<&str> = opt("--file-key");

    let html = std::fs::read_to_string(input)
        .map_err(|e| codeframe_core::Error(format!("cannot read {input}: {e}")))?;
    let raw = codeframe_core::extract_from_cf_html(&html)?;
    let payload = Payload::decode(&raw)?;
    let codec = codeframe_core::Codec::new(&payload.schema);
    let mut message = codec.decode_by_name("Message", &payload.message_bytes()?)?;

    // Rename the outermost FRAME only, and remember its guid: `selectedNodeData`
    // in figmeta must point at the pasted root, not at the CANVAS.
    let mut renamed: Option<(u32, u32)> = None;
    if let Some(codeframe_core::Value::Array(nodes)) = message.get_mut("nodeChanges") {
        for node in nodes.iter_mut() {
            if let Some(n) = node.as_message_mut() {
                if n.get("type") == Some(&codeframe_core::Value::Enum(4)) {
                    n.set("name", codeframe_core::Value::Str(new_name.to_string()));
                    let guid = n.sub("guid");
                    let session = guid.and_then(|g| g.uint("sessionID")).unwrap_or(0);
                    let local = guid.and_then(|g| g.uint("localID")).unwrap_or(0);
                    renamed = Some((session, local));
                    break;
                }
            }
        }
    }
    let Some((root_session, root_local)) = renamed else {
        return Err(codeframe_core::Error("no FRAME node found to rename".into()));
    };

    if fresh {
        let id = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64 % 2_000_000_000 + 1)
            .unwrap_or(1);
        message.set("pasteID", codeframe_core::Value::Int(id as i32));
        message.set("pasteFileKey", codeframe_core::Value::Str(String::new()));
    }
    if let Some(id) = paste_id_arg {
        message.set("pasteID", codeframe_core::Value::Int(id));
    }
    if let Some(k) = file_key_arg {
        message.set("pasteFileKey", codeframe_core::Value::Str(k.to_string()));
    }

    let msg_bytes = codec.encode_by_name("Message", &message)?;
    let encoding = if codeframe_core::ChunkEncoding::Zstd.is_available() {
        codeframe_core::ChunkEncoding::Zstd
    } else {
        codeframe_core::ChunkEncoding::Deflate
    };
    let rebuilt = Payload::build(payload.version, payload.schema, &msg_bytes, encoding)?;
    let rebuild_bytes = rebuilt.to_vec();

    let mut meta = codeframe_core::Meta::new(
        message.int("pasteID").unwrap_or(1) as i64,
        format!("{root_session}:{root_local}|4|0|0"),
    );
    if let Some(k) = file_key_arg {
        meta = meta.with_file_key(k);
    }
    // Keep whatever rendered fallback the source document carried, verbatim. Figma
    // ignores a fragment that has the payload spans but no rendered text.
    let fallback = codeframe_core::extract_fallback_markup(&html);
    let out_html = codeframe_core::build_cf_html_with_text(&rebuild_bytes, &meta, &fallback);
    std::fs::write(out, &out_html)
        .map_err(|e| codeframe_core::Error(format!("cannot write {out}: {e}")))?;

    println!("wrote {out}");
    println!(
        "renamed root FRAME to {new_name:?}, pasteID={} fresh_id={}",
        message.int("pasteID").unwrap_or(-1),
        fresh
    );
    Ok(())
}

fn first(args: &[String]) -> Result<&str> {
    args.first()
        .map(|s| s.as_str())
        .ok_or_else(|| codeframe_core::Error("missing path argument".into()))
}

/// Display name for a `NodeChange.type` enum value; long tail collapses to its number.
fn node_type_name(value: Option<&codeframe_core::Value>) -> String {
    const NAMES: [&str; 14] = [
        "NONE",
        "DOCUMENT",
        "CANVAS",
        "GROUP",
        "FRAME",
        "BOOLEAN_OPERATION",
        "VECTOR",
        "STAR",
        "LINE",
        "ELLIPSE",
        "RECTANGLE",
        "REGULAR_POLYGON",
        "ROUNDED_RECTANGLE",
        "TEXT",
    ];
    match value.and_then(|v| v.as_u32()) {
        Some(idx) => NAMES
            .get(idx as usize)
            .map(|s| s.to_string())
            .unwrap_or_else(|| format!("TYPE_{idx}")),
        None => "?".to_string(),
    }
}
