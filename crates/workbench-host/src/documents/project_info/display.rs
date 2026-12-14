//! An opt-in second entrypoint for the native program. Work only on the frozen
//! package (including its rewritten dependencies), never on the source files.
use super::super::picture;
use super::{Cursor, Element, Package, Result, SimpleFileOptions, Write, ZipWriter};
use std::collections::BTreeSet;
use xmltree::XMLNode;

const JAR: &str = "vibe-display.jar";
const CLASS: &str = "vibe.display.PictureLibrary";

fn libraries<'a>(root: &'a Element, desc: &'a str) -> impl Iterator<Item = &'a String> {
    root.children
        .iter()
        .filter_map(XMLNode::as_element)
        .filter(move |n| n.name == "lib" && n.attributes.get("desc").is_some_and(|d| d == desc))
        .filter_map(|n| n.attributes.get("name"))
}

fn is_display(io: &BTreeSet<String>, part: &Element) -> bool {
    part.name == "comp"
        && part
            .attributes
            .get("name")
            .is_some_and(|s| s == "DotMatrix")
        && part.attributes.get("lib").is_some_and(|id| io.contains(id))
        && part
            .children
            .iter()
            .filter_map(XMLNode::as_element)
            .any(|a| a.name == "a" && a.attributes.get("name").is_some_and(|s| s == picture::KEY))
}

pub(super) fn has_display(root: &Element) -> bool {
    let io = libraries(root, "#I/O").cloned().collect();
    root.children
        .iter()
        .filter_map(XMLNode::as_element)
        .filter(|n| n.name == "circuit")
        .flat_map(|c| c.children.iter().filter_map(XMLNode::as_element))
        .any(|p| is_display(&io, p))
}

// ITA leaves propagation idle when a project opens with an empty toolbar
// and no active tool. Only supply defaults in the standalone entrypoint.
fn ensure_toolbar(root: &mut Element) {
    let Some(base) = libraries(root, "#Base").next().cloned() else {
        return;
    };
    let Some(bar) = root.get_mut_child("toolbar") else {
        return;
    };
    if bar.children.iter().any(|node| node.as_element().is_some()) {
        return;
    }
    for name in ["Poke Tool", "Edit Tool"] {
        let mut tool = Element::new("tool");
        tool.attributes.insert("lib".into(), base.clone());
        tool.attributes.insert("name".into(), name.into());
        bar.children.push(XMLNode::Element(tool));
    }
}

fn library_id(root: &Element) -> String {
    // Include dangling references so a new library cannot silently repair them.
    fn collect<'a>(node: &'a Element, used: &mut BTreeSet<&'a str>) {
        if let Some(id) = node
            .attributes
            .get(if node.name == "lib" { "name" } else { "lib" })
        {
            used.insert(id);
        }
        for child in node.children.iter().filter_map(XMLNode::as_element) {
            collect(child, used);
        }
    }
    let mut used = BTreeSet::new();
    collect(root, &mut used);
    (0..)
        .map(|i| i.to_string())
        .find(|id| !used.contains(id.as_str()))
        .unwrap()
}

fn convert(root: &mut Element, nested: bool) -> Result<()> {
    let lib = library_id(root);
    let io = libraries(root, "#I/O").cloned().collect();
    let mut found = false;
    for sheet in root
        .children
        .iter_mut()
        .filter_map(XMLNode::as_mut_element)
        .filter(|n| n.name == "circuit")
    {
        for part in sheet
            .children
            .iter_mut()
            .filter_map(XMLNode::as_mut_element)
        {
            if !is_display(&io, part) {
                continue;
            }
            let get = |name: &str| {
                part.children
                    .iter()
                    .filter_map(XMLNode::as_element)
                    .find(|a| a.name == "a" && a.attributes.get("name").is_some_and(|s| s == name))
                    .and_then(|a| a.attributes.get("val"))
                    .map(String::as_str)
            };
            let raw = get(picture::KEY).ok_or("图片显示器属性缺失")?;
            if get("inputtype") != Some("row") || get("matrixrows") != Some("2") {
                return Err("图片显示器端口已改变，未生成兼容副本".into());
            }
            let values = picture::standalone(raw, get("matrixcols").ok_or("图片显示器缺少位宽")?)?;
            part.attributes.insert("name".into(), "VibePicture".into());
            part.attributes.insert("lib".into(), lib.clone());
            part.children = values
                .into_iter()
                .map(|(name, value)| {
                    let mut a = Element::new("a");
                    a.attributes.insert("name".into(), name);
                    a.attributes.insert("val".into(), value);
                    XMLNode::Element(a)
                })
                .collect();
            found = true;
        }
    }
    if !found {
        return Err("没有可转换的图片显示器".into());
    }
    let path = if nested {
        JAR.to_owned()
    } else {
        format!("libraries/{JAR}")
    };
    let mut new = Element::new("lib");
    new.attributes.insert("name".into(), lib);
    new.attributes
        .insert("desc".into(), format!("jar#{path}#{CLASS}"));
    let next = root
        .children
        .iter()
        .rposition(|node| node.as_element().is_some_and(|n| n.name == "lib"))
        .map_or(0, |i| i + 1);
    root.children.insert(next, XMLNode::Element(new));
    Ok(())
}

async fn jar(launcher: &vibe_logisim_runtime::Launcher) -> Result<Vec<u8>> {
    let scratch = tempfile::tempdir().map_err(|_| "无法准备图片扩展目录")?;
    launcher.compile_display(scratch.path()).await?;
    let mut out = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default();
    out.start_file("META-INF/MANIFEST.MF", options)
        .map_err(|_| "图片扩展创建失败")?;
    write!(
        out,
        "Manifest-Version: 1.0\r\nLibrary-Class: {CLASS}\r\n\r\n"
    )?;
    for name in [
        "vibe/display/PictureLibrary.class",
        "vibe/display/PictureLibrary$Display.class",
    ] {
        out.start_file(name, options)
            .map_err(|_| "图片扩展创建失败")?;
        out.write_all(&std::fs::read(scratch.path().join(name))?)?;
    }
    Ok(out.finish().map_err(|_| "图片扩展打包失败")?.into_inner())
}

impl Package {
    pub(super) async fn include_displays(
        &mut self,
        launcher: &vibe_logisim_runtime::Launcher,
    ) -> Result<()> {
        if self.displays.is_empty() {
            return Err("工程中没有图片显示器".into());
        }
        if !self.issues.is_empty() {
            return Err(self.issues.join("\n").into());
        }
        self.add_entry(format!("logisim/libraries/{JAR}"), jar(launcher).await?)?;
        let files = self
            .entries
            .keys()
            .filter(|k| k.starts_with("project/"))
            .cloned()
            .collect::<Vec<_>>();
        for file in files {
            let bytes = &self.entries[&file];
            let copy = if file == self.main || self.displays.contains(&file) {
                let mut xml = Element::parse(&bytes[..]).map_err(|_| "电路格式无效")?;
                if file == self.main {
                    ensure_toolbar(&mut xml);
                }
                if self.displays.contains(&file) {
                    convert(&mut xml, file != self.main)?;
                }
                vibe_logisim_runtime::encode_xml(&xml)?
            } else {
                bytes.clone()
            };
            self.add_entry(file.replacen("project/", "logisim/", 1), copy)?;
        }
        let entry = self.main.trim_start_matches("project/");
        let guide = format!(
            "请完整解压，保留 libraries 文件夹。
原版 Logisim 打开 logisim/{entry}。
Vibe Logisim 打开 project/{entry}。
"
        );
        self.add_entry("README.txt".into(), guide.into_bytes())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn sample() -> Element {
        Element::parse(br##"<project>
          <lib name="io" desc="#I/O"/><lib name="b" desc="#Base"/>
          <lib name="0" desc="jar#lib.jar#Other"/>
          <toolbar/><circuit name="main">
            <comp lib="io" name="DotMatrix" loc="(60,70)">
              <a name="matrixcols" val="6"/><a name="matrixrows" val="2"/><a name="inputtype" val="row"/>
              <a name="vibePicture" val='{"version":1,"label":"P","size":40,"x":{"offset":30,"step":-1},"y":{"offset":20,"step":2}}'/>
            </comp>
            <comp lib="io" name="DotMatrix"/>
            <comp lib="0" name="DotMatrix"><a name="vibePicture" val="other"/></comp>
            <comp lib="1" name="Pin"/>
          </circuit>
        </project>"##.as_slice()).unwrap()
    }

    #[test]
    fn only_convert_marked_io_and_keep_identifiers_and_locations() {
        for nested in [false, true] {
            let mut root = sample();
            assert!(has_display(&root));
            convert(&mut root, nested).unwrap();
            assert!(!has_display(&root));
            let path = if nested {
                JAR.to_string()
            } else {
                format!("libraries/{JAR}")
            };
            assert_eq!(
                libraries(&root, &format!("jar#{path}#{CLASS}"))
                    .next()
                    .unwrap(),
                "2"
            );
            let parts: Vec<_> = root
                .get_child("circuit")
                .unwrap()
                .children
                .iter()
                .filter_map(XMLNode::as_element)
                .collect();
            assert_eq!(parts.len(), 4);
            assert_eq!(parts[0].attributes["loc"], "(60,70)");
            assert_eq!(parts[0].attributes["name"], "VibePicture");
            assert_eq!(parts[0].attributes["lib"], "2");
            let value = |key: &str| {
                parts[0]
                    .children
                    .iter()
                    .filter_map(XMLNode::as_element)
                    .find(|a| a.attributes["name"] == key)
                    .unwrap()
                    .attributes["val"]
                    .clone()
            };
            assert_eq!(value("width"), "6");
            assert_eq!(value("stepX"), "-1");
            assert_eq!(parts[1].attributes["name"], "DotMatrix");
            assert_eq!(parts[2].attributes["lib"], "0");
            assert_eq!(parts[3].attributes["lib"], "1");
        }
    }

    #[test]
    fn edited_ports_fail_instead_of_changing_connections() {
        let mut root = sample();
        let part = root
            .get_mut_child("circuit")
            .unwrap()
            .get_mut_child("comp")
            .unwrap();
        part.children
            .retain(|n| n.as_element().unwrap().attributes["name"] != "inputtype");
        assert!(convert(&mut root, false).is_err());
    }

    #[test]
    fn supply_a_poke_tool_only_for_empty_toolbars_with_a_base_library() {
        let mut root = sample();
        ensure_toolbar(&mut root);
        let bar = root.get_mut_child("toolbar").unwrap();
        assert_eq!(bar.children.len(), 2);
        let tool = bar.get_child("tool").unwrap();
        assert_eq!(tool.attributes["lib"], "b");
        assert_eq!(tool.attributes["name"], "Poke Tool");
        bar.children.remove(0);
        ensure_toolbar(&mut root);
        assert_eq!(root.get_child("toolbar").unwrap().children.len(), 1);
        let mut other = Element::parse(b"<project><toolbar/></project>".as_slice()).unwrap();
        ensure_toolbar(&mut other);
        assert!(other.get_child("toolbar").unwrap().children.is_empty());
    }
}
