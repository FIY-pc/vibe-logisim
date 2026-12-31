//! Build a portable ITA project from an already-frozen source tree.
//! No user Java is compiled or loaded. The fixed library consumes data only.
mod devices;
#[cfg(test)]
mod tests;
use super::{Document, FILE_LIMIT, Package, Result};
use std::collections::BTreeSet;
use vibe_logisim_runtime::{encode_xml, xml};
use xmltree::{Element, XMLNode};

const LIBRARY: &str = "libraries/vibe-peripherals.jar";
const ENTRY: &str = "vibe.peripherals.PeripheralLibrary";
const LIMIT: &str = "转换后会超过工程包大小限制";
const NESTED: &str = "有交互元件放在子电路中，目前仅能转换主电路中的外设";
const INVALID: &str = "无法确认主电路中的交互元件";

#[derive(Debug, serde::Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum Companion {
    Included { entry: String },
    Unavailable { reason: String },
}

struct Converted {
    circuit: Vec<u8>,
    adjusted_refresh: bool,
}

impl Package {
    /// Consume the frozen draft only after embedding artwork. Move its libraries
    /// to the root layout so the size limit applies to one deliverable.
    pub(super) fn into_logisim(mut self, jar: Vec<u8>) -> Result<(Self, bool)> {
        let converted = self.convert()?;
        self.main = self
            .main
            .strip_prefix("project/")
            .ok_or(INVALID)?
            .to_owned();
        let source = std::mem::take(&mut self.entries);
        for (name, data) in source {
            if let Some(path) = name.strip_prefix("project/libraries/") {
                check_library(path, &data)?;
                self.entries.insert(format!("libraries/{path}"), data);
            }
        }
        self.add_entry(self.main.clone(), converted.circuit)?;
        self.add_entry(LIBRARY.into(), jar)?;
        self.add_logisim_guide(converted.adjusted_refresh)?;
        Ok((self, converted.adjusted_refresh))
    }

    pub(super) fn companion(&mut self, library: Result<Vec<u8>>) -> Companion {
        match library.and_then(|jar| self.add_copy(jar)) {
            Ok(entry) => Companion::Included { entry },
            Err(reason) => {
                // A failed conversion must never publish a half-populated entry.
                self.entries.retain(|name, _| !name.starts_with("logisim/"));
                Companion::Unavailable { reason }
            }
        }
    }

    fn add_copy(&mut self, jar: Vec<u8>) -> Result<String> {
        let entry = format!(
            "logisim/{}",
            self.main.strip_prefix("project/").ok_or(INVALID)?
        );
        let converted = self.convert()?;
        // Automatic SDK exports cannot ask the author to accept different timing.
        if converted.adjusted_refresh {
            return Err("原版仅支持实时刷新，自定义面板使用信号更新".into());
        }
        self.add_entry(entry.clone(), converted.circuit)?;
        self.add_entry(format!("logisim/{LIBRARY}"), jar)?;
        let libraries: Vec<_> = self
            .entries
            .keys()
            .filter(|name| name.starts_with("project/libraries/"))
            .cloned()
            .collect();
        for name in libraries {
            let data = &self.entries[&name];
            check_library(&name, data)?;
            // Keep the same relative layout, including nested library assets.
            self.add_entry(name.replacen("project/", "logisim/", 1), data.clone())?;
        }
        Ok(entry)
    }

    fn convert(&self) -> Result<Converted> {
        let input = &self.entries[&self.main];
        let mut root = Element::parse(input.as_slice()).map_err(|_| INVALID)?;
        check_version(&root)?;
        let doc = Document::from_bytes(self.main.clone(), None, input.clone(), false)
            .map_err(|_| INVALID)?;
        let view = doc.view().map_err(|_| INVALID)?;
        let (mut plan, adjusted_refresh) = devices::plan(self, &doc, &view)?;
        // A mouse bank is implemented with four input pins. Replacing the bank
        // also changes the symbol of this sheet if it is used as a subcircuit.
        if plan.values().any(Option::is_none)
            && view.circuits.iter().any(|sheet| {
                sheet
                    .components
                    .iter()
                    .any(|c| c.library.is_none() && c.name == view.main)
            })
        {
            return Err("带鼠标输入的主电路还被用作子电路，转换会改变引脚".into());
        }
        let mut ids = BTreeSet::new();
        collect_ids(&root, &mut ids);
        let mut free = (0usize..)
            .map(|i| i.to_string())
            .filter(|id| !ids.contains(id));
        let mut registered = BTreeSet::new();
        let mut base = None;
        for lib in elements(&root, "lib") {
            let id = lib.attributes.get("name").ok_or(INVALID)?;
            if !registered.insert(id) {
                return Err("组件库编号重复".into());
            }
            if attr(lib, "desc") == "#Base" {
                base = Some(id.clone());
            }
        }
        let mut extra = vec![];
        let base = base.unwrap_or_else(|| {
            let id = free.next().expect("finite library ids");
            extra.push(lib(&id, "#Base"));
            id
        });
        let id = free.next().expect("finite library ids");
        extra.push(lib(&id, &format!("jar#{LIBRARY}#{ENTRY}")));
        let after_libs = root
            .children
            .iter()
            .rposition(|n| n.as_element().is_some_and(|e| e.name == "lib"))
            .map_or(0, |n| n + 1);
        root.children.splice(after_libs..after_libs, extra);
        toolbar(&mut root, &base)?;
        let mut found = false;
        for sheet in root
            .children
            .iter_mut()
            .filter_map(XMLNode::as_mut_element)
            .filter(|n| n.name == "circuit")
        {
            if attr(sheet, "name") != view.main {
                continue;
            }
            if found {
                return Err(INVALID.into());
            }
            found = true;
            let mut offset = 0;
            let mut nodes = Vec::with_capacity(sheet.children.len());
            for mut child in std::mem::take(&mut sheet.children) {
                if let Some(part) = child.as_mut_element().filter(|n| n.name == "comp") {
                    let replacement = plan.remove(&offset);
                    offset += 1;
                    if let Some(change) = replacement {
                        let Some((kind, spec)) = change else {
                            continue;
                        };
                        let loc = part.attributes.get("loc").ok_or(INVALID)?.to_owned();
                        let props = xml("a", &[("name", "vibeSpec".into()), ("val", spec)], vec![]);
                        *part = xml(
                            "comp",
                            &[("lib", id.clone()), ("loc", loc), ("name", kind.into())],
                            vec![props],
                        );
                    }
                }
                nodes.push(child)
            }
            sheet.children = nodes;
        }
        if !found || !plan.is_empty() {
            return Err(INVALID.into());
        }

        // An intact carrier is a hidden implementation detail. Retain it if
        // any ordinary subcircuit still uses it as a real component.
        let used: BTreeSet<String> = elements(&root, "circuit")
            .flat_map(|c| elements(c, "comp"))
            .filter(|c| !c.attributes.contains_key("lib"))
            .map(|c| attr(c, "name").to_owned())
            .collect();
        let carriers: BTreeSet<&str> = view
            .circuits
            .iter()
            .filter(|c| {
                c.display_carrier == Some(true) && c.name != view.main && !used.contains(&c.name)
            })
            .map(|c| c.name.as_str())
            .collect();
        root.children.retain(|n| {
            !n.as_element()
                .is_some_and(|c| c.name == "circuit" && carriers.contains(attr(c, "name")))
        });
        let bytes = encode_xml(&root).map_err(|_| INVALID)?;
        if bytes.len() as u64 > FILE_LIMIT {
            return Err(LIMIT.into());
        }
        Document::from_bytes(self.main.clone(), None, bytes.clone(), false)
            .and_then(|d| d.view())
            .map_err(|_| INVALID)?;
        Ok(Converted {
            circuit: bytes,
            adjusted_refresh,
        })
    }
}

fn check_library(path: &str, data: &[u8]) -> Result<()> {
    if path.to_ascii_lowercase().ends_with(".circ") {
        let root = Element::parse(data).map_err(|_| INVALID)?;
        check_version(&root)?;
    }
    Ok(())
}

fn check_version(root: &Element) -> Result<()> {
    if attr(root, "source").starts_with("2.15") {
        return Err("此工程需要 2.15 运行环境".into());
    }
    Ok(())
}

fn elements<'a>(root: &'a Element, tag: &'static str) -> impl Iterator<Item = &'a Element> {
    root.children
        .iter()
        .filter_map(XMLNode::as_element)
        .filter(move |n| n.name == tag)
}
fn attr<'a>(node: &'a Element, key: &str) -> &'a str {
    node.attributes.get(key).map_or("", String::as_str)
}
fn lib(id: &str, desc: &str) -> XMLNode {
    XMLNode::Element(xml(
        "lib",
        &[("name", id.into()), ("desc", desc.into())],
        vec![],
    ))
}
fn collect_ids(root: &Element, ids: &mut BTreeSet<String>) {
    for element in root.children.iter().filter_map(XMLNode::as_element) {
        if element.name == "lib" {
            ids.insert(attr(element, "name").to_owned());
        }
        if let Some(id) = element.attributes.get("lib") {
            ids.insert(id.clone());
        }
        collect_ids(element, ids);
    }
}

// Stock ITA starts with the first tool. An empty toolbar (common in SDK
// projects) would leave even a correctly loaded mouse zone unresponsive.
fn toolbar(root: &mut Element, base: &str) -> Result<()> {
    if root.get_child("toolbar").is_none() {
        let i = root
            .children
            .iter()
            .position(|n| n.as_element().is_some_and(|e| e.name == "circuit"))
            .ok_or(INVALID)?;
        root.children
            .insert(i, XMLNode::Element(Element::new("toolbar")));
    }
    let bar = root.get_mut_child("toolbar").ok_or(INVALID)?;
    for name in ["Edit Tool", "Poke Tool"] {
        let existing = bar.children.iter().position(|n| {
            n.as_element().is_some_and(|e| {
                e.name == "tool" && attr(e, "name") == name && attr(e, "lib") == base
            })
        });
        let tool = if let Some(i) = existing {
            if name == "Edit Tool" {
                continue;
            }
            bar.children.remove(i)
        } else {
            XMLNode::Element(xml(
                "tool",
                &[("lib", base.into()), ("name", name.into())],
                vec![],
            ))
        };
        bar.children.insert(0, tool);
    }
    Ok(())
}
