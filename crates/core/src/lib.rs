//! CodeToFrame core: fig-kiwi encoding, clipboard payload assembly, scene building.
//!
//! The high-level entry point is [`build_paste`]: give it a [`Scene`] and it
//! returns the CF_HTML string you can drop on the clipboard, so `Ctrl+V` in
//! Figma lands real layers on the canvas.

pub mod font;
pub mod fresh;
pub mod kiwi;
pub mod scene;
#[cfg(feature = "wasm")]
pub mod wasm;

pub use kiwi::bytes::{Error, Result};
pub use kiwi::media::ChunkEncoding;
pub use kiwi::payload::{
    base64_decode, base64_encode, build_cf_html, build_cf_html_with_text, extract_fallback_markup,
    extract_fallback_text, extract_from_cf_html, extract_meta_from_cf_html, text_fallback_html, Meta,
    Payload,
};
pub use kiwi::schema::Schema;
pub use kiwi::{Codec, Message, Value};

pub use scene::text::TextSpec;
pub use scene::{
    BackgroundLayer, Border, BorderStyle, Builder, ConicGradient, Element, Frame, GradientStop,
    Guid, ImageFill, ImageScaleMode, LinearGradient, RadialGradient, Rect, Region, Rgba, Scene,
    ScrollBehavior, ScrollDirection, Segment, Shadow, Templates, VectorNetwork, VectorSpec, Vertex,
};

// `PasteOptions` is declared below in this module.

/// Fully assembled paste artifact: the clipboard HTML plus the metadata that
/// describes it (useful for logging and for the CLI to report what it wrote).
pub struct PasteOutput {
    pub html: String,
    pub paste_id: i64,
    pub root: Guid,
    pub node_count: usize,
    pub blob_count: usize,
    pub payload_bytes: usize,
}

impl PasteOutput {
    pub fn meta(&self) -> Meta {
        Meta::new(self.paste_id, self.root.selected_node_data(0))
    }
}

/// Build a Figma-ready clipboard document for `scene`.
pub fn build_paste(scene: &Scene, templates: &Templates) -> Result<PasteOutput> {
    build_paste_with_options(scene, templates, PasteOptions::default())
}

/// Controls that matter for whether Figma accepts the payload.
#[derive(Debug, Clone, Default)]
pub struct PasteOptions {
    /// Session id for authored guids. `None` = random.
    pub session_id: Option<u32>,
    /// First localID to hand out. `None` = 1.
    pub local_id_base: Option<u32>,
    /// Image bytes keyed by lowercase SHA-1 hex. Image layers reference these
    /// by hash; only images a layer actually uses are written into `blobs`.
    pub images: Vec<(String, Vec<u8>)>,
}

/// Same as [`build_paste`], pinned to a session id.
pub fn build_paste_with_session(
    scene: &Scene,
    templates: &Templates,
    session_id: Option<u32>,
) -> Result<PasteOutput> {
    build_paste_with_options(
        scene,
        templates,
        PasteOptions {
            session_id,
            ..Default::default()
        },
    )
}

/// Same as [`build_paste`], with full control over guid allocation.
pub fn build_paste_with_options(
    scene: &Scene,
    templates: &Templates,
    options: PasteOptions,
) -> Result<PasteOutput> {
    let mut builder = Builder::new(templates.clone()).with_images(options.images);
    if let Some(session) = options.session_id {
        builder = builder.with_session(session);
    }
    if let Some(base) = options.local_id_base {
        builder = builder.with_local_base(base);
    }
    let (nodes, root) = builder.build(scene)?;
    let blob_count = builder.blobs.len();
    let message = scene::paste::resolve(templates, nodes, builder.blobs)?;

    let schema = Schema::decode(&kiwi::media::inflate_raw(&templates.schema_chunk)?)?;
    let codec = Codec::new(&schema);
    let msg_bytes = codec.encode_by_name("Message", &message)?;

    let encoding = if ChunkEncoding::Zstd.is_available() {
        ChunkEncoding::Zstd
    } else {
        ChunkEncoding::Deflate
    };
    let payload = Payload::build(templates.version, schema, &msg_bytes, encoding)?;
    let payload_bytes = payload.to_vec();

    let paste_id = message.int("pasteID").unwrap_or(1) as i64;
    let meta = Meta::new(paste_id, root.selected_node_data(0));
    // Figma discards a clipboard fragment whose payload spans are not followed by
    // rendered text, so every payload we build needs a readable fallback.
    let fallback = scene_fallback_text(scene);
    let html = build_cf_html_with_text(&payload_bytes, &meta, &fallback);

    let node_count = message
        .array("nodeChanges")
        .map(|a| a.len())
        .unwrap_or_default();

    Ok(PasteOutput {
        html,
        paste_id,
        root,
        node_count,
        blob_count,
        payload_bytes: payload_bytes.len(),
    })
}

/// Plain-text rendering of a scene, used as the clipboard's readable fallback.
fn scene_fallback_text(scene: &Scene) -> String {
    fn walk(el: &Element, out: &mut Vec<String>) {
        match el {
            Element::Frame(frame) => {
                out.push(frame.name.clone());
                for child in &frame.children {
                    walk(child, out);
                }
            }
            Element::Rect(rect) => out.push(rect.name.clone()),
            Element::Text(text) => out.push(text.characters.clone()),
            Element::Vector(vec) => out.push(vec.name.clone()),
        }
    }
    let mut lines = Vec::new();
    lines.push(scene.name.clone());
    for el in &scene.elements {
        walk(el, &mut lines);
    }
    lines.join("\n")
}

impl Clone for Templates {
    fn clone(&self) -> Self {
        Templates {
            version: self.version,
            schema_chunk: self.schema_chunk.clone(),
            nodes: self.nodes.clone(),
            base: self.base.clone(),
        }
    }
}
