//! Only the selected binary specification goes into logisim-rs. Never parse,
//! normalise or regenerate the user's project with the synthesis engine.
use super::invalid;
use crate::Result;
use logisim_core::{
    Circuit,
    generation::{Analysis, Cell, GateBasis, GenerationOptions, Minimizer},
};
use serde::{Deserialize, Serialize};
use serde_json::json;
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

// Offsets refer to the submitted expression, not to a desktop document or
// to the editor's line numbers. The generator uses one-based Unicode scalars.
fn expression_at(output: &str, text: &str, byte: usize, length: usize) -> serde_json::Value {
    json!({"logic": {
        "output":output, "character":text[..byte].chars().count()+1, "length":length
    }})
}

/// The upstream grammar permits implicit AND. When pin names are inferred,
/// "A OR B" would synthesize three inputs and even pass a second check
/// against the same draft. Require operators in ambiguous positions only.
/// A real pin called OR is still usable in e.g. "A & OR & B".
fn check_operands(output: &str, text: &str) -> Result<()> {
    let mut chars = text.char_indices().peekable();
    while let Some((start, c)) = chars.next() {
        if c.is_alphabetic() {
            while chars
                .peek()
                .is_some_and(|(_, c)| c.is_alphanumeric() || *c == '_')
            {
                chars.next();
            }
            let end = chars.peek().map_or(text.len(), |(i, _)| *i);
            let token = &text[start..end];
            let word = token.to_ascii_uppercase();
            if !matches!(
                word.as_str(),
                "OR" | "AND"
                    | "NOT"
                    | "XOR"
                    | "XNOR"
                    | "NAND"
                    | "NOR"
                    | "与"
                    | "或"
                    | "非"
                    | "异或"
                    | "同或"
                    | "与非"
                    | "或非"
            ) {
                continue;
            }
            let left = text[..start].trim_end().chars().next_back();
            let right = text[end..].trim_start().chars().next();
            if left.is_some_and(|c| c.is_alphanumeric() || matches!(c, '_' | ')' | '\''))
                || right.is_some_and(|c| c.is_alphanumeric() || matches!(c, '(' | '~' | '!'))
            {
                return Err(invalid(format!(
                    "输出「{output}」中「{token}」会被当作信号名。请用 &、|、^、! 表示与、或、异或、非。若它是信号名，请写出相邻的运算符。"
                )).with_context(expression_at(output,text,start,token.chars().count())));
            }
        } else if c.is_ascii_digit() {
            let rest = &text[start + 1..];
            let attached = |s: &str| s.starts_with(|c: char| c.is_alphanumeric() || c == '_');
            if !matches!(c, '0' | '1')
                || attached(rest)
                || rest.strip_prefix('\'').is_some_and(attached)
            {
                return Err(invalid(format!(
                    "输出「{output}」只接受单比特常量 0 或 1。常量与信号之间请写出运算符。"
                ))
                .with_context(expression_at(output, text, start, 1)));
            }
        }
    }
    Ok(())
}

pub(super) fn check_text(name: &str, text: &str) -> Result<()> {
    if text.trim().is_empty() {
        return Err(invalid(format!("输出「{name}」缺少表达式。"))
            .with_context(expression_at(name, text, 0, 0)));
    }
    if text.len() > 1024 {
        return Err(
            invalid(format!("输出「{name}」的表达式太长，请拆成几部分。"))
                .with_context(json!({"logic":{"output":name, "expression":true}})),
        );
    }
    check_operands(name, text)
}

pub(super) fn expression_error(name: &str, e: logisim_core::generation::Error) -> crate::HostError {
    let error = |why: &str| invalid(format!("输出「{name}」{why}"));
    let at = |why: &str, length: usize| {
        error(why).with_context(json!({"logic":{
            "output":name, "character":e.detail.parse::<usize>().ok(), "length":length
        }}))
    };
    match e.message {
        "Unknown input variable:" => error(&format!(
            "引用了未选择的输入「{}」。请检查名称或选中该输入。",
            e.detail
        ))
        .with_context(json!({"logic":{"output":name,"operand":e.detail}})),
        "Expected closing parenthesis at character:" => {
            at(&format!("第 {} 个字符前缺少右括号。", e.detail), 0)
        }
        "Expected an operand at character:" => at(
            &format!("第 {} 个字符处需要输入名、0、1 或括号。", e.detail),
            1,
        ),
        "Unexpected expression token at character:" => {
            at(&format!("第 {} 个字符无法识别。", e.detail), 1)
        }
        _ => error("的表达式过于复杂，请简化后重试。")
            .with_context(json!({"logic":{"output":name, "expression":true}})),
    }
}

pub(super) fn parse(draft: &LogicDraft) -> Result<Parsed> {
    // The native independent check can drive at most 1024 combinations.
    if draft.inputs.len() > 10 || !(1..=8).contains(&draft.outputs.len()) {
        return Err(invalid("请选择至多 10 个输入，填写 1 到 8 个输出。"));
    }
    let mut analysis = Analysis::default();
    let mut names = BTreeSet::new();
    for (field, name) in draft
        .inputs
        .iter()
        .map(|n| ("input", n))
        .chain(draft.outputs.iter().map(|o| ("output", &o.name)))
    {
        let context = || json!({"logic":{(field):name}});
        check_name(name).map_err(|e| e.with_context(context()))?;
        if !names.insert(name) {
            return Err(invalid(format!(
                "名称「{name}」重复了。请为每个输入和输出使用不同名称。"
            ))
            .with_context(context()));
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
