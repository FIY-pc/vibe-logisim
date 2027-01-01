//! Describe the files we are handing over. Finding a known extension says
//! nothing about whether a third-party library runs on another machine.
use super::{Companion, Package, Result};
use std::collections::BTreeSet;
use vibe_circuit_document::{button, display as canvas, mouse};
use xmltree::{Element, XMLNode};

const ITA_CONTROLS: &str = "请用手形工具点击画布，再操作键盘或鼠标。\n外设在子电路里时，请在运行中的父电路上用手形工具双击子电路中央，进入要操作的实例。键鼠只控制当前画布。\n";

#[derive(PartialEq, Eq, PartialOrd, Ord)]
enum Feature {
    Screen,
    Pixel,
    Text,
    Button,
    Mouse,
    Unchecked,
}

impl Feature {
    fn label(&self) -> Option<&'static str> {
        match self {
            Self::Screen => Some("自定义面板"),
            Self::Pixel => Some("显存像素屏"),
            Self::Text => Some("字符显存屏"),
            Self::Button => Some("按钮外观和键位"),
            Self::Mouse => Some("鼠标输入"),
            Self::Unchecked => None,
        }
    }
}

#[derive(Default)]
pub struct Guide {
    features: BTreeSet<Feature>,
    legacy_mouse: bool,
    pub(super) library_feature: Option<&'static str>,
}

fn libraries<'a>(root: &'a Element, desc: &'a str) -> impl Iterator<Item = &'a String> {
    root.children
        .iter()
        .filter_map(XMLNode::as_element)
        .filter(move |n| n.name == "lib" && n.attributes.get("desc").is_some_and(|d| d == desc))
        .filter_map(|n| n.attributes.get("name"))
}

impl Guide {
    pub fn inspect(source: &Package) -> Self {
        let mut guide = Self::default();
        for (name, bytes) in &source.entries {
            if name.to_ascii_lowercase().ends_with(".circ") {
                match Element::parse(bytes.as_slice()) {
                    Ok(root) => {
                        let mut sheet = Self::default();
                        sheet.inspect_circuit(&root);
                        if name != &source.main && guide.library_feature.is_none() {
                            guide.library_feature = sheet.features.iter().find_map(Feature::label);
                        }
                        guide.legacy_mouse |= sheet.legacy_mouse;
                        guide.features.extend(sheet.features);
                    }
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
    pub(super) fn inspect_circuit(&mut self, root: &Element) {
        let io: BTreeSet<_> = libraries(root, "#I/O").collect();
        let wiring: BTreeSet<_> = libraries(root, "#Wiring").collect();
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
            if lib.is_none()
                && name.starts_with("VibeDisplay_")
                && (has(canvas::KEY) || has(canvas::LEGACY_KEY))
            {
                let vram = part
                    .children
                    .iter()
                    .filter_map(XMLNode::as_element)
                    .find(|a| {
                        a.name == "a"
                            && matches!(
                                a.attributes.get("name").map(String::as_str),
                                Some(canvas::KEY | canvas::LEGACY_KEY)
                            )
                    })
                    .and_then(|a| {
                        a.attributes
                            .get("val")
                            .map(|v| v.as_str().into())
                            .or_else(|| a.get_text())
                    })
                    .and_then(|text| canvas::Display::parse(&text).ok())
                    .and_then(|display| display.vram);
                self.features.insert(match vram.map(|spec| spec.kind) {
                    Some(canvas::VramKind::Pixel) => Feature::Pixel,
                    Some(canvas::VramKind::Text) => Feature::Text,
                    None => Feature::Screen,
                });
            } else if name == "Button" && lib.is_some_and(|id| io.contains(id)) && has(button::KEY)
            {
                self.features.insert(Feature::Button);
            } else if matches!(name.as_str(), "Constant" | "Pin")
                && lib.is_some_and(|id| wiring.contains(id))
                && has(mouse::KEY)
            {
                self.legacy_mouse |= name == "Pin";
                self.features.insert(Feature::Mouse);
            }
        }
    }

    pub(super) fn needs_copy(&self) -> bool {
        self.features
            .iter()
            .any(|f| !matches!(f, Feature::Unchecked))
    }

    pub fn limitations(&self) -> Vec<&'static str> {
        self.features
            .iter()
            .map(|item| match item {
                Feature::Screen => "自定义面板只保留接线，看不到画面。",
                Feature::Pixel => "显存像素屏只保留接线，无法写入或显示像素。",
                Feature::Text => "字符显存屏只保留接线，无法写入或显示字符。",
                Feature::Button => "按钮仍可用鼠标点击，自定义外观和键位不生效。",
                Feature::Mouse if self.legacy_mouse => {
                    "鼠标输入无法跟踪鼠标，旧版鼠标输入会显示为普通引脚。"
                }
                Feature::Mouse => "鼠标输入会显示为四个常量，无法跟踪鼠标。",
                Feature::Unchecked => "有电路未能检查，请先用副本试开。",
            })
            .collect()
    }
}

fn explain_devices(guide: &mut String, controls: bool, vram: bool) {
    if controls {
        guide.push_str(ITA_CONTROLS);
    } else {
        guide.push_str("查看子电路里的画面时，请用手形工具双击运行中的子电路，进入对应实例。\n");
    }
    if vram {
        guide
            .push_str("显存屏开始时为空。请运行电路并向屏幕写入数据，保存电路不会保存显存内容。\n");
    }
}

fn explain_wiring(guide: &mut String, retained: &[String]) {
    for name in retained {
        guide.push_str(&format!(
            "「{name}」的旧版鼠标输入由上层电路接线控制，已保留这些接线。\n"
        ));
    }
}

impl Package {
    pub(super) fn add_logisim_guide(
        &mut self,
        adjusted_refresh: bool,
        retained: &[String],
        devices: &BTreeSet<&str>,
    ) -> Result<()> {
        let mut guide = format!(
            "请完整解压，用 Logisim-ITA 2.16 打开根目录中的 {}。\n请保留旁边的 libraries 文件夹。\n",
            self.main
        );
        let external = self.libraries.iter().any(|lib| lib["kind"] == "jar");
        if !devices.is_empty() || external {
            guide.push_str("仅打开来源可信的工程，其中的 Java 组件库会在本机运行。\n");
        }
        if external {
            guide.push_str("工程使用了第三方 JAR，请确认运行环境支持这些库。\n");
        }
        if !devices.is_empty() {
            explain_devices(
                &mut guide,
                devices.contains("VibeButton") || devices.contains("VibeMouse"),
                devices.contains("VibeVram"),
            );
        }
        explain_wiring(&mut guide, retained);
        guide.push_str("另存时请选择同一目录。\n");
        if adjusted_refresh {
            guide.push_str("此版本中的自定义面板实时刷新，不再等待更新信号。\n");
        }
        self.add_entry(
            "libraries/README.txt".into(),
            guide.replace('\n', "\r\n").into_bytes(),
        )
    }

    pub fn add_guide(&mut self, info: &Guide, copy: Option<&Companion>) -> Result<String> {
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
        if let Some(Companion::Included {
            entry,
            retained_mouse,
        }) = copy
        {
            guide.push_str(&format!("  {entry}\n"));
            if self
                .entries
                .contains_key("logisim/libraries/vibe-peripherals.jar")
            {
                guide.push_str("请用 Logisim-ITA 2.16 打开此版本。它使用随附的 Java 元件库，请仅打开来源可信的工程。\n");
                guide.push_str(
                    "请保留整个 logisim/ 文件夹，包括 libraries/。另存时请选择同一目录。\n",
                );
                explain_devices(
                    &mut guide,
                    info.features.contains(&Feature::Button)
                        || info.features.contains(&Feature::Mouse),
                    info.features.contains(&Feature::Pixel)
                        || info.features.contains(&Feature::Text),
                );
            } else {
                guide.push_str("请用 Logisim-ITA 2.16 打开此版本，保留整个 logisim/ 文件夹。\n");
            }
            explain_wiring(&mut guide, retained_mouse);
            guide.push_str("两份电路的修改不会同步。\n");
            guide.push_str("\n如果直接用原版打开 project/ 中的电路\n");
        } else if let Some(Companion::Unavailable { reason }) = copy {
            guide.push_str(&format!(
                "未生成原版可运行版本：{reason}。请用 Vibe Logisim 打开 project/ 中的电路。\n"
            ));
        } else if info.needs_copy() {
            guide.push_str("本工程为 Vibe Logisim 版。直接用原版打开会影响以下交互功能。\n");
        } else {
            guide.push_str("若原版支持本工程的元件和组件库，可打开同一文件。\n");
        }
        for message in info.limitations() {
            guide.push_str("- ");
            guide.push_str(message);
            guide.push('\n');
        }
        let mut needs: Vec<_> = info.features.iter().filter_map(Feature::label).collect();
        if layout {
            needs.push("作品设置");
        }
        if !needs.is_empty() {
            guide.push_str("请勿用原版覆盖 project/ 中的电路，以免丢失设置。\n");
        }
        let mut hint = if let Some(Companion::Included { .. }) = copy {
            "用原版 Logisim-ITA 2.16 打开 logisim/ 中的电路，请保留整个文件夹。继续编辑请用 project/。".into()
        } else if let Some(Companion::Unavailable { reason }) = copy {
            format!("未生成原版可运行版本：{reason}。请用 Vibe Logisim 打开 project/ 中的电路。")
        } else if !needs.is_empty() {
            format!(
                "请用 Vibe Logisim 打开 project/，保留{}。",
                needs.join("、")
            )
        } else if info.features.contains(&Feature::Unchecked) {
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
    use super::super::Document;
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
        guide.inspect_circuit(&Element::parse(parts.as_bytes()).unwrap());
        assert!(guide.limitations().is_empty());
        let different_ids = parts
            .replace(
                "name=\"2\" desc=\"jar#library.jar#Other\"",
                "name=\"2\" desc=\"#I/O\"",
            )
            .replace("lib=\"2\" name=\"Pin\"", "lib=\"5\" name=\"Pin\"");
        guide.inspect_circuit(&Element::parse(different_ids.as_bytes()).unwrap());
        let hints = guide.limitations().join("");
        assert!(hints.contains("键位") && hints.contains("普通引脚"));
        assert!(!hints.contains("自定义面板"));
    }

    #[test]
    fn package_keeps_the_legacy_mouse_explanation() {
        let xml = br##"<project version="1.0"><lib name="0" desc="#Wiring"/>
            <main name="main"/><circuit name="main">
              <comp lib="0" name="Pin" loc="(100,100)">
                <a name="vibeMouse" val='{"version":1,"role":"x"}'/>
              </comp>
            </circuit></project>"##;
        let doc = Document::from_bytes("input.circ".into(), None, xml.to_vec(), false).unwrap();
        let package = Package::new(&doc, &Default::default()).unwrap();
        let hints = Guide::inspect(&package).limitations().join("");
        assert!(hints.contains("普通引脚") && !hints.contains("常量"));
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
            let mut package = Package::new(&doc, &Default::default()).unwrap();
            let hint = package.add_guide(&Guide::inspect(&package), None).unwrap();
            let guide = std::str::from_utf8(&package.entries["README.txt"]).unwrap();
            assert!(hint.contains("自定义面板"));
            assert!(guide.contains("自定义面板") && !guide.contains("图片显示器"));
            assert_eq!(package.entries["project/panel.circ"], xml.as_bytes());
        }
    }
}
