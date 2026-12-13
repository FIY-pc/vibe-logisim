//! An equation can refer to an earlier output in the same request.
//! The generator gives every name exactly one role. Feed earlier names in
//! as operands, assign private names to the sinks, then join their actual
//! terminals in the native plan. Never substitute the defining expression:
//! editing the source gate later must affect every consumer.
use super::{LogicDraft, invalid, spec::Parsed};
use crate::Result;
use logisim_core::{
    Circuit, Kind,
    generation::{Analysis, Cell},
};
use std::collections::BTreeSet;

pub(super) struct Linked {
    pub generator: Analysis,
    /// For each external row, append the independently computed values of
    /// earlier outputs in declaration order. This never expands the table
    /// by 2^number_of_outputs and never consults the simulated candidate.
    pub assignments: Vec<usize>,
}

pub(super) fn parse(draft: &LogicDraft) -> Result<Parsed> {
    let mut truth = Analysis::default();
    let mut generator = Analysis::expressions();
    for name in &draft.inputs {
        for target in [&mut truth, &mut generator] {
            target
                .add_input(name.clone())
                .map_err(|e| invalid(e.to_string()))?;
        }
    }
    let mut assignments: Vec<_> = (0..truth.rows()).collect();
    let mut used: BTreeSet<_> = draft
        .inputs
        .iter()
        .cloned()
        .chain(draft.outputs.iter().map(|o| o.name.clone()))
        .collect();
    let mut serial = 0;
    for (i, out) in draft.outputs.iter().enumerate() {
        let Some(text) = out.expression.as_deref().filter(|_| out.column.is_none()) else {
            return Err(invalid(
                "共用本次输出时，请用表达式定义每一行。真值表可以分两次生成。",
            ));
        };
        super::spec::check_text(&out.name, text)?;
        let alias = loop {
            serial += 1;
            let name = format!("Output{serial}");
            if used.insert(name.clone()) {
                break name;
            }
        };
        truth
            .add_output(out.name.clone())
            .map_err(|e| invalid(e.to_string()))?;
        generator
            .add_output(alias)
            .map_err(|e| invalid(e.to_string()))?;
        if let Err(e) = generator.apply_expression(i, text) {
            if e.message == "Unknown input variable:"
                && draft.outputs[i..].iter().any(|o| o.name == e.detail)
            {
                return Err(invalid(format!(
                    "第 {} 个输出「{}」引用了「{}」。只能引用前面已定义的输出，请调整顺序并避免循环。",
                    i + 1,
                    out.name,
                    e.detail
                )).with_context(serde_json::json!({"logic":{"output":out.name,"operand":e.detail}})));
            }
            return Err(super::spec::expression_error(&out.name, e));
        }
        let expression = generator
            .supplied_expression(i)
            .ok_or_else(|| invalid("缺少共用输出的表达式。"))?;
        let another = i + 1 < draft.outputs.len();
        for (row, bits) in assignments.iter_mut().enumerate() {
            let value = expression.evaluate(*bits, generator.inputs().len());
            truth
                .set_cell(i, row, Cell::from(value))
                .map_err(|e| invalid(e.to_string()))?;
            if another {
                *bits = (*bits << 1) | usize::from(value);
            }
        }
        if another {
            generator
                .add_input(out.name.clone())
                .map_err(|e| invalid(e.to_string()))?;
        }
    }
    Ok(Parsed {
        truth,
        linked: Some(Linked {
            generator,
            assignments,
        }),
    })
}

impl Linked {
    /// Restore user-facing sink labels. Unused internal operands have no
    /// wires and must not appear on the resulting sheet as input pins.
    pub fn restore(&self, circuit: &mut Circuit, draft: &LogicDraft) -> Result<BTreeSet<String>> {
        let mut shared = BTreeSet::new();
        for part in &mut circuit.components {
            if part.kind != Kind::Pin {
                continue;
            }
            if part.output {
                let index = self
                    .generator
                    .outputs()
                    .iter()
                    .position(|out| out.name() == part.label)
                    .ok_or_else(|| invalid("找不到共用输出的目标引脚。"))?;
                part.label.clone_from(&draft.outputs[index].name);
            } else if !draft.inputs.contains(&part.label)
                && circuit
                    .wires
                    .iter()
                    .any(|w| w.a == part.position || w.b == part.position)
            {
                shared.insert(part.label.clone());
            }
        }
        circuit.components.retain(|part| {
            part.kind != Kind::Pin
                || part.output
                || draft.inputs.contains(&part.label)
                || shared.contains(&part.label)
        });
        Ok(shared)
    }
}

#[cfg(test)]
mod tests {
    use super::super::spec::{self, LogicDraft, LogicOutput};

    fn equations(inputs: &[&str], equations: &[(&str, &str)]) -> LogicDraft {
        LogicDraft {
            inputs: inputs.iter().map(|s| s.to_string()).collect(),
            outputs: equations
                .iter()
                .map(|(name, expr)| LogicOutput {
                    name: name.to_string(),
                    expression: Some(expr.to_string()),
                    column: None,
                })
                .collect(),
            two_input_only: true,
            nand_only: false,
        }
    }

    #[test]
    fn parse_errors_locate_the_submitted_output_and_scalar() {
        use serde_json::json;
        let failure = |input: &[&str], rows: &[(&str, &str)]| {
            let draft = equations(input, rows);
            spec::parse(&draft)
                .err()
                .expect("invalid input")
                .context
                .unwrap()["logic"]
                .clone()
        };
        assert_eq!(
            failure(&["A", "B"], &[("和", "A ? B")]),
            json!({"output":"和","character":3,"length":1})
        );
        assert_eq!(
            failure(&["𠀀"], &[("Y", "𠀀 & )")]),
            json!({"output":"Y","character":5,"length":1})
        );
        assert_eq!(
            failure(&["A"], &[("Y", "(A")]),
            json!({"output":"Y","character":3,"length":0})
        );
        assert_eq!(
            failure(&["A", "OR", "B"], &[("Y", "A OR B")]),
            json!({"output":"Y","character":3,"length":2})
        );
        assert_eq!(
            failure(&["A"], &[("Y", "A & 10")]),
            json!({"output":"Y","character":5,"length":1})
        );
        assert_eq!(
            failure(&["A", "B"], &[("X", "A"), ("Y", "Z"), ("Z", "B")]),
            json!({"output":"Y","operand":"Z"})
        );
        assert_eq!(
            failure(&["A"], &[("合", "A"), ("合", "0")]),
            json!({"output":"合"})
        );
        assert_eq!(failure(&["?A"], &[("Y", "?A")]), json!({"input":"?A"}));
    }

    #[test]
    fn inferred_names_cannot_hide_operators_or_multibit_literals() {
        for word in ["OR", "xor", "Xnor", "或", "与非"] {
            let expr = format!("A {word} B");
            let draft = equations(&["A", word, "B"], &[("Y", &expr)]);
            assert!(spec::build(&draft).is_err());
        }
        for expr in ["NOT A", "非(A)", "10", "01", "1'b1", "A & 1'B0", "0x1"] {
            let draft = equations(&["NOT", "A", "非", "B0", "b1", "x1"], &[("Y", expr)]);
            assert!(spec::parse(&draft).is_err(), "{expr}");
        }
        for expr in [
            "OR",
            "A & OR & B",
            "A'B",
            "A(B+OR)",
            "NOTIFY | OR1",
            "非 & A",
        ] {
            let draft = equations(&["A", "B", "OR", "OR1", "NOTIFY", "非"], &[("Y", expr)]);
            assert!(spec::build(&draft).is_ok(), "{expr}");
        }
        let linked = equations(&["A", "OR", "B"], &[("Y", "A"), ("Z", "Y OR B")]);
        assert!(spec::build(&linked).is_err());
    }

    #[test]
    fn chain_uses_expected_values_and_preserves_named_fanout() {
        let mut draft = equations(
            &["A", "B"],
            &[
                ("Output1", "A ^ B"),
                ("Y", "Output1 & A"),
                ("Z", "!Output1 | Y"),
                ("末位", "!Z"),
            ],
        );
        for nand in [false, true] {
            draft.nand_only = nand;
            let result = spec::build(&draft).unwrap();
            assert_eq!(
                result
                    .functions
                    .iter()
                    .map(|f| f.column.as_str())
                    .collect::<Vec<_>>(),
                ["0110", "0010", "1011", "0100"]
            );
            assert_eq!(
                result.shared.iter().map(String::as_str).collect::<Vec<_>>(),
                ["Output1", "Y", "Z"]
            );
            assert_eq!(result.functions[1].name, "Y");
            assert!(result.functions[1].expression.contains("Output1"));
        }
    }

    #[test]
    fn external_rows_do_not_grow_with_each_link() {
        let draft = equations(
            &["A", "B", "C", "D", "E", "F", "G", "H", "I", "J"],
            &[
                ("P", "A ^ J"),
                ("Q", "!P"),
                ("R", "!Q"),
                ("S", "!R"),
                ("T", "!S"),
                ("U", "!T"),
                ("V", "!U"),
                ("W", "!V"),
            ],
        );
        let parsed = spec::parse(&draft).unwrap();
        assert_eq!(parsed.truth.rows(), 1024);
        let linked = parsed.linked.unwrap();
        assert_eq!(linked.assignments.len(), 1024);
        assert_eq!(linked.generator.inputs().len(), 17);
        for (row, bits) in linked.assignments.into_iter().enumerate() {
            let last = (row & 1) ^ (row >> 9) == 0;
            assert_eq!(
                parsed.truth.outputs()[7].values()[row],
                super::Cell::from(last)
            );
            assert_eq!(bits >> 7, row);
        }
    }

    #[test]
    fn only_prior_equations_can_define_operands() {
        for draft in [
            equations(&["A"], &[("X", "A"), ("Y", "Y & A")]),
            equations(&["A"], &[("X", "A"), ("Y", "Z"), ("Z", "A | Y")]),
        ] {
            let error = spec::parse(&draft).err().unwrap();
            assert!(error.message.contains("第 2 个输出「Y」"));
        }
        let mut mixed = equations(&["A"], &[("X", "A"), ("Y", "X")]);
        mixed.outputs[0].expression = None;
        mixed.outputs[0].column = Some("x1".to_owned());
        assert!(
            spec::parse(&mixed)
                .err()
                .unwrap()
                .message
                .contains("真值表")
        );
    }
}
