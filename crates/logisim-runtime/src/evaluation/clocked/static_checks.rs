//! A read-only pass over one definition, using the same terminal geometry,
//! junction repair and tunnel identities as the Rust runner. No propagation,
//! instance expansion, external libraries or compatibility workers.
use super::{Device, build, design, parts};
use crate::{Result, builtin::Library};
use logisim_core::{Arithmetic, Component, Facing, InterfacePort, Kind, Plexer, PlexerRole, Point};
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use vibe_circuit_document::{Component as Placed, Revision};

#[derive(Serialize)]
pub struct Diagnostic {
    code: &'static str,
    severity: &'static str,
    message: String,
    component: Option<String>,
    port: Option<usize>,
    location: Option<[i32; 2]>,
    bits: Vec<u8>,
}

fn error(code: &'static str, message: String, part: Option<&Placed>) -> Diagnostic {
    Diagnostic {
        code,
        severity: "error",
        message,
        component: part.map(|p| p.id.clone()),
        port: None,
        location: part.map(|p| [p.location.x, p.location.y]),
        bits: vec![],
    }
}

type Bit = (u32, u8);

fn aliases(
    devices: &BTreeMap<String, Device>,
    ports: &BTreeMap<String, Vec<u32>>,
) -> BTreeMap<Bit, Bit> {
    splitter_aliases(
        devices.iter().filter_map(|(id, device)| match device {
            Device::Part(c) => Some((id, c.as_ref())),
            _ => None,
        }),
        ports,
    )
}

/// Every splitter connection joins exactly two bit positions. Multiple
/// paths to one output must still count as a single driving contact.
pub(crate) fn splitter_aliases<'a>(
    parts: impl Iterator<Item = (&'a String, &'a Component)>,
    ports: &BTreeMap<String, Vec<u32>>,
) -> BTreeMap<Bit, Bit> {
    let mut links: BTreeMap<Bit, Vec<Bit>> = BTreeMap::new();
    for (id, c) in parts {
        if c.kind != Kind::Splitter {
            continue;
        }
        let buses = &ports[id];
        for (i, &branch) in buses[1..].iter().enumerate() {
            for (j, bit) in c
                .splitter
                .branch_bits(c.bits, i as u8)
                .into_iter()
                .enumerate()
            {
                let (a, b) = ((buses[0], bit), (branch, j as u8));
                links.entry(a).or_default().push(b);
                links.entry(b).or_default().push(a);
            }
        }
    }
    let mut roots = BTreeMap::new();
    while let Some((&root, _)) = links.first_key_value() {
        let mut pending = vec![root];
        while let Some(bit) = pending.pop() {
            if let Some(peers) = links.remove(&bit) {
                roots.insert(bit, root);
                pending.extend(peers);
            }
        }
    }
    roots
}

// ITA ignores a hand-written facing on fixed-orientation devices. The
// solver applies generic rotation, which would put contacts at other sites.
fn check_orientation(device: &Device) -> Result<()> {
    if let Device::Part(c) = device
        && c.facing != Facing::East
        && matches!(
            c.kind,
            Kind::Arithmetic(_)
                | Kind::BitExtender
                | Kind::Register
                | Kind::Counter
                | Kind::FlipFlop(_)
                | Kind::Ram
                | Kind::Rom
                | Kind::DotMatrix
                | Kind::HexDisplay
        )
    {
        return Err(format!(
            "The component at ({}, {}) has a fixed orientation. Remove its extra facing attribute.",
            c.position.x, c.position.y
        ));
    }
    Ok(())
}

// Ports are addressed in native order. Drive roles and resolved buses are
// indexed in simulator order, even after a permutation of the endpoints.
pub(super) fn ordered_ports(device: &Device) -> impl Iterator<Item = (usize, super::Terminal)> {
    let pins = device.terminals();
    let mut order: Vec<_> = (0..pins.len()).collect();
    if let Device::Part(c) = device {
        build::native_order(c, &mut order);
    }
    order.into_iter().map(move |i| (i, pins[i]))
}

/// A file comparison needs every terminal and physical branch, but never
/// artwork, editable wire IDs or router bounds. Keep this projection out of
/// the editor's observation cache. Unlike diagnostics, no device can be skipped.
pub fn sheet_snapshot(revision: &Revision, name: &str) -> Result<Value> {
    Library::electrical_library(revision)?;
    let sheets = design::load(revision, name, None).map_err(|e| e.message)?;
    for device in sheets.values().flat_map(|s| s.devices.values()) {
        check_orientation(device)?;
    }
    let circuit = revision
        .circuit_view(name)
        .map_err(|e| e.to_string())?
        .ok_or("Circuit not found")?;
    let sheet = &sheets[name];
    let nets = &sheet.nets;
    // The runner can discard redundant spans. A preservation check cannot.
    if nets.wires.len() != circuit.wires.len() {
        return Err("Overlapping wires prevent a complete check.".into());
    }
    // load() checked all reachable buses for conflicting or unknown
    // widths. Bound the size of the per-bit response before building it.
    let bits: usize = nets
        .ports
        .values()
        .flatten()
        .map(|n| usize::from(nets.widths[n]))
        .sum();
    const MAX_SNAPSHOT_BITS: usize = 262_144;
    if bits > MAX_SNAPSHOT_BITS {
        return Err("Too many port bits to check.".into());
    }
    let aliases = aliases(&sheet.devices, &nets.ports);
    let mut components = vec![];
    for part in &circuit.components {
        let device = &sheet.devices[&part.id];
        let factory = match device {
            Device::Part(c) if c.kind == Kind::Tunnel => "com.cburch.logisim.std.wiring.Tunnel",
            Device::Part(c) if c.kind == Kind::Splitter => {
                "com.cburch.logisim.circuit.SplitterFactory"
            }
            _ => "",
        };
        let mut ends = vec![];
        for (index, (i, (offset, width))) in ordered_ports(device).enumerate() {
            let bus = nets.ports[&part.id][i];
            let direction = match device {
                Device::Part(_) if !factory.is_empty() => "inout",
                Device::Part(c) if c.drives_port(i) => "output",
                Device::WideGate { .. } if i == 0 => "output",
                Device::Instance { name, pins } => {
                    let Device::Part(pin) = &sheets[name].devices[&pins[i].0] else {
                        return Err("Cannot determine the subcircuit ports.".into());
                    };
                    if pin.output { "output" } else { "input" }
                }
                Device::Bank(_) => return Err("Library components require Logisim-ITA.".into()),
                _ => "input",
            };
            // A probe imposes no width even on a known bus. Preserve the
            // reader's null terminal width so the SDK refuses a full diff.
            let bits: Vec<_> = (0..width.unwrap_or(0))
                .map(|bit| {
                    let (net, position) = aliases.get(&(bus, bit)).copied().unwrap_or((bus, bit));
                    json!({"bit":bit, "netId":format!("{net}.{position}")})
                })
                .collect();
            let x = part.location.x + offset.x;
            let y = part.location.y + offset.y;
            ends.push(json!({"index":index,"location":{"x":x,"y":y},
                "width":width,"direction":direction,"netBits":bits}));
        }
        components.push(json!({"componentId":part.id,"factoryClass":factory,
            "factoryName":part.name,"location":part.location,"ends":ends}));
    }
    // Branches splits the original geometry at contacts. The runner's
    // paint spans would also erase straight joins in a private branch.
    Ok(
        json!({"snapshotOnly":true, "circuit":name, "revision":revision.revision(),
        "components":components,"wires":circuit.wires,"widthIncompatibilities":[],"uncertainNets":[]}),
    )
}

#[derive(Clone, Copy)]
enum Role {
    Input,
    Optional,
    Ignored,
    Passive,
    Output,
    Fixed(u32),
    Conditional,
}

fn role(part: &Placed, device: &Device, i: usize, count: usize) -> Role {
    // Local symbols are bound as Part(Subcircuit), not expanded. Only
    // large multi-input gates use the runner's alternative representation.
    let Device::Part(c) = device else {
        return if i == 0 { Role::Output } else { Role::Input };
    };
    if c.drives_port(i) {
        return match c.kind {
            Kind::Ground => Role::Fixed(0),
            Kind::Power => Role::Fixed(u32::MAX),
            Kind::Constant
                if !part
                    .attributes
                    .contains_key(vibe_circuit_document::mouse::KEY) =>
            {
                Role::Fixed(c.constant)
            }
            Kind::ControlledBuffer | Kind::ControlledInverter | Kind::Ram | Kind::Rom => {
                Role::Conditional
            }
            Kind::Plexer(_)
                if c.plexing.three_state || (c.plexing.enable && !c.plexing.disabled_zero) =>
            {
                Role::Conditional
            }
            Kind::Gate(_) | Kind::Parity(_)
                if part.attributes.get("out").is_some_and(|s| s.contains('Z')) =>
            {
                Role::Conditional
            }
            _ => Role::Output,
        };
    }
    match c.kind {
        Kind::Tunnel | Kind::Splitter | Kind::Probe => Role::Passive,
        Kind::Register if i >= 3 => Role::Optional,
        Kind::Counter if i != 2 => Role::Optional,
        Kind::FlipFlop(_) if i >= count - 2 => Role::Optional,
        Kind::Ram | Kind::Rom if i != 1 => Role::Optional,
        Kind::Arithmetic(a) if i == 3 && a != Arithmetic::BitAdder => Role::Optional,
        Kind::Plexer(Plexer::PriorityEncoder) => Role::Optional,
        Kind::Plexer(_)
            if c.plexer_logic()
                .and_then(|logic| logic.port(i))
                .is_some_and(|p| p.role == PlexerRole::Enable) =>
        {
            Role::Optional
        }
        Kind::HexDisplay if i != 0 => Role::Optional,
        Kind::SevenSegment => Role::Optional,
        _ => Role::Input,
    }
}

struct Terminal<'a> {
    part: &'a Placed,
    index: usize,
    at: [i32; 2],
    width: u8,
    net: u32,
    role: Role,
}

impl Terminal<'_> {
    fn diagnostic(&self, code: &'static str, message: String) -> Diagnostic {
        let mut issue = error(code, message, Some(self.part));
        issue.port = Some(self.index);
        issue.location = Some(self.at);
        issue
    }
}

fn symbol(revision: &Revision, name: &str, names: &BTreeMap<String, String>) -> Result<Component> {
    // A circ-port references the pin by position inside the definition.
    // Use the runner's binding even if the drawing orders those ports differently.
    let Device::Instance { pins, .. } = design::instance(revision, name, names)? else {
        return Err("Cannot determine the subcircuit ports.".into());
    };
    let child = revision
        .circuit_view(name)
        .map_err(|e| e.to_string())?
        .ok_or("Subcircuit not found")?;
    let outputs: BTreeSet<_> = child
        .components
        .iter()
        .filter(|p| p.attributes.get("output").is_some_and(|v| v == "true"))
        .map(|p| &p.id)
        .collect();
    let mut spec = Component::new(Kind::Subcircuit(1), Point::ZERO);
    spec.interface.ports = pins
        .into_iter()
        .enumerate()
        .map(|(i, (id, offset, bits))| InterfacePort {
            pin: i as u64 + 1,
            offset,
            bits,
            output: outputs.contains(&id),
            label: String::new(),
        })
        .collect();
    Ok(spec)
}

fn device(
    part: &Placed,
    revision: &Revision,
    symbols: &mut BTreeMap<String, Result<Component>>,
    library: &Library,
    names: &BTreeMap<String, String>,
    reader: parts::Reader,
) -> Result<Device> {
    let Some(id) = &part.library else {
        let mut spec = symbols
            .entry(part.name.clone())
            .or_insert_with(|| symbol(revision, &part.name, names))
            .clone()?;
        spec.facing = parts::facing(part.attributes.get("facing").map_or("east", String::as_str))?;
        spec.interface
            .ports
            .sort_by_key(|p| spec.facing.transform(p.offset));
        return Ok(Device::Part(Box::new(spec)));
    };
    let descriptor = names.get(id).ok_or("Component library not found")?;
    if descriptor == "#Wiring" && part.name == "Constant" {
        // The editor also accepts binary and decimal literal values.
        return Ok(Device::Part(Box::new(library.electrical_part(part)?.spec)));
    }
    if descriptor == "#Gates"
        && matches!(
            part.attributes.get("out").map(String::as_str),
            Some("0Z" | "Z1")
        )
    {
        // The runner rejects open-collector outputs, but they have the
        // ordinary terminal geometry. Keep the actual drive mode in role().
        let mut ordinary = part.clone();
        ordinary.attributes.remove("out");
        return parts::read(&ordinary, descriptor, None, reader);
    }
    let device = parts::read(part, descriptor, None, reader)?;
    check_orientation(&device)?;
    Ok(device)
}

/// Report independent structural problems together. Missing definitions
/// have no terminals. Unsupported devices also preclude a successful check.
pub fn check_circuit(revision: &Revision, name: &str) -> Result<Vec<Diagnostic>> {
    let mut sheet = revision
        .circuit_view(name)
        .map_err(|e| e.to_string())?
        .ok_or("Circuit not found")?;
    let definitions: BTreeSet<_> = revision
        .circuit_headers()
        .into_iter()
        .map(|h| h.name)
        .collect();
    let mut issues = vec![];
    sheet.components.retain(|p| {
        if p.library.is_none() && !definitions.contains(&p.name) {
            issues.push(error(
                "MISSING_SUBCIRCUIT",
                format!(
                    "Subcircuit {} is missing. Restore its definition or replace the instance.",
                    p.name
                ),
                Some(p),
            ));
            return false;
        }
        true
    });
    if let Err(e) = check_sheet(revision, sheet, &mut issues) {
        issues.push(error(
            "INCOMPLETE",
            format!("Some connections could not be checked. {e}"),
            None,
        ));
    }
    Ok(issues)
}

fn check_sheet(
    revision: &Revision,
    mut sheet: vibe_circuit_document::Circuit,
    issues: &mut Vec<Diagnostic>,
) -> Result<()> {
    if sheet.components.len() + sheet.wires.len() > 32768 {
        return Err("Circuit too large to check.".into());
    }
    let reader = parts::Reader::of(revision)?;
    let library = Library::new(revision)?;
    let names = revision.libraries().into_iter().collect();
    let mut devices = BTreeMap::new();
    let mut symbols = BTreeMap::new();
    let mut incomplete = false;
    sheet.components.retain(|part| {
        match device(part, revision, &mut symbols, &library, &names, reader) {
            Ok(d) => {
                devices.insert(part.id.clone(), d);
                true
            }
            Err(reason) => {
                incomplete = true;
                issues.push(error(
                    "INCOMPLETE",
                    format!("Cannot check the ports of {}. {reason}", part.name),
                    Some(part),
                ));
                false
            }
        }
    });
    let nets = design::contacts(&sheet, &devices, true)?;
    let mut wired: BTreeSet<_> = nets.wires.iter().copied().collect();
    let mut seen = BTreeSet::new();
    for &net in nets.ports.values().flatten() {
        if !seen.insert(net) {
            wired.insert(net);
        }
    }
    let ignore_unused = revision
        .options()
        .iter()
        .all(|(k, v)| k != "gateUndefined" || v == "ignore");
    let mut terminals = vec![];
    let mut terminal_bits = 0usize;
    for part in &sheet.components {
        let device = &devices[&part.id];
        let ports = &nets.ports[&part.id];
        let unused_gate_inputs = ignore_unused
            && (matches!(device, Device::WideGate { .. })
                || matches!(device, Device::Part(c) if matches!(c.kind, Kind::Gate(_) | Kind::Parity(_))))
            && ports.iter().skip(1).any(|n| wired.contains(n));
        for (index, (i, (offset, width))) in ordered_ports(device).enumerate() {
            let net = ports[i];
            let Some(width) = width else { continue }; // probes impose no width
            let role = if i != 0 && unused_gate_inputs && !wired.contains(&net) {
                // A partly connected two-input gate is easy to overlook.
                // The reader deliberately ignores a physically bare input.
                if ports.len() == 3 {
                    Role::Ignored
                } else {
                    Role::Optional
                }
            } else {
                role(part, device, i, ports.len())
            };
            terminal_bits += usize::from(width);
            if terminal_bits > 1_048_576 {
                return Err("Too many port bits to check.".into());
            }
            terminals.push(Terminal {
                part,
                index,
                at: [part.location.x + offset.x, part.location.y + offset.y],
                width,
                net,
                role,
            });
        }
    }
    let aliases = aliases(&devices, &nets.ports);
    let canonical = |net, bit| *aliases.get(&(net, bit)).unwrap_or(&(net, bit));
    let invalid = width_conflicts(&terminals, canonical, issues);
    let mut drivers = BTreeMap::<Bit, Vec<(usize, u8)>>::new();
    for (index, t) in terminals.iter().enumerate() {
        if matches!(t.role, Role::Output | Role::Conditional | Role::Fixed(_)) {
            for bit in 0..t.width {
                drivers
                    .entry(canonical(t.net, bit))
                    .or_default()
                    .push((index, bit));
            }
        }
    }
    multiple_drivers(&terminals, &drivers, &invalid, issues);
    for t in &terminals {
        // An unavailable component might be the drive on any incomplete
        // sheet. Report its exact failure without guessing at missing drivers.
        if incomplete || !matches!(t.role, Role::Input | Role::Ignored) {
            continue;
        }
        let missing: Vec<_> = (0..t.width)
            .filter(|&bit| {
                let net = canonical(t.net, bit);
                !invalid.contains(&net) && !drivers.contains_key(&net)
            })
            .collect();
        if !missing.is_empty() {
            let mut issue = t.diagnostic(
                "DANGLING_INPUT",
                format!("No driver for {} input {}.", t.part.name, t.index),
            );
            issue.bits = missing;
            if matches!(t.role, Role::Ignored) {
                issue.severity = "warning";
                issue
                    .message
                    .push_str(" This input is ignored with the current settings.");
            }
            issues.push(issue);
        }
    }
    Ok(())
}

// Suppress derivative missing-source reports only on the affected bits.
fn width_conflicts(
    terminals: &[Terminal<'_>],
    canonical: impl Fn(u32, u8) -> Bit,
    issues: &mut Vec<Diagnostic>,
) -> BTreeSet<Bit> {
    let mut widths = BTreeMap::<u32, BTreeMap<u8, usize>>::new();
    for (index, t) in terminals.iter().enumerate() {
        widths
            .entry(t.net)
            .or_default()
            .entry(t.width)
            .or_insert(index);
    }
    let mut invalid = BTreeSet::new();
    for (&net, sizes) in &widths {
        if sizes.len() < 2 {
            continue;
        }
        let first = &terminals[*sizes.first_key_value().unwrap().1];
        let points = sizes
            .iter()
            .map(|(width, &index)| {
                let t = &terminals[index];
                format!("{}[{}] is {width}-bit", t.part.id, t.index)
            })
            .collect::<Vec<_>>()
            .join(", ");
        issues.push(first.diagnostic("WIDTH_MISMATCH", format!("Bus widths differ. {points}.")));
        for bit in 0..*sizes.last_key_value().unwrap().0 {
            invalid.insert(canonical(net, bit));
        }
    }
    invalid
}

fn multiple_drivers(
    terminals: &[Terminal<'_>],
    drivers: &BTreeMap<Bit, Vec<(usize, u8)>>,
    invalid: &BTreeSet<Bit>,
    issues: &mut Vec<Diagnostic>,
) {
    let mut conflicts = BTreeMap::<(usize, usize, bool), Vec<u8>>::new();
    for (net, sources) in drivers {
        if sources.len() < 2 || invalid.contains(net) {
            continue;
        }
        let mut active = sources
            .iter()
            .copied()
            .filter(|&(i, _)| !matches!(terminals[i].role, Role::Conditional));
        let (a, bit) = active.next().unwrap_or(sources[0]);
        let differs = |&(b, j): &(usize, u8)| match (terminals[a].role, terminals[b].role) {
            (Role::Fixed(x), Role::Fixed(y)) => (x >> bit) & 1 != (y >> j) & 1,
            _ => true,
        };
        let other = active.find(differs);
        let b = other.unwrap_or_else(|| {
            if sources[0] == (a, bit) {
                sources[1]
            } else {
                sources[0]
            }
        });
        conflicts
            .entry((a, b.0, other.is_none()))
            .or_default()
            .push(bit);
    }
    for ((a, b, warning), mut bits) in conflicts {
        let (a, b) = (&terminals[a], &terminals[b]);
        let detail = if warning {
            "Check when each driver is enabled."
        } else {
            "Disconnect the extra output."
        };
        let mut issue = a.diagnostic(
            "MULTIPLE_DRIVERS",
            format!(
                "{}[{}] and {}[{}] drive the same signal. {detail}",
                a.part.id, a.index, b.part.id, b.index
            ),
        );
        if warning {
            issue.severity = "warning";
        }
        bits.sort_unstable();
        issue.bits = bits;
        issues.push(issue);
    }
}
