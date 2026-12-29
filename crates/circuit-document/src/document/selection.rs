//! Copy selected drawing objects, without flattening child definitions or
//! reconstructing components from the lossy public attribute map.
use super::{Document, Edit, EditOutcome, Error, Result, Splices, editing, reuse};
use std::collections::BTreeSet;

impl Document {
    /// Copy the exact component and wire elements to a fresh definition.
    /// The caller must verify the resulting electrical boundary separately.
    pub fn preview_selection(
        &self,
        expected: &str,
        circuit: &str,
        name: &str,
        keep: &BTreeSet<String>,
    ) -> Result<Document> {
        self.check(expected)?;
        let reject = |reason: &str| Error::InvalidCommand(reason.to_owned());
        let source = &self.source.tree;
        if name.trim() != name
            || name.chars().any(char::is_control)
            || reuse::reserve_names(source).contains(name)
        {
            return Err(reject("子电路名称无效、已存在或已被其他元件引用"));
        }
        let node = editing::find(source, circuit)?;
        let sheet = editing::Sheet::new(source, node)?;
        let mut elements = BTreeSet::new();
        for (part, _) in sheet.components().filter(|(_, id)| keep.contains(*id)) {
            if editing::specialize::peripheral(source, part) {
                return Err(reject("提取片段不复制外设绑定"));
            }
            if source.attr(part, "lib").is_some_and(|lib| lib.is_empty()) {
                return Err(reject("元件库标识为空，无法确认本地引用"));
            }
            elements.insert(part);
        }
        if elements.is_empty() || editing::display::is_carrier(source, node) {
            return Err(reject("请在普通电路里选择要复制的元件"));
        }
        for (index, wire) in source.named(node, "wire").enumerate() {
            if keep.contains(&format!("w{index}")) {
                elements.insert(wire);
            }
        }
        if elements.len() != keep.len() {
            return Err(reject("部分元件或导线不属于这张电路图"));
        }
        let blank = self.preview(expected, circuit, Edit::AddCircuit { name: name.into() })?;
        let tree = &blank.source.tree;
        let definition = editing::find(tree, name)?;
        let anchor = tree
            .named(definition, "a")
            .next()
            .ok_or_else(|| reject("缺少电路名称"))?;
        let mut out = Splices::new(tree);
        for &element in source.children(node) {
            if elements.contains(&element) {
                out.insert_copy_after(anchor, element, Splices::new(source))?;
            }
        }
        let mut result = self.fork();
        result.change(
            out.finish()?.into_bytes(),
            EditOutcome {
                title: format!("提取子电路 {name}"),
                circuit: name.to_owned(),
                ..Default::default()
            },
        )?;
        let tree = &result.source.tree;
        if editing::display::is_carrier(tree, editing::find(tree, name)?) {
            return Err(reject("新定义不能作为自定义面板接口"));
        }
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_selection_preserves_markup_and_cannot_bind_an_unrelated_object() {
        let marker = r#"<comp name="Text" loc="(-80,50)" lib="6"><!----><a name="text" val="A &amp; B"/></comp>"#;
        let wire = r#"<wire from="(-50,50)" to="(30,50)"/>"#;
        let source = format!(
            r##"<project source="2.7.1" version="1.0">
            <lib desc="#Base" name="6"/><main name="main"/>
            <toolbar><tool name="Reserved"/></toolbar>
            <circuit name="main">{wire}{marker}<comp name="Cell" loc="(50,60)"/></circuit>
            <circuit name="Cell"/></project>"##
        );
        let doc = Document::from_bytes("sheet.circ".into(), None, source.as_bytes().to_vec(), true)
            .unwrap();
        let rows = doc.circuit_view("main").unwrap().unwrap();
        let text = &rows.components[0].id;
        let wire_id = &rows.wires[0].id;
        let keep = BTreeSet::from([text.clone(), wire_id.clone()]);
        let copy = |name: &str, ids: &BTreeSet<String>| {
            doc.preview_selection(&doc.revision(), "main", name, ids)
        };
        for name in ["Cell", "Reserved", "main", " bad"] {
            assert!(copy(name, &keep).is_err());
        }
        assert!(copy("Added", &BTreeSet::from([wire_id.clone()])).is_err());
        assert!(copy("Added", &BTreeSet::from([text.clone(), "w7".into()])).is_err());
        let candidate = copy("Added", &keep).unwrap();
        let xml = std::str::from_utf8(candidate.bytes()).unwrap();
        for element in [marker, wire] {
            assert_eq!(xml.matches(element).count(), 2);
        }
        let new = candidate.circuit_view("Added").unwrap().unwrap();
        assert_eq!(new.components.len(), 1);
        assert_eq!(new.wires.len(), 1);
        assert_eq!(doc.bytes(), source.as_bytes());
    }
}
