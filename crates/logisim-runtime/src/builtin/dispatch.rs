//! A failed built-in attempt on a full installation must leave the
//! compatibility request untouched, including the original revision.
use super::Library;
use crate::{Native, Result, Revision, xml_json};
use serde_json::Value;
use xmltree::{Element, XMLNode};

impl Native {
    pub(crate) fn prefers_document(&self, revision: &Revision) -> bool {
        self.facts().prefer_builtin()
            && !revision.custom_component_tools()
            && Library::known_reader(revision)
    }

    /// A custom JAR may have different ports, tools or project defaults.
    pub(crate) fn builtin_digest(&mut self, revision: &Revision) -> Option<String> {
        if !self.prefers_document(revision) {
            return None;
        }
        self.evaluation_runtime(revision).ok()
    }

    /// A standalone SDK has no desktop palette or original reader. Moves on
    /// both sides of a change must resolve the same pins, including display
    /// and button carriers. Preserve the desktop editor's normal fallback.
    pub(crate) fn without_reader(&self, revision: &Revision, reason: String) -> Result<Library> {
        if self.facts().prefer_builtin() {
            return Library::new(revision);
        }
        let mut library =
            Library::electrical_library(revision).or_else(|_| Library::new(revision))?;
        library.unavailable_reader = Some(reason);
        Ok(library)
    }

    pub(crate) fn editor_read<T>(
        &mut self,
        revision: &Revision,
        read: impl FnOnce(&Library) -> Result<T>,
    ) -> Option<Result<T>> {
        if let Err(reason) = self
            .facts()
            .runtime_for_version(revision.source_version().as_deref())
        {
            return Some(
                self.without_reader(revision, reason)
                    .and_then(|library| read(&library)),
            );
        }
        self.builtin_digest(revision)?;
        let mut library = Library::new(revision).ok()?;
        library.compatibility = true;
        read(&library).ok().map(Ok)
    }

    pub(crate) fn packaged_catalog(&mut self, revision: &Revision, circuit: &str) -> Option<Value> {
        let hash = self.builtin_digest(revision)?;
        let file = self
            .facts()
            .root()
            .join("native/classes")
            .join(format!("{hash}.catalog.xml"));
        let catalog = Element::parse(std::fs::File::open(file).ok()?).ok()?;
        adapt(catalog, revision, circuit)
    }
}

fn adapt(mut catalog: Element, revision: &Revision, circuit: &str) -> Option<Value> {
    if catalog.name != "result" {
        return None;
    }
    let mut groups = Vec::new();
    // Keep the existing worker warm on a mixed project. It can supply
    // the extended palette, checked netlist and original drawings.
    let library = Library::new(revision).ok()?;
    if !library.local_palette(circuit) {
        return None;
    }
    for (id, desc) in revision.libraries() {
        let name = desc.strip_prefix('#')?;
        let mut group = catalog
            .children
            .iter()
            .filter_map(XMLNode::as_element)
            .find(|g| {
                g.name == "group"
                    && g.attributes.get("name").is_some_and(|n| n == name)
                    && g.attributes.get("id").is_some_and(|id| !id.is_empty())
            })?
            .clone();
        group.attributes.insert("id".into(), id);
        groups.push(XMLNode::Element(group));
    }
    let mut current = catalog
        .children
        .into_iter()
        .filter_map(|n| match n {
            XMLNode::Element(g)
                if g.name == "group" && g.attributes.get("id").is_some_and(String::is_empty) =>
            {
                Some(g)
            }
            _ => None,
        })
        .next()?;
    let template = current.get_child("tool")?.clone();
    if !template.attributes.contains_key("disabled") {
        return None;
    }
    current.children.clear();
    for (name, reason) in library.choices(circuit) {
        let mut tool = template.clone();
        if let Some(reason) = reason {
            tool.attributes.insert("disabled".into(), reason.into());
        } else {
            tool.attributes.remove("disabled");
        }
        for key in ["label", "name", "factory"] {
            tool.attributes.insert(key.into(), name.into());
        }
        current.children.push(XMLNode::Element(tool));
    }
    groups.push(XMLNode::Element(current));
    catalog.children = groups;
    Some(xml_json(&catalog))
}

#[cfg(test)]
mod tests {
    use super::*;
    use vibe_circuit_document::Document;

    #[test]
    fn palette_uses_the_files_order_ids_and_own_name() {
        let xml = r##"<project source="2.16.2.2" version="1.0">
            <lib name="4" desc="#Gates"/><lib name="7" desc="#Wiring"/>
            <main name="logic"/><circuit name="logic"/></project>"##;
        let read = |xml: &str| {
            Document::from_bytes("logic.circ".into(), None, xml.as_bytes().to_vec(), true)
                .unwrap()
                .snapshot()
        };
        let revision = read(xml);
        let catalog = Element::parse(
            br#"<result>
            <group id="0" name="Wiring"><tool name="Pin"/></group>
            <group id="1" name="Gates"><tool name="AND Gate"/></group>
            <group id=""><tool name="main" disabled="cycle"/></group>
        </result>"#
                .as_slice(),
        )
        .unwrap();
        let result = adapt(catalog.clone(), &revision, "logic").unwrap();
        let groups = &result["children"];
        assert_eq!(groups[0]["attributes"]["id"], "4");
        assert_eq!(groups[0]["children"][0]["attributes"]["name"], "AND Gate");
        assert_eq!(groups[1]["attributes"]["id"], "7");
        assert_eq!(groups[2]["children"][0]["attributes"]["name"], "logic");
        assert!(adapt(catalog, &read(&xml.replace("#Wiring", "#Unknown")), "logic").is_none());
        assert!(revision.only_circuit("logic"));
        assert!(
            !read(&xml.replace("</project>", "<circuit name=\"other\"/></project>"))
                .only_circuit("logic")
        );
        assert!(
            read(&xml.replace("\"#Wiring\"/>", "\"#Wiring\"><tool name=\"Pin\"/></lib>"))
                .custom_component_tools()
        );
    }
}
