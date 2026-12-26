use super::conflict;
use crate::{Document, Native, Result, text};
use serde::Deserialize;
use serde_json::Value;
use std::collections::BTreeMap;
use vibe_circuit_document::{
    Point,
    symbol::{self, Symbol, SymbolShape},
};

pub(super) async fn read(native: &mut Native, doc: &Document, circuit: &str) -> Result<Symbol> {
    let data = native
        .interface(&doc.snapshot(), circuit)
        .await
        .map_err(conflict)?;
    symbol::read(&data).map_err(conflict)
}

pub(crate) async fn describe(native: &mut Native, doc: &Document, circuit: &str) -> Result<Value> {
    let model = read(native, doc, circuit).await?;
    serde_json::to_value(model).map_err(conflict)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Layout {
    ports: BTreeMap<String, Point>,
    anchor: Point,
    shapes: Vec<SymbolShape>,
}

pub(crate) async fn replace(native: &mut Native, doc: &Document, req: &Value) -> Result<Document> {
    let circuit = text(req, "circuit")?;
    let expected = text(req, "revision")?;
    let Layout {
        mut ports,
        anchor,
        shapes,
    } = Layout::deserialize(&req["symbol"]).map_err(conflict)?;
    let before = read(native, doc, circuit).await?;
    let mut model = before.clone();
    let mut draft = model.draft.clone();
    let mut updated = BTreeMap::new();
    for p in &mut draft.ports {
        let point = ports
            .remove(&p.id)
            .ok_or_else(|| conflict(format!("未指定引脚 {} 的位置", p.label)))?;
        p.x = point.x;
        p.y = point.y;
        updated.insert(p.id.clone(), p.clone());
    }
    if !ports.is_empty() {
        return Err(conflict("存在无法对应的引脚"));
    }
    if [anchor.x, anchor.y]
        .iter()
        .any(|n| n % 10 != 0 || !(-6000..=6000).contains(n))
    {
        return Err(conflict("封装锚点需对齐 10 格网且坐标不能超过 6000"));
    }
    model.anchor = [
        ("x".into(), (anchor.x - 3).to_string()),
        ("y".into(), (anchor.y - 3).to_string()),
        ("width".into(), "6".into()),
        ("height".into(), "6".into()),
        ("facing".into(), "east".into()),
    ]
    .into();
    draft.shapes = shapes;
    let next = doc.preview_symbol(expected, circuit, &model, &draft)?;
    let actual = read(native, &next, circuit).await?;
    symbol::assert_accepted(&draft, &updated, &actual).map_err(conflict)?;
    if actual.default
        || !["x", "y", "width", "height", "facing"]
            .iter()
            .all(|&k| model.anchor.get(k) == actual.anchor.get(k))
    {
        return Err(conflict("原生运行时未接受封装锚点"));
    }

    reconnect(native, doc, next, circuit, &before, &actual).await
}

pub(super) async fn reconnect(
    native: &mut Native,
    doc: &Document,
    mut next: Document,
    circuit: &str,
    before: &Symbol,
    actual: &Symbol,
) -> Result<Document> {
    // A native reader that missed an instance cannot prove its contacts.
    let current = super::checked_bindings(doc, circuit, &before.draft.ports, &before.uses)?;
    let proposed = super::checked_bindings(&next, circuit, &actual.draft.ports, &actual.uses)?;
    if current.keys().ne(proposed.keys()) {
        return Err(conflict("封装修改改变了实例范围"));
    }
    if before.uses.is_empty() {
        return Ok(next);
    }
    let change = vibe_logisim_runtime::interface_change::InterfaceChange {
        before,
        proposed: actual,
        circuit,
        detached: &Default::default(),
    };
    let plan = change
        .prepare(native, &doc.snapshot(), &next.snapshot())
        .await
        .map_err(conflict)?;
    if plan.impacts.iter().any(|impact| impact.detached_ports > 0) {
        return Err(conflict("封装修改无法保留全部端口"));
    }
    next = next.preview_symbol_wires(circuit, &plan.wires)?;
    change
        .verify(native, &next.snapshot(), &plan)
        .await
        .map_err(conflict)?;
    Ok(next)
}
