//! A dangling pin in a definition can drive a live branch in its callers.
//! Walk reverse references in this file only. Check every affected sheet,
//! even when a grandparent would mask an error on an intermediate output.
use super::{
    binding::{self, Board},
    check::{connections, vectors},
    invalid,
    layout::Plan,
};
use crate::{Host, Result};
use serde::Serialize;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use vibe_circuit_document::{Document, DocumentView};

/// Names alone could conflate a local definition and a file library.
/// Require the file and runtime to agree on each affected instance.
pub(super) fn collect(view: &DocumentView, obs: &Value, circuit: &str) -> Result<Vec<String>> {
    let missing = || invalid("无法确定子电路的引用关系，请先检查工程和元件库。");
    let mut local = BTreeMap::<&str, BTreeSet<(&str, &str)>>::new();
    let mut native = BTreeMap::<&str, BTreeSet<(&str, &str)>>::new();
    let mut names = BTreeSet::new();
    for page in &view.circuits {
        if !names.insert(page.name.as_str()) {
            return Err(missing());
        }
        for c in &page.components {
            if c.library.as_deref().is_none_or(str::is_empty) {
                local
                    .entry(&c.name)
                    .or_default()
                    .insert((&page.name, &c.id));
            }
        }
    }
    for page in obs["project"]["circuits"].as_array().ok_or_else(missing)? {
        let caller = page["name"].as_str().ok_or_else(missing)?;
        for sub in page["instances"].as_array().ok_or_else(missing)? {
            let target = sub["target"].as_str().ok_or_else(missing)?;
            let id = sub["instanceId"].as_str().ok_or_else(missing)?;
            native.entry(target).or_default().insert((caller, id));
        }
    }
    let mut pages = vec![circuit];
    let mut index = 0;
    while let Some(&target) = pages.get(index) {
        index += 1;
        if local.get(target) != native.get(target) {
            return Err(missing());
        }
        for &(caller, _) in local.get(target).into_iter().flatten() {
            if caller == circuit || caller == target {
                return Err(invalid("电路存在循环引用，请先检查子电路。"));
            }
            if !pages.contains(&caller) {
                if pages.len() > 8 {
                    return Err(invalid("受影响的上层电路超过 8 张，暂时无法逐页验证。"));
                }
                pages.push(caller);
            }
        }
    }
    Ok(pages.into_iter().skip(1).map(str::to_owned).collect())
}

#[derive(Serialize, ts_rs::TS)]
pub struct ParentCheck {
    circuit: String,
    rows: usize,
    // Outputs with at least one previously undefined bit that is now defined.
    resolved: BTreeSet<String>,
}

fn compare(board: &Board, before: &Value, after: &Value, circuit: &str) -> Result<ParentCheck> {
    let rows = 1usize << board.read.inputs.len();
    let mut resolved = BTreeSet::new();
    for i in 0..rows {
        let (a, b) = (&before["rows"][i], &after["rows"][i]);
        if a["oscillating"] != false || b["oscillating"] != false || a["inputs"] != b["inputs"] {
            return Err(invalid(format!("输入 {} 时无法确认稳定值。", b["inputs"])));
        }
        for name in board.read.connected.iter().chain(&board.read.outputs) {
            let old = a["outputs"][name]["bits"].as_str();
            let new = b["outputs"][name]["bits"].as_str();
            match (old, new) {
                (Some("0" | "1" | "x"), _) if old == new => {}
                (Some("x"), Some("0" | "1")) => {
                    resolved.insert(name.clone());
                }
                _ => {
                    return Err(invalid(format!(
                        "输入 {} 时输出「{name}」未通过核对（{} → {}）。请检查接线和驱动。",
                        b["inputs"],
                        old.unwrap_or("?"),
                        new.unwrap_or("?")
                    )));
                }
            }
        }
    }
    Ok(ParentCheck {
        circuit: circuit.to_owned(),
        rows,
        resolved,
    })
}

impl Host {
    pub(super) async fn check_parents(
        &self,
        original: &Document,
        candidate: &Document,
        circuit: &str,
        parents: &[String],
    ) -> Result<Vec<ParentCheck>> {
        let mut checks = Vec::new();
        let allowed: BTreeSet<_> = std::iter::once(circuit)
            .chain(parents.iter().map(String::as_str))
            .collect();
        for parent in parents {
            let check = self
                .check_parent(original, candidate, parent, &allowed)
                .await
                .map_err(|e| invalid(format!("无法保护上层电路「{parent}」。{e}")))?;
            checks.push(check);
        }
        Ok(checks)
    }
    async fn check_parent(
        &self,
        original: &Document,
        candidate: &Document,
        parent: &str,
        allowed: &BTreeSet<&str>,
    ) -> Result<ParentCheck> {
        let board = {
            let mut native = self.native.lock().await;
            let before = native.observe(&original.snapshot(), parent).await?;
            let board = Board::read(original, parent, &before, Some(allowed))?;
            let after = native.observe(&candidate.snapshot(), parent).await?;
            let scene = binding::scene(candidate, parent, &after)?;
            connections(&board, &scene, &[], &Plan::default())?;
            board
        };
        let before = self
            .verify_vectors_document(original, parent, vectors(&board.read.inputs))
            .await?;
        let after = self
            .verify_vectors_document(candidate, parent, vectors(&board.read.inputs))
            .await?;
        compare(&board, &before, &after, parent)
    }
}
