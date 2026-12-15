//! A scheduling hint when opening the menu or waiting to refresh. Never
//! use these file coordinates for simulation or for choosing an engine.
//! The engine that starts the run still has to resolve repaired wires.
use super::{InputCircuit, Inputs, MAX_BYTES, eligibility::candidate};
use std::collections::{HashMap, HashSet};
use vibe_circuit_document::{Circuit, Document};

impl Inputs {
    pub(in crate::simulation) fn anticipate_fallback(
        doc: &Document,
        root: &str,
        builtin: bool,
    ) -> bool {
        if doc.bytes().len() > MAX_BYTES {
            return true;
        }
        let Ok(Some(sheet)) = doc.circuit_view(root) else {
            return false;
        };
        if builtin && crate::builtin::Library::covers(&doc.snapshot(), &sheet) {
            return false;
        }
        !candidate(&sheet) || too_many_joined_inputs(&sheet)
    }
}

// A shared wire can be checked like any other region. Only reserve a
// process when explicit wire ends join more pins than can be sampled.
// Missing an indirect connection just means an ordinary cold fallback.
fn too_many_joined_inputs(sheet: &Circuit) -> bool {
    let pins: HashSet<_> = sheet
        .components
        .iter()
        .filter(|c| c.name == "Pin" && !c.attributes.get("output").is_some_and(|o| o == "true"))
        .map(|c| c.location)
        .collect();
    if pins.len() <= InputCircuit::MAX_PINS {
        return false;
    }
    let mut neighbors = HashMap::<_, Vec<_>>::new();
    for w in &sheet.wires {
        neighbors.entry(w.from).or_default().push(w.to);
        neighbors.entry(w.to).or_default().push(w.from);
    }
    let mut seen = HashSet::new();
    let mut pending = Vec::new();
    for &pin in &pins {
        if !seen.insert(pin) {
            continue;
        }
        pending.push(pin);
        let mut count = 0;
        while let Some(p) = pending.pop() {
            if pins.contains(&p) {
                count += 1;
                if count > InputCircuit::MAX_PINS {
                    return true;
                }
            }
            if let Some(ends) = neighbors.get(&p) {
                pending.extend(ends.iter().copied().filter(|q| seen.insert(*q)));
            }
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_join_only_needs_preparation_when_the_group_exceeds_the_input_limit() {
        let hint = |builtin: bool, addition: &str| {
            let xml = format!(
                r##"<project source="2.16.2.2" version="1.0"><lib desc="#Wiring" name="0"/>
                <main name="main"/><circuit name="main">
                <comp lib="0" name="Clock" loc="(100,100)"/>
                <comp lib="0" name="Pin" loc="(200,200)"/>
                <comp lib="0" name="Pin" loc="(300,100)"/>
                <comp lib="0" name="Pin" loc="(400,100)"/>
                <comp lib="0" name="Pin" loc="(500,100)"/>
                <comp lib="0" name="Pin" loc="(600,100)"/>
                <wire from="(100,100)" to="(200,100)"/>
                <wire from="(200,100)" to="(300,100)"/>
                <wire from="(300,100)" to="(400,100)"/>
                <wire from="(400,100)" to="(500,100)"/>
                <wire from="(500,100)" to="(600,100)"/>
                {addition}</circuit></project>"##
            );
            let doc =
                Document::from_bytes("test.circ".into(), None, xml.into_bytes(), true).unwrap();
            Inputs::anticipate_fallback(&doc, "main", builtin)
        };
        assert!(!hint(false, r#"<wire from="(200,200)" to="(200,0)"/>"#));
        assert!(!hint(false, r#"<wire from="(200,200)" to="(200,120)"/>"#));
        assert!(hint(false, r#"<wire from="(200,200)" to="(200,100)"/>"#));
        assert!(!hint(true, r#"<wire from="(200,200)" to="(200,100)"/>"#));
        assert!(hint(
            true,
            r#"<comp lib="0" name="Button" loc="(200,150)"/>"#
        ));
    }
}
