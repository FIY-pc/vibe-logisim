//! Only the selected binary specification goes into logisim-rs. Never parse,
//! normalise or regenerate the user's project with the synthesis engine.
use super::invalid;
use crate::Result;
use logisim_core::{
    Circuit,
    generation::{Analysis, Cell, GateBasis, GenerationOptions, Minimizer},
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

#[derive(Clone, Debug, Deserialize, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LogicDraft {
    pub inputs: Vec<String>,
    pub outputs: Vec<LogicOutput>,
    #[serde(default)]
    pub two_input_only: bool,
    #[serde(default)]
    pub nand_only: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize, ts_rs::TS)]
#[serde(deny_unknown_fields)]
pub struct LogicOutput {
    pub name: String,
    #[ts(optional)]
    pub expression: Option<String>,
    // Ascending binary rows, first input most significant.
    #[ts(optional)]
    pub column: Option<String>,
}

#[derive(Serialize, ts_rs::TS)]
pub struct LogicFunction {
    pub name: String,
    pub expression: String,
    // The realised value for every row, including free cells.
    pub column: String,
}

pub(super) struct Synthesis {
    pub circuit: Circuit,
    pub functions: Vec<LogicFunction>,
    pub shared: BTreeSet<String>,
}

pub(super) fn valid_name(name: &str) -> bool {
    let mut chars = name.chars();
    name.chars().count() <= 32
        && chars.next().is_some_and(char::is_alphabetic)
        && chars.all(|c| c.is_alphanumeric() || c == '_')
}

pub(super) fn check_name(name: &str) -> Result<()> {
    if valid_name(name) {
        Ok(())
    } else {
        Err(invalid(format!(
            "请修改名称「{name}」。须以字母或汉字开头，只含字母、汉字、数字和下划线，最多 32 个字符。"
        )))
    }
}

pub(super) struct Parsed {
    pub truth: Analysis,
    pub linked: Option<super::linked::Linked>,
}

pub(super) fn check_text(name: &str, text: &str) -> Result<()> {
    if text.trim().is_empty() {
        return Err(invalid(format!("输出「{name}」缺少表达式。")));
    }
    if text.len() > 1024 {
        return Err(invalid(format!(
            "输出「{name}」的表达式太长，请拆成几部分。"
        )));
    }
    Ok(())
}

pub(super) fn expression_error(name: &str, e: logisim_core::generation::Error) -> crate::HostError {
    let error = |why: &str| invalid(format!("输出「{name}」{why}"));
    match e.message {
        "Unknown input variable:" => error(&format!(
            "引用了未选择的输入「{}」。请检查名称或选中该输入。",
            e.detail
        )),
        "Expected closing parenthesis at character:" => {
            error(&format!("第 {} 个字符前缺少右括号。", e.detail))
        }
        "Expected an operand at character:" => error(&format!(
            "第 {} 个字符处需要输入名、0、1 或括号。",
            e.detail
        )),
        "Unexpected expression token at character:" => {
            error(&format!("第 {} 个字符无法识别。", e.detail))
        }
        _ => error("的表达式过于复杂，请简化后重试。"),
    }
}

pub(super) fn parse(draft: &LogicDraft) -> Result<Parsed> {
    // The native independent check can drive at most 1024 combinations.
    if draft.inputs.len() > 10 || !(1..=8).contains(&draft.outputs.len()) {
        return Err(invalid("请选择至多 10 个输入，填写 1 到 8 个输出。"));
    }
    let mut analysis = Analysis::default();
    let mut names = BTreeSet::new();
    for name in draft
        .inputs
        .iter()
        .chain(draft.outputs.iter().map(|o| &o.name))
    {
        check_name(name)?;
        if !names.insert(name) {
            return Err(invalid(format!(
                "名称「{name}」重复了。请为每个输入和输出使用不同名称。"
            )));
        }
    }
    for name in &draft.inputs {
        analysis
            .add_input(name.clone())
            .map_err(|e| invalid(e.to_string()))?;
    }
    for (index, out) in draft.outputs.iter().enumerate() {
        let error = |why: &str| invalid(format!("输出「{}」{why}", out.name));
        analysis
            .add_output(out.name.clone())
            .map_err(|e| invalid(e.to_string()))?;
        match (&out.expression, &out.column) {
            (Some(text), None) => {
                check_text(&out.name, text)?;
                if let Err(e) = analysis.apply_expression(index, text) {
                    if e.message == "Unknown input variable:"
                        && draft.outputs.iter().any(|v| v.name == e.detail)
                    {
                        return super::linked::parse(draft);
                    }
                    return Err(expression_error(&out.name, e));
                }
            }
            (None, Some(column)) => {
                if column.len() != analysis.rows()
                    || !column
                        .bytes()
                        .all(|b| matches!(b, b'0' | b'1' | b'x' | b'X'))
                {
                    return Err(error(&format!(
                        "需要 {} 行真值，每行填写 0、1 或 x。",
                        analysis.rows()
                    )));
                }
                if !column.contains(['0', '1']) {
                    return Err(error("的真值表至少要指定一行 0 或 1。"));
                }
                for (row, byte) in column.bytes().enumerate() {
                    let cell = match byte {
                        b'0' => Cell::Zero,
                        b'1' => Cell::One,
                        _ => Cell::DontCare,
                    };
                    analysis
                        .set_cell(index, row, cell)
                        .map_err(|e| invalid(e.to_string()))?;
                }
            }
            _ => return Err(error("须提供一条表达式或一列真值。")),
        }
    }
    Ok(Parsed {
        truth: analysis,
        linked: None,
    })
}

pub(super) fn build(draft: &LogicDraft) -> Result<Synthesis> {
    let Parsed {
        truth: analysis,
        linked,
    } = parse(draft)?;
    let generator = linked.as_ref().map_or(&analysis, |l| &l.generator);
    let options = GenerationOptions {
        two_input_only: draft.two_input_only,
        basis: if draft.nand_only {
            GateBasis::Nand
        } else {
            GateBasis::Standard
        },
    };
    let (mut circuit, resolved) = Minimizer::default()
        .generate_with_expressions(generator, options, || false)
        .map_err(|e| invalid(format!("综合规模过大，请拆分输出或简化逻辑。{e}")))?;
    if circuit.components.len() > 160 || circuit.wires.len() > 800 {
        return Err(invalid("生成的电路过大，请分批补接或简化输入条件。"));
    }
    let mut functions = Vec::new();
    for (index, output) in analysis.outputs().iter().enumerate() {
        let exp = resolved
            .supplied_expression(index)
            .ok_or_else(|| invalid("没有得到综合表达式。"))?;
        let mut column = String::with_capacity(analysis.rows());
        for (row, expected) in output.values().iter().enumerate() {
            let bits = linked.as_ref().map_or(row, |l| l.assignments[row]);
            let found = exp.evaluate(bits, generator.inputs().len());
            if *expected != Cell::DontCare && *expected != Cell::from(found) {
                return Err(invalid(format!(
                    "输出「{}」的第 {} 行化简结果不符。",
                    output.name(),
                    row + 1
                )));
            }
            column.push(if found { '1' } else { '0' });
        }
        functions.push(LogicFunction {
            name: output.name().to_string(),
            expression: exp.text(generator.inputs()),
            column,
        });
    }
    let shared = if let Some(links) = linked {
        links.restore(&mut circuit, draft)?
    } else {
        BTreeSet::new()
    };
    Ok(Synthesis {
        circuit,
        functions,
        shared,
    })
}
