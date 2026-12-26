//! Static and measured diagrams of one immutable circuit revision.
mod focus;
pub use focus::{render_focused, resolve};

use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use vibe_circuit_document::Revision;
use vibe_logisim_runtime::{Native, Viewport};

/// Keep the render limit for large sheets, but let reviewers require a
/// complete image. The selection bounds of a pin exclude its label.
pub fn viewport_fit(observation: &Value) -> (Viewport, bool) {
    // JSON numbers arrive as integers; a float would lose the grid.
    let number = |value: &Value| {
        value
            .as_i64()
            .or_else(|| value.as_f64().map(|n| n.round() as i64))
            .unwrap_or(0)
    };
    let bounds = &observation["focus"]["bounds"];
    let mut left = number(&bounds["x"]);
    let mut top = number(&bounds["y"]);
    let mut right = left + number(&bounds["width"]);
    let mut bottom = top + number(&bounds["height"]);
    for c in observation["focus"]["components"]
        .as_array()
        .into_iter()
        .flatten()
    {
        let label = &c["labelBounds"];
        if label.is_object() {
            let x = number(&label["x"]);
            let y = number(&label["y"]);
            left = left.min(x);
            top = top.min(y);
            right = right.max(x + number(&label["width"]));
            bottom = bottom.max(y + number(&label["height"]));
        }
    }
    let margin = 24;
    let full_width = right - left + margin * 2;
    let full_height = bottom - top + margin * 2;
    let width = full_width.clamp(160, 8000);
    let height = full_height.clamp(100, 8000);
    (
        Viewport {
            x: (left - margin) as i32,
            y: (top - margin) as i32,
            width: width as u32,
            height: height as u32,
            scale: (1400. / width as f64)
                .min(900. / height as f64)
                .clamp(0.05, 2.),
        },
        full_width <= width && full_height <= height,
    )
}

/// Give zoomed views real detail. Reserve headroom for ceil(width * scale)
/// and ceil(height * scale) in the native 8-megapixel, 4096-per-side cap.
pub fn detailed(mut view: Viewport) -> Viewport {
    let (w, h) = (f64::from(view.width), f64::from(view.height));
    view.scale = 2.0f64
        .min(4000.0 / w.max(h))
        .min((7_800_000.0 / (w * h)).sqrt());
    view
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Trial {
    inputs: Vec<(String, u32)>,
    outputs: Vec<(String, u32)>,
}

pub fn trial(request: &Value) -> super::Result<Option<Trial>> {
    serde_json::from_value(request["trial"].clone())
        .map_err(|_| super::invalid("请提供一组引脚输入和输出读数。"))
}

/// The native renderer rechecks measured outputs in a private circuit state.
pub async fn render(
    native: &mut Native,
    revision: &Revision,
    sheet: &str,
    trial: Option<&Trial>,
) -> Result<(Value, Vec<u8>), String> {
    let observation = native.observe(revision, sheet).await?;
    let (area, complete) = viewport_fit(&observation);
    draw(native, revision, sheet, trial, detailed(area), complete).await
}

async fn draw(
    native: &mut Native,
    revision: &Revision,
    sheet: &str,
    trial: Option<&Trial>,
    area: Viewport,
    complete: bool,
) -> Result<(Value, Vec<u8>), String> {
    let image = if let Some(row) = trial {
        native
            .render_trial(revision, sheet, area, &row.inputs, &row.outputs)
            .await?
    } else {
        native.render(revision, sheet, area).await?
    };
    let png = STANDARD
        .decode(
            image
                .strip_prefix("data:image/png;base64,")
                .ok_or("无法渲染电路图。")?,
        )
        .map_err(|_| "无法读取电路图。")?;
    Ok((
        json!({"circuit":sheet,"complete":complete,"x":area.x,"y":area.y,
            "width":area.width,"height":area.height,"scale":area.scale}),
        png,
    ))
}
