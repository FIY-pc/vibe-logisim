use super::{LogicDraft, binding::Board, invalid, layout::Plan, spec::LogicFunction};
use crate::{
    Host, Result, TestVector, TraceWatch,
    documents::interfaces::routing::{Scene, assert_connections},
};
use serde::Serialize;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use vibe_circuit_document::{Document, Edit};

/// Do not compare the local net *names* across revisions. Check a bijection
/// on old terminals, then independently check the new joins and drivers.
pub(super) fn connections(
    board: &Board,
    after: &Scene,
    outputs: &[super::spec::LogicOutput],
    plan: &Plan,
) -> Result<()> {
    if board.read.feedback || super::feedback::possible(after, &board.packages) {
        return Err(invalid(
            "检测到可能的反馈回路，无法保证所有输入历史下的行为，已停止生成。",
        ));
    }
    let prior = &board.scene;
    let placed = plan
        .edits
        .iter()
        .filter(|e| matches!(e, Edit::Place { .. }))
        .count();
    let old: BTreeMap<_, _> = prior.components.iter().map(|c| (&c.id, c)).collect();
    let now: BTreeMap<_, _> = after.components.iter().map(|c| (&c.id, c)).collect();
    if old.len() != prior.components.len() || now.len() != old.len() + placed {
        return Err(invalid("新旧元件数量与预览不一致，已停止生成。"));
    }
    let mut pairs = Vec::new();
    let mut nets = HashMap::new();
    let mut drivers = BTreeMap::new();
    let mut new_drivers = BTreeSet::new();
    for part in &after.components {
        let previous = old.get(&part.id);
        if let Some(before) = previous
            && (before.key() != part.key() || before.ends.len() != part.ends.len())
        {
            return Err(invalid("原有端口或元件发生变化，已停止生成。"));
        }
        for end in &part.ends {
            if end.width == Some(1)
                && let Some(net) = end.bits.first().and_then(|b| b.net.as_deref())
            {
                nets.insert(end.location, net);
                if end.direction.as_deref() == Some("output") {
                    *drivers.entry(net).or_insert(0usize) += 1;
                    if previous.is_none() {
                        new_drivers.insert(net);
                    }
                }
            }
        }
    }
    let targets: HashSet<_> = outputs
        .iter()
        .filter_map(|o| board.pins.get(&o.name).map(|p| &p.id))
        .collect();
    for (id, before) in &old {
        let part = now.get(id).ok_or_else(|| invalid("生成时丢失原有元件。"))?;
        for end in &before.ends {
            let found = part
                .ends
                .iter()
                .find(|e| {
                    e.index == end.index
                        && e.location == end.location
                        && e.width == end.width
                        && e.direction == end.direction
                })
                .ok_or_else(|| invalid("原有端口发生变化，已停止生成。"))?;
            if !targets.contains(id) {
                if found
                    .bits
                    .iter()
                    .any(|b| b.net.as_deref().is_some_and(|n| new_drivers.contains(n)))
                {
                    return Err(invalid("新增驱动会接入未选择的端口，请检查输出和接线。"));
                }
                pairs.push((end.clone(), found.clone()));
            }
        }
    }
    assert_connections(&pairs).map_err(|_| invalid("原有信号会断开或短接，已停止生成。"))?;
    for (from, to) in &plan.links {
        let net = nets.get(from);
        if net.is_none() || net != nets.get(to) || net.and_then(|n| drivers.get(n)) != Some(&1) {
            return Err(invalid(format!(
                "未能确认 ({}, {}) 到 ({}, {}) 的单驱动连接，请检查附近的元件和接线。",
                from.x, from.y, to.x, to.y
            )));
        }
    }
    for (index, a) in after.components.iter().enumerate() {
        for b in &after.components[index + 1..] {
            if old.contains_key(&a.id) && old.contains_key(&b.id) {
                continue;
            }
            let (a, b) = (&a.bounds, &b.bounds);
            if (a.x + a.width).min(b.x + b.width) - a.x.max(b.x) >= 10
                && (a.y + a.height).min(b.y + b.height) - a.y.max(b.y) >= 10
            {
                return Err(invalid(format!(
                    "生成后 ({}, {}) 附近会有元件重叠，请留出更多空间。",
                    a.x, a.y
                )));
            }
        }
    }
    Ok(())
}

#[derive(Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct LogicCheck {
    pub rows: usize,
    pub input_pins: Vec<String>,
    pub preserved: Vec<String>,
    pub reachable_rows: usize,
    pub unreached: BTreeMap<String, usize>,
    pub unconstrained: BTreeMap<String, usize>,
    pub parents: Vec<super::parents::ParentCheck>,
}

/// In ascending external-pin order, the corresponding row of the supplied
/// truth table and the original output columns. The result at that row was
/// checked on the candidate. Interactive inspection needs no live stimulus.
#[derive(Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct LogicSamples {
    pub(super) selected_rows: Vec<usize>,
    pub(super) preserved_columns: Vec<String>,
}

pub(super) fn vectors(names: &[String]) -> Vec<TestVector> {
    (0..1usize << names.len())
        .map(|i| TestVector {
            inputs: names
                .iter()
                .enumerate()
                .map(|(j, name)| (name.clone(), ((i >> (names.len() - 1 - j)) & 1) as u32))
                .collect(),
            expected: BTreeMap::new(),
        })
        .collect()
}

/// Count free cells before minimization chooses a concrete value for each.
pub(super) fn unconstrained(draft: &LogicDraft) -> BTreeMap<String, usize> {
    draft
        .outputs
        .iter()
        .filter_map(|out| {
            let count = out
                .column
                .as_ref()?
                .bytes()
                .filter(|b| matches!(b, b'x' | b'X'))
                .count();
            (count != 0).then(|| (out.name.clone(), count))
        })
        .collect()
}

/// Count specified truth cells that no external assignment exercises.
/// Their domain is the selected signals, not the list of physical pins.
pub(super) fn uncovered(draft: &LogicDraft, reached: &BTreeSet<usize>) -> BTreeMap<String, usize> {
    let rows = 1usize << draft.inputs.len();
    draft
        .outputs
        .iter()
        .filter_map(|output| {
            let count = (0..rows)
                .filter(|i| {
                    !reached.contains(i)
                        && output
                            .column
                            .as_ref()
                            .is_none_or(|column| matches!(column.as_bytes()[*i], b'0' | b'1'))
                })
                .count();
            (count != 0).then(|| (output.name.clone(), count))
        })
        .collect()
}
pub(super) fn require_assignment(row: &Value, index: usize, names: &[String]) -> Result<()> {
    for (i, name) in names.iter().enumerate() {
        let expected = (index >> (names.len() - 1 - i)) & 1;
        if row["inputs"][name].as_u64() != Some(expected as u64) {
            return Err(invalid("原生验证返回的输入顺序不一致，请重新核对。"));
        }
    }
    Ok(())
}

fn bit(row: &Value, key: &str, name: &str) -> Result<usize> {
    let signal = &row[key][name];
    signal["value"]
        .as_u64()
        .filter(|v| *v <= 1)
        .map(|v| v as usize)
        .ok_or_else(|| {
            invalid(format!(
                "输入 {} 时「{}」没有稳定的 0 或 1。请检查供电、悬空端口和驱动。",
                row["inputs"], name
            ))
        })
}

pub(super) fn watches(board: &Board, draft: &LogicDraft) -> Vec<TraceWatch> {
    draft
        .inputs
        .iter()
        .filter(|name| board.read.signals.contains(name))
        .filter_map(|name| {
            let source = board.tunnels.get(name).or_else(|| board.pins.get(name))?;
            Some(TraceWatch {
                component: source.id.clone(),
                port: 0,
                name: Some(name.clone()),
            })
        })
        .collect()
}

pub(super) fn selected_row(row: &Value, original: &Value, inputs: &[String]) -> Result<usize> {
    let mut selected = 0;
    for name in inputs {
        let value = if let Some(v) = row["inputs"][name].as_u64().filter(|v| *v <= 1) {
            v as usize
        } else {
            bit(original, "signals", name)?
        };
        selected = selected * 2 + value;
    }
    Ok(selected)
}

impl Host {
    pub(super) async fn check_logic(
        &self,
        original: &Document,
        candidate: &Document,
        circuit: &str,
        board: &Board,
        draft: &LogicDraft,
        functions: &[LogicFunction],
    ) -> Result<(LogicCheck, LogicSamples)> {
        let input_pins = if board.read.blank {
            &draft.inputs
        } else {
            &board.read.inputs
        };
        let watches = watches(board, draft);
        let baseline = if board.read.blank {
            Value::Null
        } else {
            self.verify_with_signals(original, circuit, vectors(input_pins), &watches)
                .await?
        };
        let result = self
            .verify_vectors_document(candidate, circuit, vectors(input_pins))
            .await?;
        let rows = 1usize << input_pins.len();
        let mut reached = BTreeSet::new();
        let mut samples = LogicSamples {
            selected_rows: Vec::with_capacity(rows),
            preserved_columns: board
                .read
                .connected
                .iter()
                .map(|_| String::with_capacity(rows))
                .collect(),
        };
        for index in 0..rows {
            let row = &result["rows"][index];
            let old = &baseline["rows"][index];
            if row["oscillating"] != false || !board.read.blank && old["oscillating"] != false {
                return Err(invalid(format!("输入 {} 时电路未稳定。", row["inputs"])));
            }
            // Do not attach a result to the wrong switch setting if a
            // runtime reorders or drops any input assignment.
            require_assignment(row, index, input_pins)?;
            if !board.read.blank {
                require_assignment(old, index, input_pins)?;
            }
            for (column, name) in samples
                .preserved_columns
                .iter_mut()
                .zip(&board.read.connected)
            {
                let original = bit(old, "outputs", name)?;
                if original != bit(row, "outputs", name)? {
                    return Err(invalid(format!(
                        "输入 {} 时旧输出「{name}」发生变化，已停止生成。",
                        row["inputs"]
                    )));
                }
                column.push(if original == 1 { '1' } else { '0' });
            }
            for name in &board.read.outputs {
                if !draft.outputs.iter().any(|o| &o.name == name)
                    && old["outputs"][name] != row["outputs"][name]
                {
                    return Err(invalid(format!(
                        "未选中的引脚「{name}」发生变化，已停止生成。"
                    )));
                }
            }
            let selected = selected_row(row, old, &draft.inputs)?;
            reached.insert(selected);
            samples.selected_rows.push(selected);
            for f in functions {
                let expected = f.column.as_bytes()[selected] - b'0';
                let actual = bit(row, "outputs", &f.name)?;
                if actual != expected as usize {
                    return Err(invalid(format!(
                        "输入 {} 时「{}」应为 {expected}，实际为 {actual}。未应用。",
                        row["inputs"], f.name
                    )));
                }
            }
        }
        let unreached = uncovered(draft, &reached);
        for output in &draft.outputs {
            if let Some(column) = &output.column
                && unreached.get(&output.name).copied()
                    == Some(column.bytes().filter(|b| matches!(b, b'0' | b'1')).count())
            {
                return Err(invalid(format!(
                    "没有一组输入能触发「{}」的指定值，无法验证。请检查已有信号或减少无关项。",
                    output.name
                )));
            }
        }
        Ok((
            LogicCheck {
                rows,
                input_pins: input_pins.clone(),
                preserved: board.read.connected.clone(),
                reachable_rows: reached.len(),
                unreached,
                unconstrained: unconstrained(draft),
                parents: self
                    .check_parents(original, candidate, circuit, &board.read.parents)
                    .await?,
            },
            samples,
        ))
    }
}
