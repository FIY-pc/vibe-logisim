//! Keep the passive receiver and its occurrence in a single document edit.
//! Pin offsets must agree with displaySymbol. Screen placement is per instance.
use super::*;
use crate::display::{Display, KEY, LEGACY_KEY, attribute, definition, duplicate, is_placement};

fn carrier(display: &Display, wiring: &str) -> Element {
    let name = display.carrier();
    let mut appearance = Element::new("appear").child(
        Element::new("rect")
            .attr("fill", "none")
            .attr("stroke", "#000000")
            .attr("x", "100")
            .attr("y", "40")
            .attr("width", "220")
            .attr(
                "height",
                (60 + 20 * display.widths.len()).max(130).to_string(),
            ),
    );
    let mut pins = Vec::new();
    for (i, width) in display.widths.iter().enumerate() {
        let point = format!("140,{}", 80 + i * 40);
        appearance = appearance.child(
            Element::new("circ-port")
                .attr("height", "8")
                .attr("width", "8")
                .attr("pin", &point)
                .attr("x", "96")
                .attr("y", (96 + i * 20).to_string()),
        );
        pins.push(
            Element::new("comp")
                .attr("lib", wiring)
                .attr("loc", format!("({point})"))
                .attr("name", "Pin")
                .child(property("label", &format!("D{i}")))
                .child(property("output", "false"))
                .child(property("width", &width.to_string())),
        );
    }
    let anchor = Element::new("circ-anchor")
        .attr("facing", "east")
        .attr("height", "6")
        .attr("width", "6")
        .attr("x", "97")
        .attr("y", "97");
    let circuit = Element::new("circuit")
        .attr("name", &name)
        .child(property("circuit", &name))
        .child(appearance.child(anchor));
    pins.into_iter().fold(circuit, Element::child)
}

// An arbitrary circuit named like a display (including a pinless one)
// remains an ordinary user circuit. Compare the appearance and every pin.
pub(crate) fn is_carrier(tree: &Tree, node: usize) -> bool {
    let name = tree.get(node, "name");
    let Some(suffix) = name.strip_prefix("VibeDisplay_") else {
        return false;
    };
    let mut widths = Vec::new();
    if suffix != "0" {
        for s in suffix.split('_') {
            let Ok(n @ 1..=32) = s.parse::<u8>() else {
                return false;
            };
            if widths.len() >= 64 {
                return false;
            }
            widths.push(n);
        }
    }
    let Ok(Some(wiring)) = builtin_id(tree, "#Wiring") else {
        return false;
    };
    let display = Display {
        vram: None,
        widths,
        trigger: None,
    };
    carrier(&display, &wiring).matches(tree, node)
}

/// A hand-drawn receiver can expose the exact same passive interface. Prove
/// the pin-to-port mapping, while leaving its artwork and pin locations alone.
/// This does not grant permission to hide, reuse, retire or replace it.
pub(crate) fn passive_receiver(tree: &Tree, node: usize, display: &Display) -> Option<()> {
    let count = display.widths.len();
    if count == 0
        || tree.get(node, "name") != display.carrier()
        || tree
            .children(node)
            .iter()
            .any(|&n| !matches!(tree.tag(n), "a" | "appear" | "comp"))
    {
        return None;
    }
    let wiring = builtin_id(tree, "#Wiring").ok()??;
    let mut pins = std::collections::HashMap::new();
    for part in tree.named(node, "comp") {
        if tree.get(part, "name") != "Pin" || tree.get(part, "lib") != wiring {
            return None;
        }
        let mut attrs = BTreeMap::new();
        for field in tree.named(part, "a") {
            if attrs
                .insert(tree.get(field, "name"), tree.property(field))
                .is_some()
            {
                return None;
            }
        }
        if attrs.get("output").is_some_and(|v| v != "false")
            || attrs.contains_key(crate::mouse::KEY)
        {
            return None;
        }
        let label = attrs.get("label")?;
        let index = label.strip_prefix('D')?.parse::<usize>().ok()?;
        let width = attrs.get("width").map_or("1", String::as_str);
        let point = Point::parse(&tree.get(part, "loc")).ok()?;
        if label != &format!("D{index}")
            || width != display.widths.get(index)?.to_string()
            || pins.insert(point, index).is_some()
        {
            return None;
        }
    }
    let [appearance] = tree.named(node, "appear").collect::<Vec<_>>()[..] else {
        return None;
    };
    let [anchor] = tree.named(appearance, "circ-anchor").collect::<Vec<_>>()[..] else {
        return None;
    };
    if tree.get(anchor, "facing") != "east" || pins.len() != count {
        return None;
    }
    // Doubled centers avoid rounding when an appearance uses odd dimensions.
    let center = |node, axis, extent| {
        let pos = tree.get(node, axis).parse::<i32>().ok()?;
        let size = tree.get(node, extent).parse::<u16>().ok()?;
        (size > 0).then_some(i64::from(pos) * 2 + i64::from(size))
    };
    let x = center(anchor, "x", "width")?;
    let y = center(anchor, "y", "height")?;
    let mut seen = HashSet::new();
    for port in tree.named(appearance, "circ-port") {
        let point = Point::parse(&tree.get(port, "pin")).ok()?;
        let index = pins.remove(&point)?;
        if !seen.insert(index)
            || center(port, "x", "width")? != x
            || center(port, "y", "height")? != y + 40 * index as i64
        {
            return None;
        }
    }
    pins.is_empty().then_some(())
}

fn ensure(tree: &Tree, display: &Display, out: &mut Splices<'_>) -> Result<()> {
    let name = display.carrier();
    let wiring =
        builtin_id(tree, "#Wiring")?.unwrap_or_else(|| insert_library(tree, "#Wiring", out));
    let expected = carrier(display, &wiring);
    if let Ok(existing) = find(tree, &name) {
        if !expected.matches(tree, existing) {
            return Err(Error::InvalidCommand(format!(
                "同名电路 {name} 与{}端口不一致，请先将该电路改名",
                display.label()
            )));
        }
    } else {
        out.append(tree.root(), &[expected]);
    }
    Ok(())
}

fn drawing(values: &BTreeMap<String, String>) -> Result<&str> {
    if values.contains_key(KEY) && values.contains_key(LEGACY_KEY) {
        return Err(Error::InvalidCommand(duplicate()));
    }
    definition(values)
        .filter(|_| values.len() == 1)
        .ok_or_else(|| Error::InvalidCommand("请单独修改自定义面板画面".into()))
}

pub(super) fn place(
    tree: &Tree,
    node: usize,
    name: &str,
    library: Option<&str>,
    location: Point,
    attributes: &mut BTreeMap<String, String>,
    out: &mut Splices<'_>,
) -> Result<()> {
    if !is_placement(name, library, attributes) {
        return Ok(());
    }
    let display = Display::parse(drawing(attributes)?)?;
    if let Some(raw) = attributes.remove(LEGACY_KEY) {
        attributes.insert(KEY.into(), raw);
    }
    if display.carrier() != name || tree.get(node, "name") == name {
        return Err(Error::InvalidCommand(format!(
            "{}的端口定义不匹配",
            display.label()
        )));
    }
    if location.x % 10 != 0 || location.y % 10 != 0 {
        return Err(Error::InvalidCommand(format!(
            "请把{}放在网格上",
            display.label()
        )));
    }
    if location.x.checked_add(220).is_none()
        || location.y.checked_sub(60).is_none()
        || location
            .y
            .checked_add(20 * display.widths.len() as i32 + 70)
            .is_none()
    {
        return Err(Error::InvalidCommand("自定义面板坐标越界".into()));
    }
    if tree.named(node, "comp").any(|c| {
        tree.get(c, "loc") == location.xml()
            && (tree.get(c, "name") == name || attribute(tree, c).is_ok_and(|a| a.is_some()))
    }) {
        return Err(Error::InvalidCommand("此位置已有自定义面板".into()));
    }
    ensure(tree, &display, out)
}

pub(super) fn update(
    sheet: &Sheet,
    c: &Comp,
    values: &BTreeMap<String, String>,
    out: &mut Splices<'_>,
) -> Result<()> {
    let tree = sheet.tree;
    let Some(attr) = attribute(tree, c.node)? else {
        return Err(Error::InvalidCommand("请选择自定义面板修改画面".into()));
    };
    let raw = drawing(values)?;
    let display = Display::parse(raw)?;
    let name = display.carrier();
    if tree.get(sheet.node, "name") == name {
        return Err(Error::InvalidCommand("请选择自定义面板修改画面".into()));
    }
    // A preset can change the width of a connected address or data bus.
    // Apply the same safeguard to SDK edits as to inspector changes.
    if display.vram.is_some()
        && let Ok(old) = Display::parse(&tree.property(attr))
        && old.vram.is_some()
    {
        for (index, port) in ["Addr", "Data"].iter().enumerate() {
            let (from, to) = (old.widths[index], display.widths[index]);
            if from == to {
                continue;
            }
            let at = c.location.translated(Point {
                x: 0,
                y: index as i32 * 20,
            })?;
            if sheet.wires.iter().any(|line| line.segment.touches(at))
                || sheet
                    .comps
                    .iter()
                    .any(|p| p.node != c.node && p.location == at)
            {
                return Err(Error::InvalidCommand(format!(
                    "{port} 已接线。要从 {from} 位改为 {to} 位，请先断开这一路。"
                )));
            }
        }
    }
    let receiver = find(tree, &c.name)?;
    if is_carrier(tree, receiver) {
        ensure(tree, &display, out)?;
    } else if c.name != name
        || passive_receiver(tree, receiver, &display).is_none()
        || !Display::parse(&tree.property(attr))
            .is_ok_and(|previous| previous.widths == display.widths)
    {
        return Err(Error::InvalidCommand(
            "自定义面板的接收电路已被改动，请检查原有接线".into(),
        ));
    }
    if tree.property(attr) != raw {
        out.replace(attr, &property(KEY, raw));
    }
    if c.name != name {
        out.set(c.node, "name", &name);
        retire(tree, &[c.node], out);
    }
    Ok(())
}

// Only retire an unchanged, generated pinout whose last use disappeared.
// A hand-edited circuit or an ordinary occurrence must survive.
pub(super) fn retire(tree: &Tree, removed: &[usize], out: &mut Splices<'_>) {
    let mut seen = HashSet::new();
    for &node in removed {
        let name = tree.get(node, "name");
        let Ok(Some(raw)) = attribute(tree, node) else {
            continue;
        };
        let Ok(display) = Display::parse(&tree.property(raw)) else {
            continue;
        };

        let Ok(existing) = find(tree, &name) else {
            continue;
        };
        if display.carrier() != name
            || !seen.insert(name.clone())
            || !is_carrier(tree, existing)
            || tree.source(existing).contains("<!--")
            || tree
                .named(tree.root(), "main")
                .any(|m| tree.get(m, "name") == name)
            || tree
                .named(tree.root(), "circuit")
                .flat_map(|n| tree.named(n, "comp"))
                .any(|p| {
                    tree.attr(p, "lib").is_none()
                        && tree.get(p, "name") == name
                        && !removed.contains(&p)
                })
        {
            continue;
        }
        out.remove(existing);
    }
}

pub(crate) fn current(tree: &Tree, circuit: &str, id: &str) -> Result<Option<usize>> {
    let sheet = Sheet::new(tree, find(tree, circuit)?)?;
    let Some((node, _)) = sheet.components().find(|(_, key)| *key == id) else {
        return Ok(None);
    };
    attribute(tree, node)
}

// Describe the edit in the existing document history. The title is advisory:
// an unrecognised drawing is still editable with the usual electrical checks.
pub(crate) fn change_title(tree: &Tree, attr: usize, raw: &str) -> Option<String> {
    use serde_json::Value;

    fn label(layer: &Value) -> String {
        if let Some(name) = layer["name"].as_str().filter(|s| !s.is_empty()) {
            return name.chars().filter(|c| !c.is_control()).take(24).collect();
        }
        match layer["kind"].as_str() {
            Some("text") => "文字",
            Some("image") => "图片",
            Some("rect") => "矩形",
            Some("ellipse") => "椭圆",
            Some("line") => "线段",
            Some("group") => "组合",
            _ => "图层",
        }
        .into()
    }

    let before: Value = serde_json::from_str(&tree.property(attr)).ok()?;
    let after: Value = serde_json::from_str(raw).ok()?;
    if before["size"] != after["size"] {
        return Some(format!(
            "分辨率 {} × {}",
            after["size"][0].as_u64()?,
            after["size"][1].as_u64()?
        ));
    }
    if before["inputs"] != after["inputs"] {
        return Some("修改输入".into());
    }
    if before["update"] != after["update"] {
        return Some("修改更新条件".into());
    }
    if before["screen"] != after["screen"] {
        return Some("调整屏幕".into());
    }
    let old = before["layers"].as_array()?;
    let new = after["layers"].as_array()?;
    let prefix = old.iter().zip(new).take_while(|(a, b)| a == b).count();
    let (old, new) = (&old[prefix..], &new[prefix..]);
    if let Some((added, rest)) = new.split_first()
        && rest == old
    {
        return Some(format!("添加{}", label(added)));
    }
    if let Some((removed, rest)) = old.split_first()
        && rest == new
    {
        return Some(format!("删除{}", label(removed)));
    }
    let (a, b) = (old.first()?, new.first()?);
    if old[1..] != new[1..] || a["id"] != b["id"] {
        return Some("调整图层".into());
    }
    let name = label(b);
    for (key, axis) in [("x", "X"), ("y", "Y"), ("width", "宽"), ("height", "高")] {
        if a[key] != b[key]
            && let (Some(before), Some(after)) = (a[key].as_number(), b[key].as_number())
        {
            return Some(format!("{name} {axis} {before} → {after}"));
        }
    }
    Some(format!("修改{name}"))
}
