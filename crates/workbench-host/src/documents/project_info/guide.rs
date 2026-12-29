//! Describe the files we are handing over. Finding a known extension says
//! nothing about whether a third-party library runs on another machine.
use super::{Element, Package, Result, SourcePackage, display};
use std::collections::BTreeSet;
use vibe_circuit_document::{button, display as canvas, mouse};
use xmltree::XMLNode;

#[derive(PartialEq, Eq, PartialOrd, Ord)]
enum Feature {
    Screen,
    Button,
    Mouse,
    Unchecked,
}

#[derive(Default)]
pub(super) struct Guide {
    pub(super) pictures: BTreeSet<String>,
    features: BTreeSet<Feature>,
}

impl Guide {
    pub(super) fn inspect(source: &SourcePackage) -> Self {
        let mut guide = Self::default();
        for (name, bytes) in &source.entries {
            if name.to_ascii_lowercase().ends_with(".circ") {
                match Element::parse(bytes.as_slice()) {
                    Ok(root) => guide.inspect_circuit(name, &root),
                    Err(_) => {
                        guide.features.insert(Feature::Unchecked);
                    }
                }
            }
        }
        guide
    }

    // A library ID is local to one .circ. A tool with the same name from a
    // different library need not implement any of the workbench attributes.
    pub(super) fn inspect_circuit(&mut self, file: &str, root: &Element) {
        let io = display::libraries(root, "#I/O").cloned().collect();
        let wiring: BTreeSet<_> = display::libraries(root, "#Wiring").collect();
        for part in root
            .children
            .iter()
            .filter_map(XMLNode::as_element)
            .filter(|n| n.name == "circuit")
            .flat_map(|c| c.children.iter().filter_map(XMLNode::as_element))
            .filter(|p| p.name == "comp")
        {
            let has = |key: &str| {
                part.children
                    .iter()
                    .filter_map(XMLNode::as_element)
                    .any(|a| a.name == "a" && a.attributes.get("name").is_some_and(|s| s == key))
            };
            let lib = part.attributes.get("lib");
            let Some(name) = part.attributes.get("name") else {
                continue;
            };
            if display::is_display(&io, part) {
                self.pictures.insert(file.to_owned());
            } else if lib.is_none()
                && name.starts_with("VibeDisplay_")
                && (has(canvas::KEY) || has(canvas::LEGACY_KEY))
            {
                self.features.insert(Feature::Screen);
            } else if name == "Button" && lib.is_some_and(|id| io.contains(id)) && has(button::KEY)
            {
                self.features.insert(Feature::Button);
            } else if name == "Pin" && lib.is_some_and(|id| wiring.contains(id)) && has(mouse::KEY)
            {
                self.features.insert(Feature::Mouse);
            }
        }
    }

    pub(super) fn limitations(&self) -> Vec<&'static str> {
        self.features
            .iter()
            .map(|item| match item {
                Feature::Screen => "自定义面板只保留接线，看不到画面。",
                Feature::Button => "按钮仍可用鼠标点击，自定义外观和键位不生效。",
                Feature::Mouse => "鼠标输入变为普通引脚，无法跟踪鼠标。",
                Feature::Unchecked => "有电路未能检查，请先用副本试开。",
            })
            .collect()
    }
}

impl Package {
    // Only the old picture display has a native adapter. Check the actual
    // second entry after compilation (or the user's decision to skip it).
    pub(super) fn add_guide(&mut self) -> Result<String> {
        let native = self.main.replacen("project/", "logisim/", 1);
        let copy = self.entries.contains_key(&native);
        let pictures = !self.guide.pictures.is_empty();
        let external = self.libraries.iter().any(|lib| lib["kind"] == "jar");
        let layout = ["view", "panel"].iter().any(|kind| {
            self.entries
                .contains_key(&format!("{}.{kind}.json", self.main))
        });
        let mut guide = String::from("请先完整解压，保留原有目录结构。\n");
        if external {
            guide.push_str(
                "工程含外部 JAR 组件库。请先确认来源可信，并使用支持这些库的运行环境。\n",
            );
        }
        guide.push_str(&format!(
            "\n用 Vibe Logisim 打开并继续编辑\n  {}\n",
            self.main
        ));
        if layout {
            guide.push_str("作品设置仅在 Vibe Logisim 中可用，请保留电路旁的设置文件。\n");
        }
        guide.push_str("\n用原版 Logisim-ITA 打开\n");
        if copy {
            guide.push_str(&format!("  {native}\n"));
            guide.push_str("此副本仅适配图片显示器，请保留随附的 libraries 文件夹。\n两份电路的修改不会同步。\n");
        } else {
            guide.push_str("若原版支持本工程的元件和组件库，可打开同一文件。\n");
        }
        if pictures && !copy {
            guide.push_str("本包未生成图片显示器的原版副本，原版只能看到点阵。\n");
        }
        for message in self.guide.limitations() {
            guide.push_str("- ");
            guide.push_str(message);
            guide.push('\n');
        }
        let mut needs: Vec<_> = self
            .guide
            .features
            .iter()
            .filter_map(|feature| match feature {
                Feature::Screen => Some("自定义面板"),
                Feature::Button => Some("按钮外观和键位"),
                Feature::Mouse => Some("鼠标输入"),
                Feature::Unchecked => None,
            })
            .collect();
        if pictures && !copy {
            needs.push("图片显示器");
        }
        if layout {
            needs.push("作品设置");
        }
        if !needs.is_empty() || pictures {
            guide.push_str("请勿用原版覆盖 project/ 中的电路，以免丢失设置。\n");
        }
        let mut hint = if copy {
            "请用 Vibe Logisim 打开 project/。原版副本 logisim/ 仅适配图片显示器。".into()
        } else if !needs.is_empty() {
            format!(
                "请用 Vibe Logisim 打开 project/，保留{}。",
                needs.join("、")
            )
        } else if self.guide.features.contains(&Feature::Unchecked) {
            "部分电路未能检查，原版请先用副本试开。".into()
        } else {
            "请发送完整 ZIP，解压后打开 project/ 中的电路。".into()
        };
        if external {
            hint.push_str("请确认对方能使用随包的 JAR。");
        }
        self.add_entry(
            "README.txt".into(),
            guide.replace('\n', "\r\n").into_bytes(),
        )?;
        Ok(hint)
    }
}

#[cfg(test)]
mod tests {
    use super::super::{Document, Pending};
    use super::*;

    #[test]
    fn only_marked_placements_in_the_expected_library_count() {
        let mut guide = Guide::default();
        let parts = r##"<project>
            <lib name="2" desc="jar#library.jar#Other"/>
            <lib name="5" desc="#Wiring"/><lib name="8" desc="#I/O"/>
            <circuit name="main">
            <comp lib="8" name="Button"/><comp lib="5" name="Pin"/>
            <comp name="VibeDisplay_1"/><comp name="New"><a name="displayDefinition"/></comp>
            <comp lib="2" name="VibeDisplay_1"><a name="displayDefinition"/></comp>
            <comp lib="2" name="Button"><a name="buttonDefinition"/></comp>
            <comp lib="2" name="Pin"><a name="vibeMouse"/></comp>
            </circuit></project>"##;
        guide.inspect_circuit("main.circ", &Element::parse(parts.as_bytes()).unwrap());
        assert!(guide.limitations().is_empty());
        let different_ids = parts
            .replace(
                "name=\"2\" desc=\"jar#library.jar#Other\"",
                "name=\"2\" desc=\"#I/O\"",
            )
            .replace("lib=\"2\" name=\"Pin\"", "lib=\"5\" name=\"Pin\"");
        guide.inspect_circuit(
            "other.circ",
            &Element::parse(different_ids.as_bytes()).unwrap(),
        );
        let hints = guide.limitations().join("");
        assert!(hints.contains("键位") && hints.contains("普通引脚"));
        assert!(!hints.contains("自定义面板"));
    }

    #[test]
    fn current_and_legacy_panels_keep_their_serialized_identity() {
        for key in ["displayDefinition", "vibeDisplay"] {
            let xml = format!(
                r#"<project version="1.0"><main name="main"/><circuit name="main">
                  <comp name="VibeDisplay_0" loc="(180,90)">
                    <a name="{key}" val='{{"version":1,"size":[180,100],"inputs":[],"update":"live","layers":[]}}'/>
                  </comp>
                </circuit><circuit name="VibeDisplay_0"/></project>"#
            );
            let doc =
                Document::from_bytes("panel.circ".into(), None, xml.as_bytes().to_vec(), false)
                    .unwrap();
            let mut package = Package::new(&doc, &Pending::default()).unwrap();
            let hint = package.add_guide().unwrap();
            let guide = std::str::from_utf8(&package.entries["README.txt"]).unwrap();
            assert!(hint.contains("自定义面板"));
            assert!(guide.contains("自定义面板") && !guide.contains("图片显示器"));
            assert_eq!(package.entries["project/panel.circ"], xml.as_bytes());
        }
    }

    #[test]
    fn picture_copy_is_not_a_second_editable_workbench_entrypoint() {
        let xml = br##"<project source="2.7.1" version="1.0"><lib name="9" desc="#I/O"/>
          <main name="main"/><circuit name="main">
          <comp lib="9" name="DotMatrix" loc="(0,0)"><a name="vibePicture" val="{}"/></comp>
          <comp lib="9" name="Button" loc="(40,40)"><a name="buttonDefinition"
          val='{"version":1,"width":80,"height":40,"radius":0,"color":"#ffffff","label":""}'/></comp>
          </circuit></project>"##;
        let doc = Document::from_bytes("CON.circ".into(), None, xml.to_vec(), false).unwrap();
        let mut package = Package::new(&doc, &Pending::default()).unwrap();
        // Simulate the two entries produced by the optional Java compiler.
        package
            .add_entry("logisim/_CON.circ".into(), Vec::new())
            .unwrap();
        package
            .add_entry("logisim/libraries/vibe-display.jar".into(), Vec::new())
            .unwrap();
        package
            .add_entry("project/_CON.circ.view.json".into(), Vec::new())
            .unwrap();
        let hint = package.add_guide().unwrap();
        let guide = std::str::from_utf8(&package.entries["README.txt"]).unwrap();
        for text in [&hint[..], guide] {
            for expected in ["project/", "logisim/", "图片显示器"] {
                assert!(text.contains(expected), "{text}");
            }
            assert!(!text.contains("外部 JAR") && !text.contains("点阵"));
        }
        assert!(guide.contains("project/_CON.circ") && guide.contains("logisim/_CON.circ"));
        assert!(guide.contains("修改不会同步"));
        assert!(guide.contains("键位") && guide.contains("作品设置"));
    }
}
