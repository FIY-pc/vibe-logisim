//! Identify launch roots that must not use the previously loaded machine.
//! No attempts to transfer state by matching anchors or names.
use super::{Revision, Sheet, Tree};
use crate::document::EditScope;
use std::collections::{BTreeMap, BTreeSet};

impl Revision {
    /// The one sheet whose wires alone were edited, without recreating a
    /// component. This proves provenance, *not* electrical equivalence.
    pub fn rewired_sheet(&self, next: &Revision) -> Option<String> {
        let sheet = self.edited_sheet(next, EditScope::Wires)?;
        (sheet.added.is_empty() && sheet.removed.is_empty()).then_some(sheet.name)
    }

    /// A direct edit confined to attributes on existing parts of one sheet.
    /// Its meaning depends on the factory and the entire connected machine.
    pub fn attribute_sheet(&self, next: &Revision) -> Option<String> {
        self.edited_sheet(next, EditScope::Attributes)
            .map(|s| s.name)
    }

    fn edited_sheet(&self, next: &Revision, scope: EditScope) -> Option<super::CircuitChange> {
        self.edit_trees(next)?;
        let (kind, origin) = next.source.edited_from.as_ref()?;
        if *kind != scope || !self.has_identity(origin) {
            return None;
        }
        let mut changes = self.changes(next)?.into_iter();
        let sheet = changes.next()?;
        changes.next().is_none().then_some(sheet)
    }

    /// Only this library's Text is an editor annotation. A project can
    /// also have a local subcircuit or a third-party factory named Text.
    pub fn annotation_library(&self) -> Option<String> {
        crate::editing::builtin_id(&self.source.tree, "#Base")
            .ok()
            .flatten()
    }

    /// Superset of circuit roots whose live state this edit can affect.
    /// None means the change cannot be isolated to individual definitions.
    /// The caller must also check actual dependencies and track every root
    /// admitted to the session, including disconnected secondary views.
    pub fn affected_roots(&self, next: &Revision) -> Option<BTreeSet<String>> {
        let (old, new) = self.edit_trees(next)?;
        if crate::display::only_drawings(old, new) {
            return Some(BTreeSet::new());
        }
        if old.prolog()? != new.prolog()? || !settings(old).eq(settings(new)) {
            return None;
        }

        let base = self.annotation_library();
        let a = definitions(old)?;
        let b = definitions(new)?;
        let mut changed = BTreeSet::new();
        for (name, &node) in &a {
            if let Some(&other) = b.get(name)
                && (old.source(node) == new.source(other)
                    || annotations_only(old, node, new, other, base.as_deref()))
            {
                continue;
            }
            changed.insert(name.clone());
        }
        changed.extend(b.keys().filter(|n| !a.contains_key(*n)).cloned());
        if changed.is_empty() {
            return Some(changed);
        }

        // Include both directions of time: removing the last occurrence
        // also invalidates its former parent. Library parts cannot point
        // at a local definition, even when their names match.
        let mut parents = BTreeMap::<String, Vec<&String>>::new();
        for (tree, sheets) in [(old, &a), (new, &b)] {
            for (name, &node) in sheets {
                for part in tree
                    .named(node, "comp")
                    .filter(|&i| tree.get(i, "lib").is_empty())
                {
                    parents
                        .entry(tree.get(part, "name").into_owned())
                        .or_default()
                        .push(name);
                }
            }
        }
        let mut pending: Vec<_> = changed.iter().cloned().collect();
        while let Some(name) = pending.pop() {
            if let Some(users) = parents.get(&name) {
                for &user in users {
                    if changed.insert(user.clone()) {
                        pending.push(user.clone());
                    }
                }
            }
        }
        Some(changed)
    }
}

fn settings(tree: &Tree) -> impl Iterator<Item = &str> {
    tree.children(tree.root())
        .iter()
        .filter(|&&n| tree.tag(n) != "circuit")
        .map(|&n| tree.source(n))
}

fn definitions(tree: &Tree) -> Option<BTreeMap<String, usize>> {
    let mut sheets = BTreeMap::new();
    for n in tree.named(tree.root(), "circuit") {
        let name = tree.get(n, "name");
        if name.is_empty() || sheets.insert(name.into_owned(), n).is_some() {
            return None;
        }
    }
    Some(sheets)
}

fn annotations_only(a: &Tree, x: usize, b: &Tree, y: usize, base: Option<&str>) -> bool {
    let Some(base) = base else { return false };
    if a.open_tag(x) != b.open_tag(y) {
        return false;
    }
    let keep = |tree: &Tree, n| {
        tree.tag(n) != "comp" || tree.get(n, "name") != "Text" || tree.get(n, "lib") != base
    };
    let left = a
        .children(x)
        .iter()
        .filter(|&&n| keep(a, n))
        .map(|&n| a.source(n));
    let right = b
        .children(y)
        .iter()
        .filter(|&&n| keep(b, n))
        .map(|&n| b.source(n));
    if !left.eq(right) {
        return false;
    }
    // A new annotation at an occupied anchor can renumber an unrelated
    // electrical component. The native runtime is still using its old id.
    let (Ok(left), Ok(right)) = (Sheet::new(a, x), Sheet::new(b, y)) else {
        return false;
    };
    left.components()
        .filter(|&(n, _)| keep(a, n))
        .map(|(_, id)| id)
        .eq(right
            .components()
            .filter(|&(n, _)| keep(b, n))
            .map(|(_, id)| id))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Document;

    const BASE: &str = r##"<project source="2.15.0.2" version="1.0">
        <lib desc="#Base" name="6"/><lib desc="#Wiring" name="0"/>
        <main name="main"/>
        <circuit name="main"><comp name="cell" loc="(100,90)"/></circuit>
        <circuit name="cell"><comp name="state" loc="(100,90)"/></circuit>
        <circuit name="peer"><comp name="state" loc="(300,90)"/></circuit>
        <circuit name="state">
            <comp name="Tunnel" lib="0" loc="(100,90)"><a name="label" val="data"/></comp>
            <comp name="Text" lib="6" loc="(100,30)"><a name="text" val="note"/></comp>
        </circuit>
        <circuit name="other"><comp name="Text" loc="(150,90)"/></circuit>
        <circuit name="Text"/>
    </project>"##;

    fn original() -> Revision {
        Document::from_bytes("unit.circ".into(), None, BASE.into(), true)
            .unwrap()
            .snapshot()
    }

    fn after(before: &Revision, text: String) -> Revision {
        Revision {
            source: before.source.derive(text.into_bytes()).unwrap().into(),
            ..before.clone()
        }
    }

    #[test]
    fn only_annotations_of_the_base_library_are_passive() {
        let p = original();
        let note = after(
            &p,
            BASE.replace("note", "heading")
                .replace("(100,30)", "(350,30)"),
        );
        assert_eq!(p.affected_roots(&note), Some(BTreeSet::new()));
        assert!(!p.display_only_change(&note));
        let local = after(&p, BASE.replace("(150,90)", "(160,90)"));
        assert_eq!(
            p.affected_roots(&local).unwrap(),
            BTreeSet::from(["other".into()])
        );
        let custom = BASE.replace("#Base", "jar#tools.jar#example.Tools");
        let foreign = after(&p, custom.clone());
        let edit = after(&foreign, custom.replace("note", "other"));
        assert!(foreign.affected_roots(&edit).unwrap().contains("main"));
        assert!(p.affected_roots(&foreign).is_none());
        assert!(p.affected_roots(&original()).is_none());
        assert!(p.affected_roots(&p).is_none());
    }

    #[test]
    fn all_ancestors_are_affected_if_ids_or_electrical_fields_change() {
        let p = original();
        let expected = ["main", "cell", "peer", "state"].map(String::from);
        for text in [
            // Text sorts before Tunnel, changing the address of the live wire endpoint.
            BASE.replace("(100,30)", "(100,90)"),
            BASE.replace("data", "data2"),
            BASE.replace("note", "more").replace("Tunnel", "Probe"),
            BASE.replace(
                "<circuit name=\"state\">",
                "<circuit name=\"state\"><wire from=\"(10,10)\" to=\"(40,10)\"/>",
            ),
        ] {
            let next = after(&p, text);
            assert_eq!(
                p.affected_roots(&next).unwrap(),
                BTreeSet::from(expected.clone())
            );
            assert_eq!(
                next.affected_roots(&p).unwrap(),
                BTreeSet::from(expected.clone())
            );
        }
    }

    #[test]
    fn attribute_provenance_is_direct_and_does_not_admit_mixed_patches() {
        use crate::{Edit, Point};
        let change = |label: &str| Edit::Attributes {
            id: "c100_90".into(),
            values: BTreeMap::from([("label".into(), label.into())]),
        };
        let mut doc = Document::from_bytes("unit.circ".into(), None, BASE.into(), true).unwrap();
        let first = doc.snapshot();
        let (_, edit) = doc
            .prepare_edit(&doc.revision(), "state", change("q"), "rename")
            .unwrap();
        doc.apply_prepared(&edit).unwrap();
        let second = doc.snapshot();
        assert_eq!(first.attribute_sheet(&second).as_deref(), Some("state"));
        assert!(first.rewired_sheet(&second).is_none());
        doc.undo(&doc.revision()).unwrap();
        let third = doc.snapshot();
        assert_eq!(second.attribute_sheet(&third).as_deref(), Some("state"));
        doc.redo(&doc.revision()).unwrap();
        assert_eq!(
            third.attribute_sheet(&doc.snapshot()).as_deref(),
            Some("state")
        );
        assert!(first.attribute_sheet(&doc.snapshot()).is_none());
        let previous = doc.snapshot();
        let fork = doc
            .preview(&doc.revision(), "state", change("next"))
            .unwrap();
        doc.apply_fork(&previous.identity(), &fork, "name").unwrap();
        assert_eq!(
            previous.attribute_sheet(&doc.snapshot()).as_deref(),
            Some("state")
        );
        let previous = doc.snapshot();
        doc.edit(
            &doc.revision(),
            "state",
            Edit::Batch {
                edits: vec![
                    change("other"),
                    Edit::Wire {
                        points: vec![Point { x: 100, y: 90 }, Point { x: 150, y: 90 }],
                    },
                ],
            },
        )
        .unwrap();
        assert!(previous.attribute_sheet(&doc.snapshot()).is_none());
        assert!(previous.rewired_sheet(&doc.snapshot()).is_none());
    }

    #[test]
    fn rerouting_requires_a_direct_wire_edit_not_just_equal_components() {
        use crate::{Edit, Point};
        let wire = || Edit::Wire {
            points: vec![Point { x: 100, y: 90 }, Point { x: 140, y: 90 }],
        };
        let mut doc = Document::from_bytes("unit.circ".into(), None, BASE.into(), true).unwrap();
        let first = doc.snapshot();
        let (preview, edit) = doc
            .prepare_edit(&doc.revision(), "state", wire(), "route")
            .unwrap();
        assert_eq!(
            first.rewired_sheet(&preview.snapshot()).as_deref(),
            Some("state")
        );
        doc.apply_prepared(&edit).unwrap();
        let second = doc.snapshot();
        assert_eq!(first.rewired_sheet(&second).as_deref(), Some("state"));
        doc.undo(&doc.revision()).unwrap();
        let third = doc.snapshot();
        assert_eq!(second.rewired_sheet(&third).as_deref(), Some("state"));
        doc.redo(&doc.revision()).unwrap();
        assert_eq!(
            third.rewired_sheet(&doc.snapshot()).as_deref(),
            Some("state")
        );
        assert!(first.rewired_sheet(&doc.snapshot()).is_none());
        assert!(
            first
                .rewired_sheet(&after(
                    &first,
                    String::from_utf8(second.bytes().to_vec()).unwrap()
                ))
                .is_none()
        );
        let previous = doc.snapshot();
        doc.edit(
            &doc.revision(),
            "state",
            Edit::Delete {
                ids: vec!["w0".into()],
            },
        )
        .unwrap();
        assert_eq!(
            previous.rewired_sheet(&doc.snapshot()).as_deref(),
            Some("state")
        );
        let before = doc.snapshot();
        let fork = doc.preview(&doc.revision(), "state", wire()).unwrap();
        doc.apply_fork(&before.identity(), &fork, "route").unwrap();
        assert_eq!(
            before.rewired_sheet(&doc.snapshot()).as_deref(),
            Some("state")
        );
    }
}
