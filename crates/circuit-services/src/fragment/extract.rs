//! Promote a tested selection without tree surgery on its source definition.
use super::network::{Network, conflict};
use crate::{Document, Edit, Native, Result, invalid, text};
use serde::Deserialize;
use serde_json::Value;
use std::collections::{BTreeSet, HashSet};
use vibe_circuit_document::Point;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Pin {
    label: String,
    component: String,
    port: u32,
    output: bool,
    // From the selected terminal to the new pin, excluding the terminal.
    route: Vec<Point>,
}

fn label_ok(label: &str) -> bool {
    !label.trim().is_empty() && label == label.trim() && !label.chars().any(char::is_control)
}

fn add_pins(doc: &Document, name: &str, before: &Network, pins: &[Pin]) -> Result<Document> {
    if pins.is_empty() {
        return Ok(doc.fork());
    }
    let library = doc
        .snapshot()
        .libraries()
        .into_iter()
        .find(|(_, d)| d == "#Wiring")
        .ok_or_else(|| invalid("添加接口需要线路库"))?
        .0;
    let sheet = doc
        .circuit_view(name)?
        .ok_or_else(|| invalid("找不到子电路"))?;
    let mut edits = vec![];
    let mut wires = vec![];
    let mut occupied: HashSet<_> = sheet.components.iter().map(|p| p.location).collect();
    for pin in pins {
        let end = before.end(&pin.component, pin.port)?;
        let &at = pin.route.last().ok_or_else(|| invalid("请指定引脚位置"))?;
        if !occupied.insert(at) || before.has_end_at(at) {
            return Err(conflict("请给新引脚指定空闲位置"));
        }
        if !(1..=32).contains(&end.width()) || !label_ok(&pin.label) {
            return Err(invalid("引脚需有名称且位宽在 1–32 之间"));
        }
        let mut points = vec![end.location];
        points.extend_from_slice(&pin.route);
        if points
            .windows(2)
            .any(|p| (p[0].x == p[1].x) == (p[0].y == p[1].y))
        {
            return Err(invalid("请指定水平或竖直连线，必要时添加拐点"));
        }
        let penultimate = points[points.len() - 2];
        let facing = if penultimate.x < at.x {
            "west"
        } else if penultimate.x > at.x {
            "east"
        } else if penultimate.y < at.y {
            "north"
        } else {
            "south"
        };
        edits.push(Edit::Place {
            name: "Pin".into(),
            library: Some(library.clone()),
            location: at,
            attributes: [
                ("label".into(), pin.label.clone()),
                ("width".into(), end.width().to_string()),
                ("output".into(), pin.output.to_string()),
                ("tristate".into(), "false".into()),
                ("facing".into(), facing.into()),
            ]
            .into(),
        });
        wires.push(Edit::Wire { points });
    }
    edits.extend(wires);
    let next = doc.preview(&doc.revision(), name, Edit::Batch { edits })?;
    let actual = next
        .circuit_view(name)?
        .ok_or_else(|| invalid("找不到子电路"))?;
    let segments: HashSet<_> = actual.wires.iter().map(|w| (w.from, w.to)).collect();
    if sheet
        .wires
        .iter()
        .any(|w| !segments.contains(&(w.from, w.to)))
    {
        return Err(conflict("新接口会改变保留的线段，请换一个接点或引脚位置"));
    }
    Ok(next)
}

pub(crate) async fn extract(native: &mut Native, doc: &Document, req: &Value) -> Result<Document> {
    let circuit = text(req, "circuit")?;
    let name = text(req, "name")?;
    let keep = BTreeSet::<String>::deserialize(&req["keep"]).map_err(invalid)?;
    let pins = Vec::<Pin>::deserialize(&req["pins"]).map_err(invalid)?;
    let local = super::snapshot(doc, circuit, keep.clone(), vec![])?;
    local.check(text(req, "preview")?)?;
    let copy = doc.preview_selection(text(req, "revision")?, circuit, name, &keep)?;
    let before = Network::read(native, &local, circuit).await?;
    let candidate = add_pins(&copy, name, &before, &pins)?;
    let after = Network::read(native, &candidate, name).await?;
    after.check_drivers()?;
    before.preserve(&after, |_| false)?;
    let (ports, _) = native
        .electrical_interface(&candidate.snapshot(), name)
        .await
        .map_err(conflict)?;
    let sheet = candidate
        .circuit_view(name)?
        .ok_or_else(|| invalid("找不到子电路"))?;
    let mut labels = HashSet::new();
    let mut terminals = HashSet::new();
    if ports
        .iter()
        .any(|p| !label_ok(&p.label) || !labels.insert(&p.label) || !terminals.insert((p.x, p.y)))
    {
        return Err(conflict("引脚应有独立的名称和位置"));
    }
    if !ports.iter().any(|p| p.direction == "output") {
        return Err(conflict("请为这个子电路指定输出引脚"));
    }
    for pin in &pins {
        let at = pin.route.last().ok_or_else(|| invalid("请指定引脚位置"))?;
        let expected = after.end(&pin.component, pin.port)?;
        let actual = ports
            .iter()
            .find(|p| p.label == pin.label)
            .ok_or_else(|| conflict("未找到新增的接口"))?;
        if actual.direction != if pin.output { "output" } else { "input" }
            || actual.width != expected.width()
            || (actual.internal_x, actual.internal_y) != (at.x, at.y)
        {
            return Err(conflict("新增接口的名称、位置或类型已改变"));
        }
        let anchor = sheet
            .components
            .iter()
            .find(|c| c.location == *at && c.name == "Pin")
            .ok_or_else(|| conflict("找不到新增的引脚"))?;
        if expected.nets().ne(after.end(&anchor.id, 0)?.nets()) {
            return Err(conflict(format!("{} 的逐位接线已改变", pin.label)));
        }
    }
    if req["replaceAt"].is_null() {
        return Ok(candidate);
    }
    let replacement = Replacement {
        circuit,
        name,
        keep,
        pins,
        at: Point::deserialize(&req["replaceAt"]).map_err(invalid)?,
    };
    replacement.apply(native, &candidate).await
}

// An optional substitution is intentionally much narrower than copying.
// Never move the old wires or infer which pin a new instance should use.
struct Replacement<'a> {
    circuit: &'a str,
    name: &'a str,
    keep: BTreeSet<String>,
    pins: Vec<Pin>,
    at: Point,
}

impl Replacement<'_> {
    async fn apply(self, native: &mut Native, doc: &Document) -> Result<Document> {
        let Self {
            circuit,
            name,
            keep,
            pins,
            at,
        } = self;
        let original = doc
            .circuit_view(circuit)?
            .ok_or_else(|| invalid("找不到原电路"))?;
        for part in &original.components {
            if keep.contains(&part.id) {
                if part.name == "Pin" && part.library.is_some() {
                    return Err(conflict("原图引脚不能随实例替换"));
                }
            } else if part.location == at {
                return Err(conflict("新实例位置已有元件"));
            }
        }
        let edit = Edit::Batch {
            edits: vec![
                Edit::Delete {
                    ids: keep.iter().cloned().collect(),
                },
                Edit::Place {
                    name: name.to_owned(),
                    library: None,
                    location: at,
                    attributes: Default::default(),
                },
            ],
        };
        let next = doc.preview(&doc.revision(), circuit, edit.clone())?;
        let next = crate::interface::verify_edit(native, doc, circuit, &edit, next).await?;
        let updated = next
            .circuit_view(circuit)?
            .ok_or_else(|| invalid("找不到更新的原电路"))?;
        if original
            .wires
            .iter()
            .filter(|w| !keep.contains(&w.id))
            .map(|w| (w.from, w.to))
            .ne(updated.wires.iter().map(|w| (w.from, w.to)))
        {
            return Err(conflict("替换会改变原图中的其他导线"));
        }
        let instance = updated
            .components
            .iter()
            .find(|p| p.name == name && p.library.is_none() && p.location == at)
            .ok_or_else(|| conflict("找不到新放置的实例"))?;
        let (ports, uses) = native
            .electrical_interface(&next.snapshot(), name)
            .await
            .map_err(conflict)?;
        let [usage] = uses.as_slice() else {
            return Err(conflict("无法唯一对应新实例"));
        };
        if usage.circuit != circuit
            || usage.ports.len() != pins.len()
            || (usage.x, usage.y) != (at.x, at.y)
        {
            return Err(conflict("新实例的端口或位置与指定不符"));
        }
        let before = Network::read(native, doc, circuit).await?;
        let after = Network::read(native, &next, circuit).await?;
        before.check_drivers()?;
        after.check_drivers()?;
        let mut map = before.preserve(&after, |id| keep.contains(id))?;
        for pin in &pins {
            let binding = ports
                .iter()
                .find(|p| p.label == pin.label)
                .and_then(|p| usage.ports.get(&p.id))
                .ok_or_else(|| conflict("不能对应替换后的引脚"))?;
            let old = before.end(&pin.component, pin.port)?;
            let new = after.end(&instance.id, binding.index)?;
            if new.location != old.location
                || new.direction != if pin.output { "output" } else { "input" }
            {
                return Err(conflict(format!(
                    "实例的 {} 与原端口不重合，请保留原图单独放置",
                    pin.label
                )));
            }
            map.pair(old, new)?;
        }
        Ok(next)
    }
}
