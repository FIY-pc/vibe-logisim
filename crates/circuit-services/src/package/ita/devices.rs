//! Keep the electrical terminals in the same locations as the original parts.
//! A mouse is one atomic bank, including when legacy parent wiring keeps its Pins.
use super::{Document, FILE_LIMIT, INVALID, LIMIT, Package, Result};
use crate::package::images;
use base64::{Engine, engine::general_purpose::STANDARD};
use image::ImageFormat;
use serde_json::{Map, Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    io::Cursor,
};
use vibe_circuit_document::{Component, DocumentView, button, display, mouse};

const MOUSE: &str = "请检查鼠标输入的四个引脚和坐标范围";
const PANEL: &str = "自定义面板的画面或接口不适用于原版";
const IMAGE: &str = "无法将图片嵌入原版电路";
const BUTTON: &str = "请检查按钮的外观和键位";
#[derive(Default)]
pub(super) struct Sheet {
    pub changes: BTreeMap<usize, Option<(&'static str, String)>>,
    pub legacy: Vec<([usize; 4], [String; 4])>,
    pub retained: BTreeSet<usize>,
}

struct Devices<'a> {
    package: &'a Package,
    sheet: Sheet,
    remaining: usize,
    adjusted_refresh: bool,
}
impl Devices<'_> {
    fn replace(&mut self, offset: usize, kind: &'static str, spec: &Value) -> Result<()> {
        let encoded = serde_json::to_string(spec).map_err(|_| INVALID)?;
        self.remaining = self.remaining.checked_sub(encoded.len()).ok_or(LIMIT)?;
        self.sheet.changes.insert(offset, Some((kind, encoded)));
        Ok(())
    }

    // Images were already checked when freezing the editable entry. Fetch only
    // referenced keys from it, and convert formats absent from stock Java.
    fn inline(&self, budget: &mut usize, path: &str) -> Result<String> {
        let data = self
            .package
            .entries
            .get(&format!("project/{path}"))
            .ok_or(IMAGE)?;
        let encoded;
        let png = match images::check_path(path)? {
            ImageFormat::Png => data.as_slice(),
            format => {
                let image = image::load_from_memory_with_format(data, format).map_err(|_| IMAGE)?;
                let mut out = Cursor::new(Vec::new());
                image
                    .write_to(&mut out, ImageFormat::Png)
                    .map_err(|_| IMAGE)?;
                encoded = out.into_inner();
                if encoded.len() > images::MAX_DISPLAY_IMAGE_BYTES {
                    return Err("转换后的图片超过 16 MiB".into());
                }
                &encoded
            }
        };
        *budget = budget.checked_sub(png.len().div_ceil(3) * 4).ok_or(LIMIT)?;
        Ok(STANDARD.encode(png))
    }
    fn button(&mut self, index: usize, raw: &str) -> Result<()> {
        let icon = button::icon(raw).map_err(|_| BUTTON)?;
        let mut spec: Value = serde_json::from_str(raw).map_err(|_| BUTTON)?;
        if let Some(path) = icon {
            let mut budget = self.remaining;
            spec["inlinePng"] = json!({(path.clone()):self.inline(&mut budget,&path)?});
        }
        self.replace(index, "VibeButton", &spec)
    }

    fn panel(&mut self, index: usize, part: &Component, raw: &str) -> Result<Option<String>> {
        let panel = display::Display::of(part).ok_or(PANEL)?;
        let mut spec: Value = serde_json::from_str(raw).map_err(|_| PANEL)?;
        if panel.trigger.is_some() {
            // ITA renders live. Keep the triggering input as a physical pin:
            // removing it would move subsequent connections on the board.
            spec["update"] = json!("live");
            self.adjusted_refresh = true;
        }
        for layer in spec["layers"].as_array().ok_or(PANEL)? {
            if layer["kind"] == "group" {
                for child in layer["children"].as_array().ok_or(PANEL)? {
                    check_layer(child)?;
                }
            } else {
                check_layer(layer)?;
            }
        }
        if let Some(placement) = spec.get("screen") {
            for key in ["x", "y"] {
                placement[key]
                    .as_f64()
                    .filter(|x| x.abs() <= 131070.)
                    .ok_or(PANEL)?;
            }
            placement["extent"]
                .as_f64()
                .filter(|x| *x > 0. && *x <= 65535.)
                .ok_or(PANEL)?;
        }
        let mut embedded = Map::new();
        let mut budget = self.remaining;
        for key in images::referenced_keys(&spec)? {
            let path = spec["assets"][key].as_str().ok_or(IMAGE)?;
            embedded.insert(
                key.to_string(),
                Value::String(self.inline(&mut budget, path)?),
            );
        }
        spec.as_object_mut().ok_or(PANEL)?.remove("assets");
        spec["inlinePng"] = Value::Object(embedded);
        let factory = if panel.vram.is_some() {
            "VibeVram"
        } else {
            "VibePanel"
        };
        self.replace(index, factory, &spec)?;
        Ok(spec["screenId"].as_str().map(str::to_owned))
    }
}
fn check_layer(layer: &Value) -> Result<()> {
    match layer["kind"].as_str() {
        Some("rect" | "ellipse" | "line" | "text" | "image") => Ok(()),
        _ => Err(PANEL.into()),
    }
}

impl Sheet {
    pub fn legacy_pins(&self) -> BTreeSet<String> {
        self.legacy
            .iter()
            .flat_map(|(_, pins)| pins.iter().cloned())
            .collect()
    }

    /// A loaded parent may drive only one axis, or just one copy. Converting
    /// any part of that bank would still change every instance's interface.
    pub fn keep_connected(&mut self, connected: &BTreeSet<String>) -> BTreeSet<String> {
        self.legacy.retain(|(indices, pins)| {
            if !pins.iter().any(|pin| connected.contains(pin)) {
                return true;
            }
            for &i in indices {
                self.changes.remove(&i);
                self.retained.insert(i);
            }
            false
        });
        self.legacy_pins()
    }
}

impl Devices<'_> {
    fn mouse(&mut self, bank: mouse::Device<'_>, screens: &BTreeMap<String, usize>) -> Result<()> {
        let [index, y, buttons, valid] = bank.indices;
        let mut spec: Value =
            serde_json::from_str(&bank.ports[0].attributes[mouse::KEY]).map_err(|_| MOUSE)?;
        // The JAR has its own file schema, independent of the Vibe carrier.
        spec["version"] = json!(1);
        spec["widthX"] = json!(bank.widths[0]);
        spec["widthY"] = json!(bank.widths[1]);
        if let Some(attachment) = spec.get("attachment")
            && screens.get(attachment["screenId"].as_str().ok_or(MOUSE)?) != Some(&1)
        {
            return Err("鼠标输入没有唯一对应的自定义面板".into());
        }
        if bank.ports[0].name == "Pin" {
            let locations = bank
                .ports
                .map(|p| format!("{},{}", p.location.x, p.location.y));
            self.sheet.legacy.push((bank.indices, locations));
        }
        for i in [y, buttons, valid] {
            self.sheet.changes.insert(i, None);
        }
        self.replace(index, "VibeMouse", &spec)
    }
}

pub(super) fn plan(
    package: &Package,
    doc: &Document,
    view: &DocumentView,
) -> Result<(BTreeMap<String, Sheet>, bool)> {
    let mut devices = Devices {
        package,
        sheet: Sheet::default(),
        remaining: FILE_LIMIT as usize,
        adjusted_refresh: false,
    };
    let mut sheets = BTreeMap::new();
    let snapshot = doc.snapshot();
    let libraries: BTreeMap<_, _> = view
        .libraries
        .iter()
        .map(|lib| (lib.id.as_str(), lib.descriptor.as_str()))
        .collect();
    for sheet in &view.circuits {
        // Component indices, mouse banks and display ids are local to one definition.
        let mut sources = 0;
        let mut screens = BTreeMap::new();
        for (index, part) in sheet.components.iter().enumerate() {
            let attrs = &part.attributes;
            let lib = part
                .library
                .as_ref()
                .and_then(|id| libraries.get(id.as_str()).copied());
            if display::is_placement(&part.name, part.library.as_deref(), attrs) {
                if !snapshot
                    .is_display(&sheet.name, &part.id)
                    .map_err(|_| PANEL)?
                {
                    return Err(PANEL.into());
                }
                if let Some(id) =
                    devices.panel(index, part, display::definition(attrs).ok_or(PANEL)?)?
                {
                    *screens.entry(id).or_insert(0) += 1;
                }
            } else if lib == Some("#I/O")
                && part.name == "Button"
                && let Some(raw) = attrs.get(button::KEY)
            {
                devices.button(index, raw)?;
            } else if lib == Some("#Wiring")
                && matches!(part.name.as_str(), "Pin" | "Constant")
                && attrs.contains_key(mouse::KEY)
            {
                sources += 1;
            }
        }
        let banks = mouse::banks(
            &sheet.components,
            |id| libraries.get(id) == Some(&"#Wiring"),
            true,
        );
        if sources != banks.len() * 4 {
            return Err(MOUSE.into());
        }
        for bank in banks {
            devices.mouse(bank, &screens)?;
        }
        if !devices.sheet.changes.is_empty() {
            sheets.insert(sheet.name.clone(), std::mem::take(&mut devices.sheet));
        }
    }
    if sheets.is_empty() {
        return Err(INVALID.into());
    }
    Ok((sheets, devices.adjusted_refresh))
}
