//! Interactive preview: keep the selected row and the painting worker in
//! agreement. Only a checked patch and compact bit columns outlive preview.
use super::{
    LogicArea, binding,
    check::{LogicCheck, LogicSamples},
    invalid,
    spec::LogicFunction,
    stale,
};
use crate::{Host, Result, documents::interfaces::routing::Scene};
use serde_json::Value;
use vibe_circuit_document::Document;
use vibe_logisim_runtime::{Native, Viewport};

pub(super) struct Trial {
    view: Viewport,
    inputs: Vec<String>,
    // In external pin order. The leading columns are also present before
    // the edit. An unconnected output is allowed to remain unknown.
    columns: Vec<(String, Vec<u8>)>,
    before: Option<usize>,
}

impl Trial {
    pub fn new(
        view: Viewport,
        blank: bool,
        check: &LogicCheck,
        samples: &LogicSamples,
        functions: &[LogicFunction],
    ) -> Self {
        let mut columns: Vec<_> = check
            .preserved
            .iter()
            .zip(&samples.preserved_columns)
            .map(|(name, bits)| (name.clone(), bits.as_bytes().to_vec()))
            .collect();
        let before = (!blank).then_some(columns.len());
        for function in functions {
            columns.push((
                function.name.clone(),
                samples
                    .selected_rows
                    .iter()
                    .map(|&row| function.column.as_bytes()[row])
                    .collect(),
            ));
        }
        Trial {
            view,
            inputs: check.input_pins.clone(),
            columns,
            before,
        }
    }

    pub async fn draw(
        &self,
        native: &mut Native,
        doc: &Document,
        circuit: &str,
        row: usize,
        before: bool,
    ) -> Result<String> {
        if row >= (1usize << self.inputs.len()) {
            return Err(invalid("输入组合超出本次预览的范围。"));
        }
        let count = if before {
            self.before.ok_or_else(|| invalid("空白页没有原图。"))?
        } else {
            self.columns.len()
        };
        let pins: Vec<_> = self
            .inputs
            .iter()
            .enumerate()
            .map(|(i, name)| (name.clone(), row & (1 << (self.inputs.len() - i - 1)) != 0))
            .collect();
        let expected: Vec<_> = self.columns[..count]
            .iter()
            .map(|(name, bits)| (name.clone(), bits[row] == b'1'))
            .collect();
        Ok(native
            .render_trial(&doc.snapshot(), circuit, self.view, &pins, &expected)
            .await?)
    }
}

/// Give zoomed views real detail. Reserve headroom for ceil(width * scale)
/// and ceil(height * scale) in the native 8-megapixel, 4096-per-side cap.
pub(crate) fn detailed(mut view: Viewport) -> Viewport {
    let (w, h) = (f64::from(view.width), f64::from(view.height));
    view.scale = 2.0f64
        .min(4000.0 / w.max(h))
        .min((7_800_000.0 / (w * h)).sqrt());
    view
}

/// Resolve hit targets in exactly the same order as the verified rows.
/// Limit each target to its native body. A label can overlap another pin.
pub(super) fn pins(
    scene: &Scene,
    obs: &Value,
    view: Viewport,
    names: &[String],
) -> Result<Vec<LogicArea>> {
    let info = obs["focus"]["components"].as_array().ok_or_else(stale)?;
    names
        .iter()
        .map(|name| {
            let (part, _) = scene
                .components
                .iter()
                .zip(info)
                .find(|(part, data)| {
                    part.factory == "Pin" && binding::attr(data, "label") == Some(name.as_str())
                })
                .ok_or_else(|| invalid(format!("找不到预览中的输入引脚「{name}」。")))?;
            Ok(LogicArea::of(&part.bounds, view, 0))
        })
        .collect()
}

impl Host {
    /// Validate both before preparing the private snapshot and when the
    /// worker returns. Neither lock group is held while waiting for Java.
    pub(crate) async fn render_logic(
        &self,
        id: &str,
        revision: &str,
        circuit: &str,
        token: &str,
        row: usize,
        before: bool,
    ) -> Result<String> {
        let mut doc = self.checked_document(id, revision).await?;
        let prepared = {
            let folder = self.folder.lock().await;
            let previews = self.logic_previews.lock().await;
            let found = previews
                .0
                .iter()
                .find(|p| p.token == token)
                .ok_or_else(stale)?;
            found.check(&doc, circuit, folder.as_ref().map(|f| f.id.as_str()))?;
            found.clone()
        };
        if before {
            if !prepared.pin_names.is_empty() {
                doc = super::pin_names::named(&doc, circuit, &prepared.pin_names)?.into_owned();
            }
        } else {
            doc.apply_prepared(&prepared.edit)?;
        }
        let image = {
            let mut native = self.native.lock().await;
            prepared
                .trial
                .draw(&mut native, &doc, &prepared.destination, row, before)
                .await?
        };
        let folder = self.folder.lock().await;
        let workspace = self.workspace.lock().await;
        let previews = self.logic_previews.lock().await;
        if !previews.0.iter().any(|p| p.token == token) {
            return Err(stale());
        }
        prepared.check(
            workspace.get(id)?,
            circuit,
            folder.as_ref().map(|f| f.id.as_str()),
        )?;
        Ok(image)
    }
}
