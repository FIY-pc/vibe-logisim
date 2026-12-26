//! Freeze one editable file without serializing its circuits through a second XML model.
use super::Document;
use crate::{Error, Result, splice::Splices};
use std::collections::BTreeSet;

impl Document {
    /// Resolve library references used anywhere in the document, including
    /// configured tools. An unused bare file declaration grants no access.
    pub fn portable_bytes(
        &self,
        mut relocate: impl FnMut(&str) -> Option<String>,
    ) -> Result<Vec<u8>> {
        let tree = &self.source.tree;
        let root = tree.root();
        let mut used = BTreeSet::new();
        for &section in tree.children(root) {
            let field = match tree.tag(section) {
                "mappings" | "toolbar" => "tool",
                "circuit" => "comp",
                _ => continue,
            };
            for item in tree.named(section, field) {
                if let Some(id) = tree.attr(item, "lib").filter(|id| !id.is_empty()) {
                    used.insert(id);
                }
            }
        }
        let mut slots = BTreeSet::new();
        let mut out = Splices::new(tree);
        for lib in tree.named(root, "lib") {
            let id = tree.get(lib, "name");
            let desc = tree.get(lib, "desc");
            if id.is_empty() || desc.is_empty() || !slots.insert(id.clone()) {
                return Err(Error::InvalidDocument(
                    "组件库编号重复或缺少组件库声明".into(),
                ));
            }
            if desc.starts_with('#') {
                continue;
            }
            if !used.contains(&id) && tree.named(lib, "tool").next().is_none() {
                out.remove(lib);
            } else if let Some(next) = relocate(&desc)
                && next != desc
            {
                out.set(lib, "desc", &next);
            }
        }
        if !used.is_subset(&slots) {
            return Err(Error::InvalidDocument(
                "元件或工具引用了未声明的库编号".into(),
            ));
        }
        if out.is_empty() {
            Ok(self.bytes().to_vec())
        } else {
            Ok(out.finish()?.into_bytes())
        }
    }
}
