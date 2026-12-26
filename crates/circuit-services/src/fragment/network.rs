//! Compare terminal geometry and the equivalence relation on terminal bits.
//! A native net ID is useful inside one observation only.
use crate::{Document, Native, Result, err};
use serde::Deserialize;
use std::collections::{BTreeMap, HashMap};
use vibe_circuit_document::Point;
use vibe_logisim_runtime::rewire;

pub(super) fn conflict(reason: impl ToString) -> crate::Error {
    err("INTERFACE", reason)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Component {
    component_id: String,
    factory_class: String,
    ends: Vec<Terminal>,
}

impl Component {
    fn passive(&self) -> bool {
        matches!(
            self.factory_class.as_str(),
            "com.cburch.logisim.circuit.SplitterFactory" | "com.cburch.logisim.std.wiring.Tunnel"
        )
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Terminal {
    pub index: u32,
    pub location: Point,
    pub direction: String,
    width: u32,
    semantic_role: Option<String>,
    net_bits: Vec<Bit>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Bit {
    bit: u32,
    net_id: String,
}

impl Terminal {
    pub fn nets(&self) -> impl Iterator<Item = &str> {
        self.net_bits.iter().map(|b| b.net_id.as_str())
    }
    pub fn width(&self) -> u32 {
        self.width
    }
}

pub(super) struct Network {
    parts: BTreeMap<String, Component>,
    drivers: HashMap<String, usize>,
}

impl Network {
    pub async fn read(native: &mut Native, doc: &Document, name: &str) -> Result<Self> {
        let raw = native
            .electrical(&doc.snapshot(), name)
            .await
            .map_err(conflict)?;
        if raw["focus"]["circuit"] != name
            || !rewire::uncertain_nets(raw).map_err(conflict)?.is_empty()
            || !raw["focus"]["widthIncompatibilities"]
                .as_array()
                .is_some_and(|v| v.is_empty())
        {
            return Err(conflict("无法确认片段中的全部位宽和接线"));
        }
        let mut parts = BTreeMap::new();
        let mut drivers = HashMap::new();
        let components: Vec<Component> =
            Vec::deserialize(&raw["focus"]["components"]).map_err(conflict)?;
        for mut part in components {
            let passive = part.passive();
            part.ends.sort_by_key(|e| e.index);
            for end in &mut part.ends {
                end.net_bits.sort_by_key(|bit| bit.bit);
                if end.width == 0
                    || end.net_bits.iter().map(|b| b.bit).ne(0..end.width)
                    || (!passive && !matches!(end.direction.as_str(), "input" | "output"))
                {
                    return Err(conflict("端口方向或逐位接线无法确认"));
                }
                if !passive && end.direction == "output" {
                    for net in end.nets() {
                        *drivers.entry(net.to_owned()).or_insert(0) += 1;
                    }
                }
            }
            if parts.insert(part.component_id.clone(), part).is_some() {
                return Err(conflict("元件无法唯一对应"));
            }
        }
        let sheet = doc
            .circuit_view(name)?
            .ok_or_else(|| conflict("找不到电路"))?;
        if sheet.components.len() != parts.len()
            || sheet.components.iter().any(|p| !parts.contains_key(&p.id))
        {
            return Err(conflict("原生电路未完整载入元件"));
        }
        Ok(Self { parts, drivers })
    }

    pub fn end(&self, id: &str, index: u32) -> Result<&Terminal> {
        self.parts
            .get(id)
            .and_then(|p| p.ends.iter().find(|e| e.index == index))
            .ok_or_else(|| conflict(format!("无法确认端口 {id}.{index}")))
    }

    pub fn check_drivers(&self) -> Result<()> {
        for part in self.parts.values() {
            let passive = part.passive();
            for end in &part.ends {
                if !passive && end.nets().any(|n| self.drivers.get(n) != Some(&1)) {
                    return Err(conflict(format!(
                        "{} 的端口 {} 有未接线或多驱动的位",
                        part.component_id, end.index
                    )));
                }
            }
        }
        Ok(())
    }

    pub fn preserve<'a>(
        &'a self,
        after: &'a Self,
        skip: impl Fn(&str) -> bool,
    ) -> Result<Mapping<'a>> {
        let mut map = Mapping::default();
        for (id, part) in &self.parts {
            if skip(id) {
                continue;
            }
            let other = after
                .parts
                .get(id)
                .ok_or_else(|| conflict(format!("元件 {id} 已改变")))?;
            if part.factory_class != other.factory_class || part.ends.len() != other.ends.len() {
                return Err(conflict(format!("元件 {id} 的类型或端口数已改变")));
            }
            for end in &part.ends {
                let target = after.end(id, end.index)?;
                if end.width != target.width
                    || end.direction != target.direction
                    || end.location != target.location
                    || end.semantic_role != target.semantic_role
                {
                    return Err(conflict(format!("元件 {id} 的端口 {} 已改变", end.index)));
                }
                map.pair(end, target)?;
            }
        }
        Ok(map)
    }

    pub fn has_end_at(&self, point: Point) -> bool {
        self.parts
            .values()
            .any(|p| p.ends.iter().any(|e| e.location == point))
    }
}

#[derive(Default)]
pub(super) struct Mapping<'a> {
    forward: HashMap<&'a str, &'a str>,
    reverse: HashMap<&'a str, &'a str>,
}
impl<'a> Mapping<'a> {
    pub fn pair(&mut self, old: &'a Terminal, new: &'a Terminal) -> Result<()> {
        if old.width != new.width {
            return Err(conflict("端口位宽改变"));
        }
        for (left, right) in old.nets().zip(new.nets()) {
            if self.forward.insert(left, right).is_some_and(|n| n != right)
                || self.reverse.insert(right, left).is_some_and(|n| n != left)
            {
                return Err(conflict("接线会短接、断开或改变原位序"));
            }
        }
        Ok(())
    }
}
