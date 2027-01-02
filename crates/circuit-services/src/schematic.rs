//! File SDK pictures share the editor's geometry. A run keeps its launch
//! revision, even if the project was edited after the experiment began.
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use vibe_circuit_document::Revision;
use vibe_logisim_runtime::{evaluation::clocked::Clocked, schematic};

pub(crate) fn render(
    source: &Revision,
    req: &Value,
    run: Option<&Clocked>,
) -> Result<Value, String> {
    let format = match req["format"].as_str() {
        Some("png") => schematic::Format::Png,
        Some("svg") => schematic::Format::Svg,
        _ => return Err("Choose png or svg as the output format.".into()),
    };
    let scale = req["scale"]
        .as_u64()
        .filter(|s| (1..=4).contains(s))
        .ok_or("Scale must be an integer from 1 to 4.")? as u32;
    let name = req["circuit"].as_str().ok_or("Select a circuit.")?;
    let path: Vec<String> = if let Some(instance) = req.get("instance") {
        if run.is_none() {
            return Err("Instance paths require a simulation.".into());
        }
        serde_json::from_value(instance.clone()).map_err(|_| "Invalid instance path.")?
    } else {
        vec![]
    };
    let image = schematic::render(
        source,
        name,
        run.map(|s| (s, path.as_slice())),
        format,
        scale,
    )?;
    Ok(
        json!({"format":req["format"],"circuit":name,"revision":source.revision(),
        "width":image.width,"height":image.height,"notes":image.notes,"data":STANDARD.encode(image.bytes)}),
    )
}
