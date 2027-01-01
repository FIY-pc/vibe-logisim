//! Replacing a legacy mouse can remove four real input Pins. In a child those are
//! also terminals of *every* placement, even on sheets other than main.
//! Ask 2.16 for the actual rotated, pin-keyed positions, then re-read the
//! proposed interface. Never load a project JAR to perform this check.
use super::{Document, Draft, Element, Result, XMLNode, attr, elements, encode_xml, xml};
use std::collections::{BTreeMap, BTreeSet};
use vibe_circuit_document::{Circuit, Revision, symbol};
use vibe_logisim_runtime::{Launcher, Native, routing};

type Pins = BTreeSet<String>;
type Placement = (String, i32, i32);
type Instances<'a> = BTreeMap<Placement, &'a Circuit>;
type Bindings = BTreeMap<Placement, BTreeMap<String, (i32, i32)>>;

fn unknown(name: &str) -> String {
    format!("无法确认「{name}」的鼠标输入与其他引脚能安全分离")
}

fn remove_ports(appearance: &mut Element, pins: &Pins) {
    appearance.children.retain(|node| {
        !node
            .as_element()
            .is_some_and(|e| e.name == "circ-port" && pins.contains(attr(e, "pin")))
    });
}

fn circuits(root: &mut Element) -> impl Iterator<Item = &mut Element> {
    root.children
        .iter_mut()
        .filter_map(XMLNode::as_mut_element)
        .filter(|s| s.name == "circuit")
}

// Omit external definitions even when the source includes an unrelated library.
// An opaque component in a parent could touch a mouse port without a wire.
fn geometry(draft: &Draft, parents: &BTreeSet<String>) -> Result<Element> {
    let mut root = draft.root.clone();
    let external: BTreeSet<_> = draft
        .view
        .libraries
        .iter()
        .filter(|lib| !lib.descriptor.starts_with('#'))
        .map(|lib| lib.id.as_str())
        .collect();
    root.children.retain(|n| {
        n.as_element().is_some_and(|e| match e.name.as_str() {
            "lib" => attr(e, "desc").starts_with('#'),
            "main" | "circuit" => true,
            _ => false,
        })
    });
    for sheet in circuits(&mut root) {
        let parent = attr(sheet, "name").to_owned();
        let opaque = |part: &Element| part.name == "comp" && external.contains(attr(part, "lib"));
        if parents.contains(&parent) && elements(sheet, "comp").any(opaque) {
            return Err(format!(
                "「{parent}」中有外部库元件，无法核对它与鼠标输入的接线"
            ));
        }
        sheet
            .children
            .retain(|node| !node.as_element().is_some_and(opaque));
    }
    Ok(root)
}

fn revision(root: &Element) -> Result<Revision> {
    let doc = Document::from_bytes(
        "ports.circ".into(),
        None,
        encode_xml(root).map_err(|e| e.to_string())?,
        false,
    )
    .map_err(|e| e.to_string())?;
    if doc
        .library_descriptors()
        .iter()
        .any(|d| !d.starts_with('#'))
    {
        return Err("无法在不加载外部库的情况下检查鼠标输入".into());
    }
    Ok(doc.snapshot())
}

async fn inspect(
    native: &mut Native,
    revision: &Revision,
    name: &str,
    instances: &Instances<'_>,
    candidates: &Pins,
) -> Result<(Element, Bindings, Pins)> {
    let invalid = || unknown(name);
    let model = native
        .interface(revision, name)
        .await
        .map_err(|_| invalid())?;
    let symbol = symbol::read(&model).map_err(|_| invalid())?;
    let shape = model.get_child("symbol").ok_or_else(invalid)?;
    let appearance = shape.get_child("appear").ok_or_else(invalid)?.clone();
    let ids: BTreeSet<_> = symbol.draft.ports.iter().map(|p| &p.id).collect();
    if ids.len() != symbol.draft.ports.len() || candidates.iter().any(|pin| !ids.contains(pin)) {
        return Err(invalid());
    }
    let mut bindings = BTreeMap::new();
    let mut connected = Pins::new();
    for (placed, raw) in symbol.uses.iter().zip(elements(shape, "use")) {
        let key = (placed.circuit.clone(), placed.x, placed.y);
        let parent = instances.get(&key).ok_or_else(invalid)?;
        if placed.ports.len() != ids.len() || ids.iter().any(|pin| !placed.ports.contains_key(*pin))
        {
            return Err(invalid());
        }
        let mut retained = BTreeMap::new();
        for (id, port) in &placed.ports {
            let location = (port.x, port.y);
            if candidates.contains(id) {
                let end = elements(raw, "port")
                    .find(|p| attr(p, "pin") == id)
                    .ok_or_else(invalid)?;
                if attr(end, "connected")
                    .parse::<bool>()
                    .map_err(|_| invalid())?
                    || parent.wires.iter().any(|w| {
                        routing::on(location, routing::point(w.from), routing::point(w.to))
                    })
                {
                    connected.insert(id.clone());
                }
            }
            retained.insert(id.clone(), location);
        }
        if bindings.insert(key, retained).is_some() {
            return Err(invalid());
        }
    }
    if bindings.len() != instances.len() {
        return Err(invalid());
    }
    Ok((appearance, bindings, connected))
}

// Preserve custom shapes verbatim. For a default symbol, materialize
// the old outline and anchor before taking away the four mouse terminals.
fn adapt(sheet: &mut Element, original: &Element, pins: &Pins) {
    if let Some(custom) = sheet.get_mut_child("appear") {
        remove_ports(custom, pins);
        return;
    }
    let mut appearance = original.clone();
    remove_ports(&mut appearance, pins);
    sheet.children.retain(|n| {
        !n.as_element()
            .is_some_and(|e| e.name == "a" && attr(e, "name") == "appearance")
    });
    sheet.children.insert(0, XMLNode::Element(appearance));
    sheet.children.insert(
        0,
        XMLNode::Element(xml(
            "a",
            &[("name", "appearance".into()), ("val", "custom".into())],
            vec![],
        )),
    );
}

pub(super) async fn preserve(draft: &mut Draft, launcher: &Launcher) -> Result<()> {
    let mut targets: BTreeMap<&str, Instances> = BTreeMap::new();
    let mut parents = BTreeSet::new();
    for parent in &draft.view.circuits {
        for part in &parent.components {
            if part.library.is_none()
                && draft
                    .sheets
                    .get(&part.name)
                    .is_some_and(|plan| !plan.legacy.is_empty())
            {
                let key = (parent.name.clone(), part.location.x, part.location.y);
                if targets
                    .entry(&part.name)
                    .or_default()
                    .insert(key, parent)
                    .is_some()
                {
                    return Err(unknown(&part.name));
                }
                parents.insert(parent.name.clone());
            }
        }
    }
    // An independent board has no parent wiring. Its saved artwork must
    // still not retain a reference to a pin that will cease to exist.
    for sheet in circuits(&mut draft.root) {
        let name = attr(sheet, "name");
        if !targets.contains_key(name)
            && let Some(plan) = draft.sheets.get(name)
            && !plan.legacy.is_empty()
            && let Some(appearance) = sheet.get_mut_child("appear")
        {
            remove_ports(appearance, &plan.legacy_pins());
        }
    }
    if targets.is_empty() {
        return Ok(());
    }
    let mut raw = geometry(draft, &parents)?;
    let before = revision(&raw)?;
    let mut native = launcher.peripheral_reader()?;
    let mut expected = BTreeMap::new();
    for (&name, instances) in &targets {
        let plan = draft.sheets.get_mut(name).ok_or_else(|| unknown(name))?;
        let (appearance, mut bindings, connected) =
            inspect(&mut native, &before, name, instances, &plan.legacy_pins()).await?;
        let pins = plan.keep_connected(&connected);
        if pins.is_empty() {
            continue;
        }
        for ports in bindings.values_mut() {
            ports.retain(|pin, _| !pins.contains(pin));
        }
        for root in [&mut raw, &mut draft.root] {
            let sheet = circuits(root)
                .find(|s| attr(s, "name") == name)
                .ok_or_else(|| unknown(name))?;
            adapt(sheet, &appearance, &pins);
        }
        let sheet = circuits(&mut raw)
            .find(|s| attr(s, "name") == name)
            .ok_or_else(|| unknown(name))?;
        sheet.children.retain(|node| {
            !node.as_element().is_some_and(|e| {
                e.name == "comp"
                    && attr(e, "name") == "Pin"
                    && pins.contains(attr(e, "loc").trim_matches(['(', ')']))
            })
        });
        expected.insert(name, bindings);
    }
    let after = revision(&raw)?;
    for (name, original) in expected {
        let (_, current, _) =
            inspect(&mut native, &after, name, &targets[name], &Pins::new()).await?;
        if current != original {
            return Err(format!("转换「{name}」的鼠标输入会改变其他引脚的位置"));
        }
    }
    Ok(())
}
