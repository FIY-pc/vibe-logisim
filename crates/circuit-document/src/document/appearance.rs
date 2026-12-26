//! A change to the drawing of a symbol must leave every internal Pin intact.
//! Share the desktop shape validator and preserve all unrelated source bytes.
use super::EditOutcome;
use crate::{
    Document, Error, Point, Result, editing,
    splice::{Element, Splices},
    symbol::{self, Symbol, SymbolDraft},
};

impl Document {
    /// Caller supplies this revision's native model, then checks the accepted
    /// symbol and all existing instance bindings before applying the fork.
    pub fn preview_symbol(
        &self,
        expected: &str,
        circuit: &str,
        baseline: &Symbol,
        draft: &SymbolDraft,
    ) -> Result<Document> {
        self.check(expected)?;
        let tree = &self.source.tree;
        let node = editing::find(tree, circuit)?;
        let invalid = || Error::InvalidCommand("封装只可调整现有引脚的位置与图形".into());
        if baseline.draft.ports.len() != draft.ports.len()
            || baseline
                .draft
                .ports
                .iter()
                .zip(&draft.ports)
                .any(|(old, new)| {
                    let mut comparable = new.clone();
                    comparable.x = old.x;
                    comparable.y = old.y;
                    comparable != *old
                })
            || editing::display::is_carrier(tree, node)
        {
            return Err(invalid());
        }
        let appearance = symbol::drawing(baseline, draft)?;
        let mut out = Splices::new(tree);
        let mut elements = vec![];
        let mut existing = tree.named(node, "appear");
        if let Some(old) = existing.next() {
            if existing.next().is_some() {
                return Err(invalid());
            }
            if !appearance.matches(tree, old) {
                out.replace(old, &appearance);
            }
        } else {
            elements.push(appearance);
        }
        let mut settings = tree
            .named(node, "a")
            .filter(|&a| tree.get(a, "name") == "appearance");
        if let Some(a) = settings.next() {
            if settings.next().is_some() {
                return Err(invalid());
            }
            if tree.property(a) != "custom" {
                out.set_property(a, "custom")?;
            }
        } else {
            elements.push(
                Element::new("a")
                    .attr("name", "appearance")
                    .attr("val", "custom"),
            );
        }
        if !elements.is_empty() {
            match tree.children(node).first() {
                Some(&first) => out.insert_before(first, &elements),
                None => out.append(node, &elements),
            }
        }
        let mut preview = self.fork();
        if !out.is_empty() {
            preview.change(
                out.finish()?.into_bytes(),
                EditOutcome {
                    title: format!("编辑封装 {circuit}"),
                    circuit: circuit.into(),
                    ..Default::default()
                },
            )?;
        }
        Ok(preview)
    }

    /// Apply the native reconnection plan to this draft, retaining the source
    /// bytes of every surviving segment (including custom metadata).
    pub fn preview_symbol_wires(
        &self,
        circuit: &str,
        sheets: &std::collections::BTreeMap<String, Vec<(Point, Point)>>,
    ) -> Result<Document> {
        let tree = &self.source.tree;
        let mut out = Splices::new(tree);
        let location = |p: Point| format!("({},{})", p.x, p.y);
        for (name, segments) in sheets {
            let node = editing::find(tree, name)?;
            let mut pending = std::collections::BTreeMap::new();
            for &(a, b) in segments {
                let (a, b) = if (a.x, a.y) <= (b.x, b.y) {
                    (a, b)
                } else {
                    (b, a)
                };
                *pending.entry((a.x, a.y, b.x, b.y)).or_insert(0usize) += 1;
            }
            for (id, (a, b)) in tree.named(node, "wire").zip(super::wire_ends(tree, name)?) {
                match pending.get_mut(&(a.x, a.y, b.x, b.y)) {
                    Some(n) if *n > 0 => *n -= 1,
                    _ => out.remove(id),
                }
            }
            let mut added = Vec::new();
            for ((x, y, u, v), count) in pending {
                for _ in 0..count {
                    added.push(
                        Element::new("wire")
                            .attr("from", location(Point { x, y }))
                            .attr("to", location(Point { x: u, y: v })),
                    );
                }
            }
            if !added.is_empty() {
                out.append(node, &added)
            }
        }
        let mut preview = self.fork();
        if !out.is_empty() {
            preview.change(
                out.finish()?.into_bytes(),
                EditOutcome {
                    title: format!("编辑封装 {circuit}"),
                    circuit: circuit.into(),
                    ..Default::default()
                },
            )?;
        }
        Ok(preview)
    }
}
