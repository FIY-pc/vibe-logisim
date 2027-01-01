//! A read-only view for checking terminal positions. Neither the bodies
//! of unrelated components nor any project-supplied library is needed.
use super::Revision;
use crate::{Document, Result, mouse, splice::Splices};
use std::collections::HashSet;

impl Revision {
    /// Cheap prefilter for drag and delete. Actual roles are checked on
    /// the projected native pins before consulting the runtime.
    pub fn has_mouse_pins(&self, circuit: &str) -> bool {
        let tree = &self.source.tree;
        tree.named(tree.root(), "circuit")
            .filter(|&sheet| tree.get(sheet, "name") == circuit)
            .flat_map(|sheet| tree.named(sheet, "comp"))
            .any(|p| {
                tree.get(p, "name") == "Pin"
                    && tree
                        .named(p, "a")
                        .any(|a| tree.get(a, "name") == mouse::KEY)
            })
    }

    /// Keep only the requested definition's Wiring pins, its appearance,
    /// and every local instance (including its rotation). This temporary
    /// document has no file location or external library dependencies.
    pub fn pin_interface(&self, circuit: &str) -> Result<Document> {
        let tree = &self.source.tree;
        let mut out = Splices::new(tree);
        let wiring: HashSet<_> = tree
            .named(tree.root(), "lib")
            .filter(|&lib| tree.get(lib, "desc") == "#Wiring")
            .map(|lib| tree.get(lib, "name"))
            .collect();
        for &n in tree.children(tree.root()) {
            match tree.tag(n) {
                "main" => (),
                "lib" if tree.get(n, "desc") == "#Wiring" => (),
                "circuit" => {
                    let definition = tree.get(n, "name") == circuit;
                    for &child in tree.children(n) {
                        let keep = match tree.tag(child) {
                            "a" | "appear" => definition,
                            "comp" if definition => {
                                tree.get(child, "name") == "Pin"
                                    && tree
                                        .attr(child, "lib")
                                        .is_some_and(|id| wiring.contains(&id))
                            }
                            "comp" => {
                                tree.attr(child, "lib").is_none()
                                    && tree.get(child, "name") == circuit
                            }
                            _ => false,
                        };
                        if !keep {
                            out.remove(child);
                        }
                    }
                }
                _ => out.remove(n),
            }
        }
        Document::from_bytes("pins.circ".into(), None, out.finish()?.into_bytes(), false)
    }
}
