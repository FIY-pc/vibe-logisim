//! Bind labels to the actual one-bit nets of this revision. A tunnel and an
//! input pin with the same name are one choice only if Logisim agrees.
use super::{
    LogicDraft, invalid,
    spec::{check_name, valid_name},
};
use crate::{
    Result,
    documents::interfaces::routing::{self, Scene, on, point},
};
use serde::Serialize;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use vibe_circuit_document::{Document, Edit, Point};

#[derive(Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct LogicRead {
    pub blank: bool,
    pub feedback: bool,
    pub inputs: Vec<String>,
    pub signals: Vec<String>,
    pub outputs: Vec<String>,
    pub connected: Vec<String>,
    pub comparable: Vec<String>,
    pub parents: Vec<String>,
}

#[derive(Clone)]
pub(super) struct Terminal {
    pub id: String,
    pub at: Point,
    pub facing: String,
    pub net: String,
}
pub(super) struct Board {
    pub read: LogicRead,
    pub scene: Scene,
    pub pins: BTreeMap<String, Terminal>,
    pub tunnels: BTreeMap<String, Terminal>,
    obscured: BTreeMap<String, Point>,
    pub gates: Option<String>,
    pub packages: super::feedback::Packages,
    pub wiring: String,
}

pub(super) fn attr<'a>(component: &'a Value, key: &str) -> Option<&'a str> {
    component["attributes"]
        .as_array()?
        .iter()
        .find(|a| a["name"] == key)?["standard"]
        .as_str()
}
pub(super) fn scene(doc: &Document, circuit: &str, obs: &Value) -> Result<Scene> {
    let focus = &obs["focus"];
    if !focus["widthIncompatibilities"]
        .as_array()
        .is_some_and(Vec::is_empty)
    {
        return Err(invalid("请先解决当前页的位宽冲突，再生成逻辑。"));
    }
    let scene = Scene::read(obs)?;
    let sheet = doc
        .circuit_view(circuit)?
        .ok_or_else(|| invalid("找不到目标电路。"))?;
    let ids: BTreeMap<_, _> = sheet.components.iter().map(|c| (&c.id, c)).collect();
    if scene.components.len() != sheet.components.len()
        || scene.components.iter().any(|p| {
            !ids.get(&p.id)
                .is_some_and(|c| c.name == p.factory && c.location == p.location)
        })
    {
        return Err(invalid(
            "加载的元件与当前文件不符，无法保证原电路完整。请检查版本和元件库。",
        ));
    }
    Ok(scene)
}

// Some labels that Logisim treats as different nets have identical
// drawings. Compare a display-only key, never use it for electrical joins.
pub(super) fn visible_name(name: &str) -> Option<String> {
    let plain: String = name
        .chars()
        .filter(|c| {
            !matches!(c,
                '\u{00ad}' | '\u{034f}' | '\u{061c}' | '\u{180e}' |
                '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' |
                '\u{2060}'..='\u{206f}' | '\u{fe00}'..='\u{fe0f}' | '\u{feff}'
            )
        })
        .collect();
    let trimmed = plain.trim();
    (trimmed != name && valid_name(trimmed)).then(|| trimmed.to_owned())
}

impl Board {
    pub fn read(
        doc: &Document,
        circuit: &str,
        obs: &Value,
        allowed: Option<&BTreeSet<&str>>,
    ) -> Result<Self> {
        if obs["project"]["loaderMessages"]
            .as_array()
            .is_some_and(|reports| !reports.is_empty())
        {
            return Err(invalid("原生加载器报告了问题，请先核对工程格式和元件库。"));
        }
        let scene = scene(doc, circuit, obs)?;
        let view = doc.view()?;
        let library = |desc: &str| -> Result<Option<String>> {
            let mut libs = view.libraries.iter().filter(|l| l.descriptor == desc);
            let Some(lib) = libs.next() else {
                return Ok(None);
            };
            if libs.next().is_some()
                || view.libraries.iter().filter(|l| l.id == lib.id).count() != 1
            {
                return Err(invalid(format!("无法唯一确定 {desc} 元件库。")));
            }
            Ok(Some(lib.id.clone()))
        };
        let wiring = library("#Wiring")?
            .ok_or_else(|| invalid("请先在元件面板中添加线路元件库（Wiring）。"))?;
        let gates = library("#Gates")?;
        let declared: BTreeMap<_, _> = view
            .circuits
            .iter()
            .filter(|page| page.name == circuit)
            .flat_map(|page| &page.components)
            .map(|c| (&c.id, c.library.as_deref()))
            .collect();
        let mut packages = super::feedback::Packages::new();
        let blank = scene.components.is_empty() && scene.wires.is_empty();
        let parents = if allowed.is_none() {
            super::parents::collect(&view, obs, circuit)?
        } else {
            Vec::new()
        };
        if blank && !parents.is_empty() {
            return Err(invalid(
                "其他电路正在使用这张空白页。请先通过“封装与接口”建立引脚，再补接输出。",
            ));
        }
        let mut read = LogicRead {
            blank,
            feedback: false,
            inputs: Vec::new(),
            signals: Vec::new(),
            outputs: Vec::new(),
            connected: Vec::new(),
            comparable: Vec::new(),
            parents,
        };
        let mut pins = BTreeMap::new();
        let mut tunnels = BTreeMap::new();
        let mut wide_tunnels = BTreeSet::new();
        let mut obscured = BTreeMap::new();
        let mut drivers = BTreeMap::new();
        let mut contacts = BTreeMap::new();
        for c in &scene.components {
            for e in &c.ends {
                for bit in &e.bits {
                    if let Some(net) = bit.net.as_deref() {
                        *contacts.entry(net).or_insert(0usize) += 1;
                        if e.direction.as_deref() == Some("output") {
                            *drivers.entry(net).or_insert(0usize) += 1;
                        }
                    }
                }
            }
        }
        let mut parts: Vec<_> = scene
            .components
            .iter()
            .zip(
                obs["focus"]["components"]
                    .as_array()
                    .ok_or_else(|| invalid("缺少原生元件信息。"))?,
            )
            .collect();
        parts.sort_by_key(|(c, _)| (c.location.y, c.location.x));
        for (c, data) in parts {
            let origin = data["factoryProvenance"].as_str();
            // A file library can share the name of a built-in library.
            // Require the actual file reference as well as the runtime origin.
            if let Some(name) = origin.and_then(|o| o.strip_prefix("library:"))
                && !matches!(
                    (declared.get(&c.id).copied().flatten(), library(&format!("#{name}"))?),
                    (Some(id), Some(expected)) if id == expected
                )
            {
                return Err(invalid(format!(
                    "「{}」的来源不是对应的内置库，请核对元件库。",
                    c.factory
                )));
            }
            match (origin, c.factory.as_str()) {
                (Some(origin), name)
                    if origin.strip_prefix("project-circuit:") == Some(name)
                        && allowed.is_some_and(|set| set.contains(name)) =>
                {
                    // The caller must never silently acquire a second driver,
                    // even if both happen to agree on the tested assignments.
                    for end in &c.ends {
                        match end.direction.as_deref() {
                            Some("input") => continue,
                            Some("output")
                                if !end.bits.is_empty()
                                    && end.bits.iter().all(|b| {
                                        b.net.as_deref().is_some_and(|n| drivers.get(n) == Some(&1))
                                    }) => {}
                            _ => {
                                return Err(invalid(format!(
                                    "子电路「{name}」在 ({}, {}) 的端口无法确认只有一个驱动，请先检查接线。",
                                    end.location.x, end.location.y
                                )));
                            }
                        }
                    }
                    continue;
                }
                (Some("library:TTL"), "7402") => {
                    return Err(invalid(
                        "7402 的输出脚在 2.15 与 2.16 中位置不同。请在交付版本检查接线，或改用普通或非门后再核对。",
                    ));
                }
                (Some("library:TTL"), name) => {
                    let size = super::feedback::package(&c.ends, name, data["factoryClass"].as_str())
                        .ok_or_else(|| invalid(format!("暂不支持核对 TTL「{name}」。可用基础门芯片有 7400、7404、7408、7432、7486、747266。")))?;
                    packages.insert(c.id.clone(), size);
                    continue;
                }
                (Some("library:Wiring"), "Pin" | "Tunnel") => {}
                (
                    Some("library:Wiring"),
                    "Constant" | "Power" | "Ground" | "Splitter" | "Probe" | "Bit Extender",
                )
                | (Some("library:Gates" | "library:Plexers" | "library:Arithmetic"), _)
                | (Some("library:Base"), "Text") => continue,
                _ => {
                    return Err(invalid(format!(
                        "当前页含有「{}」。生成仅支持基本组合逻辑页，请在单独的组合电路中操作。",
                        c.factory
                    )));
                }
            }
            let pin = c.factory == "Pin";
            let name = attr(data, "label").unwrap_or_default().to_string();
            if name.trim().is_empty() {
                if pin {
                    return Err(invalid(format!(
                        "请先给 ({}, {}) 的引脚命名。",
                        c.location.x, c.location.y
                    )));
                }
                continue;
            }
            if let Some(key) = visible_name(&name) {
                obscured.entry(key).or_insert(c.location);
            }
            let end = c
                .ends
                .first()
                .ok_or_else(|| invalid("未读取到元件端口。"))?;
            if end.width != Some(1) || end.bits.len() != 1 || end.bits[0].net.is_none() {
                if pin {
                    return Err(invalid(format!("「{name}」需要是位宽为 1 的引脚。")));
                }
                wide_tunnels.insert(name);
                continue;
            }
            let net = end.bits[0].net.clone().unwrap();
            let terminal = Terminal {
                id: c.id.clone(),
                at: end.location,
                facing: attr(data, "facing").unwrap_or_default().into(),
                net: net.clone(),
            };
            if pin {
                if pins.insert(name.clone(), terminal).is_some() {
                    return Err(invalid(format!(
                        "多个引脚都叫「{name}」。请选中其中一个，在属性中修改标签。"
                    )));
                }
                if end.direction.as_deref() == Some("output") {
                    if drivers.get(net.as_str()) != Some(&1) {
                        return Err(invalid(format!(
                            "输入「{name}」并非唯一驱动，请先检查接线。"
                        )));
                    }
                    read.inputs.push(name);
                } else if contacts.get(net.as_str()) == Some(&1)
                    && !scene
                        .wires
                        .iter()
                        .any(|w| on(point(end.location), point(w.from), point(w.to)))
                {
                    read.outputs.push(name);
                } else {
                    read.connected.push(name);
                }
            } else if let Some(peer) = tunnels.insert(name.clone(), terminal)
                && peer.net != net
            {
                return Err(invalid(format!(
                    "同名隧道「{name}」分属不同信号，请检查位宽和接线。"
                )));
            }
        }
        if read.inputs.len() > 10 || pins.len() > 64 || scene.components.len() > 1500 {
            return Err(invalid(
                "逐行验证支持最多 10 个单比特输入、64 个引脚和 1500 个元件。请选较小的组合模块。",
            ));
        }
        read.feedback = super::feedback::possible(&scene, &packages);
        // These labels can be inserted into an expression or a delimited
        // table header. Never offer a label that parses as other terminals.
        if allowed.is_none() {
            for name in read.inputs.iter().chain(&read.outputs) {
                check_name(name)?;
            }
        }
        for name in wide_tunnels {
            if pins.contains_key(&name) || tunnels.contains_key(&name) {
                return Err(invalid(format!(
                    "同名隧道「{name}」的位宽不匹配。请先改名或检查连接。"
                )));
            }
        }
        for (name, tunnel) in &tunnels {
            if let Some(pin) = pins.get(name) {
                if pin.net != tunnel.net {
                    return Err(invalid(format!(
                        "引脚和隧道「{name}」不在同一个网络，请先改名或检查连接。"
                    )));
                }
                if read.inputs.contains(name) {
                    continue;
                }
            }
            if valid_name(name) && drivers.get(tunnel.net.as_str()) == Some(&1) {
                read.signals.push(name.clone());
            }
        }
        // A direct output and a tunnel naming that same output represent
        // the same logical source. Its availability must not depend on
        // whether an earlier placement needed a tunnel to reach the pin.
        for name in &read.connected {
            if !tunnels.contains_key(name)
                && valid_name(name)
                && drivers.get(pins[name].net.as_str()) == Some(&1)
            {
                read.signals.push(name.clone());
            }
        }
        read.comparable = read
            .connected
            .iter()
            .chain(&read.outputs)
            .filter(|n| valid_name(n))
            .cloned()
            .collect();
        Ok(Self {
            read,
            scene,
            pins,
            tunnels,
            obscured,
            packages,
            gates,
            wiring,
        })
    }
    /// Only a new tunnel with an ambiguous label requires a rename.
    /// Checking the original circuit or editing another net is still safe.
    pub fn check_labels(&self, edits: &[Edit]) -> Result<()> {
        for edit in edits {
            if let Edit::Place {
                name, attributes, ..
            } = edit
                && name == "Tunnel"
                && let Some(label) = attributes.get("label")
                && let Some(at) = self.obscured.get(label)
            {
                return Err(invalid(format!(
                    "({},{}) 的旧标签含空白或不可见字符，和新增隧道「{label}」看起来相同。请先确认这两条信号并改名。",
                    at.x, at.y
                )));
            }
        }
        Ok(())
    }

    pub fn check_inputs(&self, draft: &LogicDraft) -> Result<()> {
        for name in &draft.inputs {
            if !self.read.inputs.contains(name) && !self.read.signals.contains(name) {
                return Err(invalid(format!(
                    "「{name}」不是可用的输入或已有信号。请选用输入引脚、单驱动隧道或已接通的输出。"
                ))
                .with_context(serde_json::json!({"logic":{"input":name}})));
            }
        }
        Ok(())
    }
    pub fn check(&self, draft: &LogicDraft) -> Result<()> {
        if self.read.blank {
            return Ok(());
        }
        self.check_inputs(draft)?;
        let mut targets = BTreeSet::new();
        for out in &draft.outputs {
            if self.read.connected.contains(&out.name) {
                return Err(invalid(format!(
                    "输出「{}」已有连接。生成只能补接空引脚。要验证原有逻辑，请选择“核对已有”。",
                    out.name
                ))
                .with_context(serde_json::json!({"logic":{"output":out.name}})));
            }
            if !self.read.outputs.contains(&out.name) {
                return Err(invalid(format!(
                    "未找到空输出「{}」。请先放置同名输出引脚，或选择列表中的名称。",
                    out.name
                ))
                .with_context(serde_json::json!({"logic":{"output":out.name}})));
            }
            targets.insert((self.pins[&out.name].id.clone(), 0));
        }
        routing::assert_isolated(&self.scene, &targets)
    }
}
