//! Compare a stated requirement to the current sheet, including connected
//! outputs. This is a read. There is no candidate and no token to apply.
use super::{LogicDraft, binding::Board, check, invalid, spec};
use crate::{ErrorCode, Host, HostError, Result};
use logisim_core::generation::{Analysis, Cell};
use serde::Serialize;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct LogicComparison {
    input_pins: Vec<String>,
    input_components: Vec<String>,
    selected_rows: Vec<usize>,
    failures: Vec<usize>,
    reachable_rows: usize,
    unreached: BTreeMap<String, usize>,
    unconstrained: BTreeMap<String, usize>,
    feedback: bool,
    outputs: Vec<ComparedOutput>,
}
#[derive(Serialize, ts_rs::TS)]
pub struct ComparedOutput {
    name: String,
    component: String,
    // Both strings are in external pin order, even for internal signals.
    expected: String,
    actual: String,
    checked: usize,
    mismatches: usize,
}

fn compare(
    board: &Board,
    draft: &LogicDraft,
    spec: &Analysis,
    result: &Value,
) -> Result<LogicComparison> {
    let rows = 1usize << board.read.inputs.len();
    let mut selected_rows = Vec::with_capacity(rows);
    let mut failures = Vec::new();
    let mut outputs: Vec<_> = spec
        .outputs()
        .iter()
        .map(|o| ComparedOutput {
            name: o.name().to_string(),
            component: board.pins[o.name()].id.clone(),
            expected: String::with_capacity(rows),
            actual: String::with_capacity(rows),
            checked: 0,
            mismatches: 0,
        })
        .collect();
    for index in 0..rows {
        let row = &result["rows"][index];
        if row["oscillating"] != false {
            return Err(invalid(format!("输入 {} 时电路未稳定。", row["inputs"])));
        }
        check::require_assignment(row, index, &board.read.inputs)?;
        let selected = check::selected_row(row, row, &draft.inputs)?;
        selected_rows.push(selected);
        let mut failed = false;
        for (column, out) in outputs.iter_mut().zip(spec.outputs()) {
            let expected = match out.values()[selected] {
                Cell::Zero => '0',
                Cell::One => '1',
                Cell::DontCare => 'x',
            };
            let actual = match row["outputs"][&column.name]["bits"].as_str() {
                Some("0") => '0',
                Some("1") => '1',
                Some("x") => 'x',
                Some("E") => 'E',
                _ => return Err(invalid(format!("未读到「{}」的单比特输出。", column.name))),
            };
            column.expected.push(expected);
            column.actual.push(actual);
            if expected != 'x' {
                column.checked += 1;
                if expected != actual {
                    failed = true;
                    column.mismatches += 1;
                }
            }
        }
        if failed {
            failures.push(index);
        }
    }
    let reached: BTreeSet<_> = selected_rows.iter().copied().collect();
    Ok(LogicComparison {
        input_pins: board.read.inputs.clone(),
        input_components: board
            .read
            .inputs
            .iter()
            .map(|name| board.pins[name].id.clone())
            .collect(),
        selected_rows,
        failures,
        reachable_rows: reached.len(),
        unreached: check::uncovered(draft, &reached),
        unconstrained: check::unconstrained(draft),
        feedback: board.read.feedback,
        outputs,
    })
}

impl Host {
    pub(crate) async fn compare_logic(
        &self,
        id: &str,
        revision: &str,
        circuit: &str,
        draft: LogicDraft,
        pin_names: super::pin_names::PinNames,
    ) -> Result<LogicComparison> {
        let doc = self.checked_document(id, revision).await?;
        let deps = self.logic_dependencies(&doc).await?;
        let named = super::pin_names::named(&doc, circuit, &pin_names)?;
        let board = self.logic_board(&named, circuit).await?;
        if board.read.blank {
            return Err(invalid("空白页没有可核对的输出。"));
        }
        let spec = spec::parse(&draft)?.truth;
        board.check_inputs(&draft)?;
        for out in &draft.outputs {
            if !board.read.connected.contains(&out.name) && !board.read.outputs.contains(&out.name)
            {
                return Err(invalid(format!("未找到输出引脚「{}」。", out.name))
                    .with_context(serde_json::json!({"logic":{"output":out.name}})));
            }
        }
        let result = self
            .verify_with_signals(
                &named,
                circuit,
                check::vectors(&board.read.inputs),
                &check::watches(&board, &draft),
            )
            .await?;
        let comparison = compare(&board, &draft, &spec, &result)?;
        let current = self.checked_document(id, revision).await?;
        super::source_ready(&current)?;
        if current.path != doc.path
            || vibe_logisim_runtime::revision_dependencies(&current.snapshot())? != deps
        {
            return Err(HostError::new(
                ErrorCode::DependencyChanged,
                "文件或元件库已变化，请重新核对。",
            ));
        }
        Ok(comparison)
    }
}
