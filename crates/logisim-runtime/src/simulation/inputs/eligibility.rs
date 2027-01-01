//! Cheap limits before the original editor loads an extra copy for
//! verification. Count actual occurrences, including repeated instances.
use super::{MAX_BYTES, protocol};
use std::collections::{BTreeMap, HashMap};
use vibe_circuit_document::Circuit;
use xmltree::Element;

const PARTS: usize = 4096;
const WIRES: usize = 8192;

pub(super) fn candidate(root: &Circuit) -> bool {
    supported(root, true)
}

fn supported(sheet: &Circuit, root: bool) -> bool {
    if sheet.components.len() > PARTS || sheet.wires.len() > WIRES {
        return false;
    }
    let mut input = false;
    for c in &sheet.components {
        if c.library.is_none() {
            // Cached input pictures have no per-instance reception history.
            // Only the definitions reachable from this root matter.
            if vibe_circuit_document::display::Display::of(c).is_some() {
                return false;
            }
            continue;
        }
        match c.name.as_str() {
            "Clock" if root => input = true,
            "Constant" if c.attributes.contains_key(vibe_circuit_document::mouse::KEY) => {
                return false;
            }
            "Pin" if !c.attributes.get("output").is_some_and(|o| o == "true") => {
                if c.attributes.get("width").is_some_and(|v| v != "1")
                    || c.attributes.get("pull").is_some_and(|v| v != "none")
                {
                    return false;
                }
                input = true;
            }
            "Controlled Buffer" | "Controlled Inverter" => {}
            "Pin" | "NOT Gate" | "Buffer" | "AND Gate" | "OR Gate" | "NAND Gate" | "NOR Gate"
            | "XOR Gate" | "XNOR Gate" | "Odd Parity" | "Even Parity" | "Power" | "Ground"
            | "Constant" | "Tunnel" | "Splitter" | "Probe" => {}
            _ => return false,
        }
    }
    !root || input
}

pub(super) struct Selection {
    pub size: usize,
    // The same selectors used for real navigation, in instance path order.
    pub views: BTreeMap<Vec<String>, Element>,
}

// Keep the same instance/depth limits as netlist expansion. The original
// runtime remains authoritative for component identity and actual wiring.
pub(super) fn select(root: &Circuit, circuits: &[Circuit]) -> Option<Selection> {
    if !candidate(root) {
        return None;
    }
    let mut views = BTreeMap::new();
    if root.components.iter().all(|c| c.library.is_some()) {
        return Some(Selection {
            size: root.components.len(),
            views,
        });
    }
    let by_name = circuits
        .iter()
        .map(|c| (c.name.as_str(), c))
        .collect::<HashMap<_, _>>();
    if by_name.len() != circuits.len() {
        return None;
    }
    let mut pending = vec![(root, Vec::new())];
    let mut bytes = 0;
    let mut size = 0;
    let mut wires = 0;
    while let Some((sheet, path)) = pending.pop() {
        size += sheet.components.len();
        wires += sheet.wires.len();
        if size > PARTS || wires > WIRES || (!path.is_empty() && !supported(sheet, false)) {
            return None;
        }
        for c in sheet.components.iter().filter(|c| c.library.is_none()) {
            if views.len() >= 1023 || path.len() >= 31 {
                return None;
            }
            let child = *by_name.get(c.name.as_str())?;
            let mut next = path.clone();
            next.push(c);
            let line = protocol::view_line(
                None,
                &child.name,
                &next,
                &child.components,
                protocol::View::Navigate,
            )
            .ok()?;
            bytes += line.len();
            if bytes > MAX_BYTES {
                return None;
            }
            let ids = next.iter().map(|c| c.id.clone()).collect();
            if views
                .insert(ids, Element::parse(line.as_bytes()).ok()?)
                .is_some()
            {
                return None;
            }
            pending.push((child, next));
        }
    }
    Some(Selection { size, views })
}

#[cfg(test)]
mod tests {
    use super::*;
    use vibe_circuit_document::Document;

    #[test]
    fn an_independent_display_does_not_disable_input_playback() {
        let xml = br##"<project source="2.16.2.2" version="1.0">
            <lib desc="#Wiring" name="0"/><main name="main"/>
            <circuit name="main"><comp lib="0" name="Pin" loc="(10,10)"/></circuit>
            <circuit name="other"><comp lib="0" name="Pin" loc="(10,10)"/></circuit>
            </project>"##;
        let mut doc =
            Document::from_bytes("separate.circ".into(), None, xml.to_vec(), true).unwrap();
        let definition = serde_json::json!({"version":1,"size":[100,100],"layers":[],"update":"live",
            "inputs":[{"name":"D","width":1}]});
        doc.edit(
            &doc.revision(),
            "other",
            vibe_circuit_document::Edit::Place {
                name: "VibeDisplay_1".into(),
                library: None,
                location: vibe_circuit_document::Point { x: 100, y: 100 },
                attributes: BTreeMap::from([(
                    vibe_circuit_document::display::KEY.into(),
                    definition.to_string(),
                )]),
            },
        )
        .unwrap();
        let sheets = doc.view().unwrap().circuits;
        assert!(select(&sheets[0], &sheets).is_some());
        assert!(select(&sheets[1], &sheets).is_none());
    }

    #[test]
    fn each_reachable_instance_counts_and_only_root_clocks_can_run() {
        let xml = br##"<project source="2.16.2.2" version="1.0">
            <lib desc="#Wiring" name="0"/><lib desc="#Gates" name="1"/>
            <main name="main"/>
            <circuit name="main">
              <comp lib="0" name="Clock" loc="(10,10)"/>
              <comp name="cell" loc="(30,10)"/><comp name="cell" loc="(50,10)"/>
            </circuit>
            <circuit name="cell">
              <comp lib="0" name="Pin" loc="(10,10)"/>
              <comp lib="1" name="NOT Gate" loc="(50,10)"/>
            </circuit>
            <circuit name="other"><comp lib="0" name="Clock" loc="(10,10)"/></circuit>
            </project>"##;
        let doc = Document::from_bytes("nested.circ".into(), None, xml.to_vec(), true).unwrap();
        let mut sheets = doc.view().unwrap().circuits;
        let root = sheets[0].clone();
        let selection = select(&root, &sheets).unwrap();
        assert_eq!(selection.size, 7);
        assert_eq!(selection.views.len(), 2);
        assert!(select(&root, &[]).is_none());
        let cell = sheets[1].clone();
        let clock = sheets[2].components[0].clone();
        sheets[1].components.push(clock);
        assert!(select(&root, &sheets).is_none());
        sheets[1] = cell.clone();
        sheets[1].components.push(root.components[1].clone());
        assert!(select(&root, &sheets).is_none());
        sheets[1] = cell;
        let pin = sheets[1].components[0].clone();
        sheets[1].components.resize(2047, pin);
        assert!(select(&root, &sheets).is_none());
    }
}
