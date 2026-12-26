//! The desktop move gesture can leave a terminal behind when no route exists.
//! A program asking to preserve wires must see a failure in that case.
use crate::{Document, Edit, Native, Result, err, invalid};
use std::collections::{BTreeMap, BTreeSet};
use vibe_logisim_runtime::routing::{self, Scene};

fn failed(detail: impl ToString) -> crate::Error {
    err("REWIRE", detail)
}

pub(super) async fn preview(
    native: &mut Native,
    doc: &Document,
    expected: &str,
    circuit: &str,
    edit: &Edit,
) -> Result<Document> {
    let Edit::Move { ids, delta, detach } = edit else {
        return Err(invalid("请选择要移动的元件或导线"));
    };
    let selected: BTreeSet<_> = ids.iter().collect();
    if selected.is_empty() || selected.len() != ids.len() {
        return Err(invalid("请选择要移动的对象，且不要重复选择"));
    }
    doc.check(expected)?;
    let before = doc.snapshot();
    let connect = !detach.unwrap_or(false);
    let gesture = native
        .moves(&before, circuit, ids, *delta, connect)
        .await
        .map_err(failed)?;
    if connect && !gesture.unconnected.is_empty() {
        return Err(failed("无法为所有端口保留接线，请换一个位置"));
    }
    let mut next = doc.fork();
    next.translate_with_ports(
        expected,
        circuit,
        ids,
        *delta,
        gesture.wires,
        &gesture.ports,
    )?;
    let old =
        Scene::read(native.layout(&before, circuit).await.map_err(failed)?).map_err(failed)?;
    let new = Scene::read(
        native
            .layout(&next.snapshot(), circuit)
            .await
            .map_err(failed)?,
    )
    .map_err(failed)?;
    routing::assert_collision(&old, &new.components).map_err(failed)?;
    let mut lookup = BTreeMap::new();
    for c in &new.components {
        if lookup.insert(c.key(), c).is_some() {
            return Err(failed("无法唯一对应重叠元件"));
        }
    }
    if connect {
        let mut pairs = Vec::new();
        for c in &old.components {
            let (name, (x, y)) = c.key();
            let at = if selected.contains(&c.id) {
                (
                    x.checked_add(delta.x).ok_or_else(|| invalid("坐标越界"))?,
                    y.checked_add(delta.y).ok_or_else(|| invalid("坐标越界"))?,
                )
            } else {
                (x, y)
            };
            let target = lookup
                .remove(&(name, at))
                .ok_or_else(|| failed("无法对应移动后的元件"))?;
            for end in &c.ends {
                let to = target
                    .ends
                    .iter()
                    .find(|t| t.index == end.index && t.width == end.width)
                    .ok_or_else(|| failed("移动改变了原有端口"))?;
                pairs.push((end.clone(), to.clone()));
            }
        }
        routing::assert_connections(&pairs).map_err(failed)?;
    }
    Ok(next)
}
