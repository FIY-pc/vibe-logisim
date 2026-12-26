//! Resolve named outputs through the same native, per-bit electrical
//! observation as the SDK. Wire geometry alone cannot identify the source.
use super::{Circuit, Document, Host, Result};
use std::collections::{BTreeMap, BTreeSet};
use vibe_logisim_runtime::rewire;

pub(super) const DRIVER: &str =
    "无法确认输出引脚的唯一驱动端。请检查是否悬空、多驱动、位宽冲突或位序不同。";

pub(super) struct Drivers {
    // Each confirmed output Pin is backed by one whole, ordered terminal.
    sources: BTreeMap<String, (String, u32, u32)>,
}

impl Drivers {
    pub(super) async fn read(host: &Host, doc: &Document, circuit: &Circuit) -> Result<Self> {
        let mut native = host.native.lock().await;
        let raw = native
            .electrical(&doc.snapshot(), &circuit.name)
            .await
            .map_err(|_| DRIVER)?;
        if raw["focus"]["circuit"] != circuit.name {
            return Err(DRIVER);
        }
        let scene = rewire::Observation::read(raw).map_err(|_| DRIVER)?;
        drop(native);
        let ids: BTreeSet<_> = scene.components.iter().map(|p| &p.id).collect();
        if ids.len() != scene.components.len()
            || ids.len() != circuit.components.len()
            || circuit.components.iter().any(|c| !ids.contains(&c.id))
        {
            return Err(DRIVER);
        }
        let confirmed = scene.sources();
        let mut sources = BTreeMap::new();
        for pin in scene.components.iter().filter(|part| part.factory == "Pin") {
            if pin
                .ends
                .iter()
                .any(|end| end.index == 0 && end.direction.as_deref() == Some("input"))
                && let Some(source) = confirmed.get(&(pin.id.clone(), 0))
            {
                sources.insert(pin.id.clone(), source.clone());
            }
        }
        Ok(Self { sources })
    }

    pub(super) fn source(&self, pin: &str, width: u32) -> Result<(&str, u32)> {
        let (id, index, _) = self
            .sources
            .get(pin)
            .filter(|(_, _, w)| *w == width)
            .ok_or(DRIVER)?;
        Ok((id, *index))
    }
}
