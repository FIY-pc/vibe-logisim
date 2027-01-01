//! Legacy mouse inputs are also public Pin terminals. Compare actual
//! placements, including ordinary pins displaced by a mouse edit.
use super::{bindings, conflict, placements};
use crate::{Native, Result};
use std::collections::{BTreeMap, BTreeSet};
use vibe_circuit_document::{Circuit, Point, Revision, mouse};

fn devices(sheet: &Circuit) -> Vec<(Point, [u8; 4])> {
    // pin_interface already restricts the definition to Wiring pins.
    mouse::banks(&sheet.components, |_| true, true)
        .into_iter()
        .map(|device| (device.ports[0].location, device.widths))
        .collect()
}

/// The document translator changes coordinates in place, including the
/// pin references in custom artwork. Only that operation preserves the
/// identity of each Pin in file order. XML replacement gets no such credit.
pub async fn verify_mouse_pins(
    native: &mut Native,
    before: &Revision,
    after: &Revision,
    name: &str,
    translated: bool,
) -> Result<()> {
    if !before
        .circuit_headers()
        .into_iter()
        .any(|h| h.children.iter().any(|n| n == name))
    {
        return Ok(());
    }
    let current = before.pin_interface(name)?;
    let candidate = after.pin_interface(name)?;
    let Some(old) = current.circuit_view(name)? else {
        return Ok(());
    };
    let new = candidate.circuit_view(name)?;
    if devices(&old) == new.as_ref().map(devices).unwrap_or_default() {
        return Ok(());
    }
    // A whole-document replacement can remove some or all parent
    // placements in the same transaction. Only surviving sites are bound.
    let mut retained: BTreeSet<_> = placements(&current, name)?.into_iter().collect();
    let next: BTreeSet<_> = placements(&candidate, name)?.into_iter().collect();
    retained.retain(|site| next.contains(site));
    let Some((parent, ..)) = retained.first() else {
        return Ok(());
    };
    let blocked = || {
        conflict(format!(
            "旧版鼠标输入也是「{name}」的对外接口。此修改会影响「{parent}」中的接线。可以另放一个新的鼠标输入，保留原有接线。"
        ))
    };
    // A rename updates every use. A missing definition with a surviving
    // use, however, leaves that instance without any of its terminals.
    let new = new.ok_or_else(blocked)?;
    if old.components.len() != new.components.len() {
        return Err(blocked());
    }
    let mut expected = bindings(native, &current, name)
        .await
        .map_err(|_| blocked())?;
    let mut proposed = bindings(native, &candidate, name)
        .await
        .map_err(|_| blocked())?;
    expected.retain(|site, _| retained.contains(site));
    proposed.retain(|site, _| retained.contains(site));
    if translated {
        let key = |p: Point| format!("{},{}", p.x, p.y);
        for pins in expected.values_mut() {
            let mut moved = BTreeMap::new();
            for (from, to) in old.components.iter().zip(&new.components) {
                let original = pins.remove(&key(from.location)).ok_or_else(blocked)?;
                if moved.insert(key(to.location), original).is_some() {
                    return Err(blocked());
                }
            }
            *pins = moved;
        }
    }
    if expected != proposed {
        return Err(blocked());
    }
    Ok(())
}
