//! Flatten into a private electrical circuit. Physical contacts have already
//! been resolved, so no document wire is reinterpreted by another importer.
use super::{Device, Index, Instance, MouseSource, Receiver, design::Sheet, vram};
use crate::Result;
use logisim_core::{Arithmetic, Circuit, Component, Gate, Id, Kind, Plexer, Point};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Default)]
pub(super) struct Builder<'a> {
    pub circuit: Circuit,
    pub index: Index,
    pub(super) widths: Vec<u8>,
    pub(super) open_inputs: BTreeSet<Bus>,
    parts: usize,
    occurrences: usize,
    instances: usize,
    pub clocks: ClockTree<'a>,
    pub boundaries: BTreeSet<Id>,
    pub locations: BTreeMap<Id, Origin<'a>>,
    /// Used to check memory addresses or prove a live output-only change.
    pub bindings: Option<Vec<Vec<usize>>>,
    pub(super) screens: Vec<vram::Inputs<'a>>,
}
pub(super) type Bus = usize;

// A stable-edge solver may see the new enable or data before the edge,
// whereas the original simulator can sample the old value. Accept only
// dedicated clock nets, including those passed through instance pins.
#[derive(Default)]
pub(super) struct ClockTree<'a> {
    sources: BTreeSet<Bus>,
    links: BTreeMap<Bus, Vec<Bus>>,
    clocks: BTreeMap<Bus, Origin<'a>>,
    other: BTreeSet<Bus>,
}

/// Keep document keys through expansion. A simulator id is not a
/// component id. Only format a human-readable location on a failure.
#[derive(Clone, Copy)]
pub(super) struct Origin<'a> {
    sheet: &'a str,
    key: &'a str,
    device: &'a Device,
}

impl Origin<'_> {
    pub(super) fn explain(self, reason: &str) -> super::Issue {
        let name = self.sheet;
        let at = match self.device {
            Device::Bank(at) => format!("「{name}」中的寄存器堆（{}, {}）", at.x, at.y),
            Device::Instance { name: child, .. } if child.starts_with("VibeDisplay_") => {
                format!("「{name}」中的显存屏")
            }
            Device::Part(c) => super::design::location(
                name,
                super::design::native_name(c.kind.name()),
                &c.label,
                c.position.x,
                c.position.y,
            ),
            _ => return reason.into(),
        };
        super::Issue::at(name, self.key, &at, reason)
    }
}

impl<'a> ClockTree<'a> {
    fn observe(&mut self, origin: Origin<'a>, ports: &[Bus], root: bool) {
        let clock = match origin.device {
            Device::Bank(_) => Some(4),
            Device::Instance { .. } => return,
            Device::Part(c) => match c.kind {
                Kind::Clock => {
                    self.sources.insert(ports[0]);
                    return;
                }
                Kind::Pin if !root || c.output => return,
                Kind::Tunnel
                | Kind::Probe
                | Kind::Text
                | Kind::Led
                | Kind::HexDisplay
                | Kind::SevenSegment
                | Kind::DotMatrix => return,
                Kind::Register | Kind::Counter | Kind::FlipFlop(_) => Some(2),
                Kind::Ram => Some(4),
                _ => None,
            },
            Device::WideGate { .. } => None,
        };
        for (i, &bus) in ports.iter().enumerate() {
            if Some(i) == clock {
                self.clocks.entry(bus).or_insert(origin);
            } else {
                self.other.insert(bus);
            }
        }
    }

    pub fn check_dedicated(mut self) -> std::result::Result<(), super::Issue> {
        let mut queue: Vec<_> = self.sources.iter().copied().collect();
        while let Some(bus) = queue.pop() {
            if let Some(next) = self.links.get(&bus) {
                for &pin in next {
                    if self.sources.insert(pin) {
                        queue.push(pin);
                    }
                }
            }
        }
        for (bus, device) in self.clocks {
            if !self.sources.contains(&bus) {
                return Err(device.explain("时钟端没有接到独立的时钟元件"));
            }
        }
        if !self.sources.is_disjoint(&self.other) {
            return Err("时钟信号还接到了其他类型的端口，高速引擎暂不支持这种接法".into());
        }
        Ok(())
    }
}

pub(super) fn component(kind: Kind, bits: u8) -> Component {
    let mut c = Component::new(kind, Point::ZERO);
    c.bits = bits;
    c
}

impl<'a> Builder<'a> {
    pub(super) fn timing_copy(&self) -> Self {
        Self {
            circuit: self.circuit.clone(),
            widths: self.widths.clone(),
            locations: self.locations.clone(),
            ..Self::default()
        }
    }

    pub(super) fn bus(&mut self, width: u8) -> Bus {
        let id = self.widths.len();
        self.widths.push(width);
        id
    }

    // Each component occupies a separate strip. Only matching private
    // tunnel IDs conduct, including where a splitter joins selected bits.
    pub(super) fn add(&mut self, mut c: Component, buses: &[Bus]) -> Result<Id> {
        if self.circuit.components.len() > 131072 {
            return Err("展开后的电路过大".into());
        }
        c.position = Point::new((self.circuit.components.len() as i32 + 1) * 1024, 0);
        let offsets = c.ports();
        if offsets.len() != buses.len() {
            return Err(format!("{:?} 端口数不匹配", c.kind));
        }
        for (i, (at, &bus)) in offsets.into_iter().zip(buses).enumerate() {
            let width = self.widths[bus];
            if c.port_width(i).is_some_and(|n| n != width) {
                return Err(format!("{:?} 端口 {i} 位宽不匹配", c.kind));
            }
            // The native gate ignores a missing terminal, but evaluates
            // one attached to a dangling wire. Keep the observation tap
            // away from the gate in the former case so it stays missing.
            let tap = if self.open_inputs.contains(&bus) {
                Point::new(c.position.x, 512 + 10 * i as i32)
            } else {
                at
            };
            let mut link = Component::new(Kind::Tunnel, tap);
            link.bits = width;
            link.label = format!("b{bus}");
            let id = self.circuit.add_component(link);
            self.index.probes.entry(bus).or_insert(id);
        }
        if let Some(bindings) = &mut self.bindings {
            bindings.push(buses.to_vec());
        }
        Ok(self.circuit.add_component(c))
    }

    // Separate data ports in this file format still have an independent
    // read enable. The core's separate RAM always exposes the read word.
    fn ram(&mut self, c: Component, ports: &[Bus]) -> Result<Id> {
        let raw = self.bus(c.bits);
        // ITA reads unless Load is explicitly 0, including an open pin
        // or X. A controlled buffer alone would turn X into an error.
        // With no asserted request the priority encoder's EnableOut is
        // exactly that predicate, even for a four-state enable.
        let mut read = component(Kind::Plexer(Plexer::PriorityEncoder), 1);
        read.plexing.select_bits = 1;
        let enable = self.bus(1);
        let taps = [
            self.bus(1),
            self.bus(1),
            enable,
            ports[7],
            self.bus(1),
            self.bus(1),
        ];
        self.add(read, &taps)?;
        self.add(
            component(Kind::ControlledBuffer, c.bits),
            &[ports[0], raw, enable],
        )?;
        let mut memory = ports[..7].to_vec();
        memory[0] = raw;
        self.add(c, &memory)
    }

    fn wide_gate(&mut self, kind: Gate, bits: u8, negated: u32, ports: &[Bus]) -> Result<()> {
        let mut inputs: Vec<_> = ports[1..]
            .iter()
            .enumerate()
            .map(|(i, &bus)| (bus, negated & (1 << i) != 0))
            .collect();
        // Feed each reduction at least one real input if there is any.
        // Reducing an all-empty subgroup separately would introduce E.
        inputs.sort_by_key(|(bus, _)| !self.open_inputs.contains(bus));
        while inputs.len() > 1 {
            let n = inputs.len().min(Gate::MAX_INPUTS.into());
            let mut gate = component(Kind::Gate(kind), bits);
            gate.gate_options.inputs = n as u8;
            let out = if n == inputs.len() {
                ports[0]
            } else {
                self.bus(bits)
            };
            let mut terminals = vec![out];
            for (i, (bus, invert)) in inputs.drain(inputs.len() - n..).enumerate() {
                gate.gate_options.negated |= u8::from(invert) << i;
                terminals.push(bus);
            }
            self.add(gate, &terminals)?;
            inputs.push((out, false));
        }
        Ok(())
    }

    // Two asynchronous reads, one edge-triggered write, immutable word 0.
    // This adapter is built out of ordinary simulated storage and logic.
    fn bank(&mut self, ports: &[Bus]) -> Result<Vec<Id>> {
        let [data, a, b, we, clk, write, ra, rb] = *ports else {
            return Err("寄存器堆端口数不匹配".into());
        };
        self.index.bank_writes.push([we, write, data]);
        let zero = self.bus(1);
        let word = self.bus(32);
        let mut constant = component(Kind::Constant, 1);
        constant.constant = 0;
        self.add(constant.clone(), &[zero])?;
        constant.bits = 32;
        let mut ids = vec![self.add(constant, &[word])?];
        let mut decoder = component(Kind::Plexer(Plexer::Decoder), 1);
        decoder.plexing.select_bits = 5;
        decoder.plexing.enable = true;
        decoder.plexing.disabled_zero = true;
        let enables: Vec<_> = (0..32).map(|_| self.bus(1)).collect();
        let mut select = vec![write, we];
        select.extend(&enables);
        self.add(decoder, &select)?;
        let mut words = vec![word];
        for &enable in &enables[1..] {
            let output = self.bus(32);
            let mut reg = component(Kind::Register, 32);
            reg.sequential.select_high = false;
            ids.push(self.add(reg, &[output, data, clk, enable, zero, zero, zero])?);
            words.push(output);
        }
        for (output, read) in [(a, ra), (b, rb)] {
            let mut mux = component(Kind::Plexer(Plexer::Multiplexer), 32);
            mux.plexing.select_bits = 5;
            let mut inputs = vec![output, read];
            inputs.extend(&words);
            self.add(mux, &inputs)?;
        }
        Ok(ids)
    }

    pub(super) fn instantiate(
        &mut self,
        sheets: &'a BTreeMap<String, Sheet>,
        name: &'a str,
        path: &mut Vec<String>,
        mut parent: BTreeMap<String, Bus>,
    ) -> std::result::Result<(), super::Issue> {
        let sheet = &sheets[name];
        let root = path.is_empty();
        if root
            && sheets.values().any(|s| {
                s.devices
                    .values()
                    .any(|device| matches!(device, Device::Part(c) if c.kind.is_memory()))
            })
        {
            self.bindings.get_or_insert_with(Vec::new);
        }
        self.instances += 1;
        // A tunnel is already a net alias and a text annotation creates
        // no solver node. Bound the retained view separately from the
        // active components, especially on repeated bus-heavy sheets.
        self.occurrences += sheet.devices.len();
        self.parts += sheet
            .devices
            .values()
            .filter(|d| !matches!(d,Device::Part(c) if matches!(c.kind, Kind::Text | Kind::Tunnel)))
            .count();
        if self.instances > 1024 || self.parts > 8192 || self.occurrences > 32768 || path.len() > 32
        {
            return Err("子电路递归或规模过大".into());
        }
        let nets: BTreeMap<_, _> = sheet
            .nets
            .widths
            .iter()
            .map(|(&net, &bits)| (net, self.bus(bits)))
            .collect();
        let mut seen = BTreeSet::new();
        let mut connected: BTreeSet<_> = sheet.nets.wires.iter().copied().collect();
        for &net in sheet.nets.ports.values().flatten() {
            if !seen.insert(net) {
                connected.insert(net);
            }
        }
        let bus = |n: &u32| nets.get(n).copied().unwrap_or(usize::MAX);
        let mut view = Instance {
            name: name.into(),
            wires: sheet
                .nets
                .paint
                .iter()
                .map(|&(line, n)| (line, bus(&n)))
                .collect(),
            dots: sheet
                .nets
                .dots
                .iter()
                .map(|(&point, n)| (point, bus(n)))
                .collect(),
            ..Instance::default()
        };
        let mouse_ports: BTreeSet<_> = sheet.mice.iter().flatten().collect();
        for (key, device) in &sheet.devices {
            let mut ports: Vec<_> = sheet.nets.ports[key].iter().map(|n| nets[n]).collect();
            if matches!(device, Device::WideGate { .. })
                || matches!(device, Device::Part(c) if matches!(c.kind, Kind::Gate(g) if !g.unary()) || matches!(c.kind, Kind::Parity(_)))
            {
                for &net in &sheet.nets.ports[key][1..] {
                    if !connected.contains(&net) {
                        self.open_inputs.insert(nets[&net]);
                    }
                }
            }
            let origin = Origin {
                sheet: name,
                key,
                device,
            };
            self.clocks.observe(origin, &ports, root);
            match device {
                Device::Instance { name, pins } => {
                    if let Some(display) = sheet.receivers.get(key) {
                        let mut sources = Vec::with_capacity(pins.len());
                        for ((pin, _, _), &net) in pins.iter().zip(&sheet.nets.ports[key]) {
                            if !matches!(sheets[name].devices.get(pin), Some(Device::Part(c)) if !c.output)
                            {
                                return Err("自定义面板需要输入引脚".into());
                            }
                            sources.push(connected.contains(&net).then_some(nets[&net]));
                        }
                        if let Some(spec) = display.vram {
                            view.screens.insert(key.clone(), self.screens.len());
                            self.screens.push(vram::Inputs {
                                spec,
                                origin,
                                ports: sources.try_into().map_err(|_| "显存屏端口不匹配")?,
                            });
                        } else {
                            view.receivers
                                .insert(key.clone(), self.index.receivers.len());
                            self.index.receivers.push(Receiver {
                                trigger: display.trigger,
                                sources,
                                image: None,
                            });
                        }
                    }
                    if root {
                        let mut ports = Vec::with_capacity(pins.len());
                        for (pin, _, width) in pins {
                            let Some(Device::Part(c)) = sheets[name].devices.get(pin) else {
                                return Err("子电路引脚未绑定".into());
                            };
                            ports.push((c.label.clone(), *width, !c.output));
                        }
                        self.index.displays.insert(key.clone(), ports);
                    }
                    let binding = pins
                        .iter()
                        .zip(&ports)
                        .map(|((pin, _, _), &bus)| (pin.clone(), bus))
                        .collect();
                    path.push(key.clone());
                    self.instantiate(sheets, name, path, binding)?;
                    path.pop();
                }
                Device::WideGate {
                    gate,
                    bits,
                    negated,
                    ..
                } => self.wide_gate(*gate, *bits, *negated, &ports)?,
                Device::Bank(_) => {
                    view.banks.insert(key.clone(), self.bank(&ports)?);
                }
                Device::Part(c) => match c.kind {
                    Kind::Tunnel | Kind::Text => {}
                    Kind::Constant if mouse_ports.contains(key) => {
                        // A private, mutable solver input, never a Pin of the
                        // enclosing definition. Timing and memory admission
                        // must see the changing source, not a fixed zero.
                        let mut source = component(Kind::Pin, c.bits);
                        source.pin.three_state = false;
                        let id = self.add(source, &ports)?;
                        view.mouse_ports
                            .insert(key.clone(), MouseSource(id, c.bits));
                        if root {
                            self.index.instruments.insert(key.clone(), "Mouse");
                        }
                    }
                    Kind::Pin if !root => {
                        let outer = parent.remove(key).ok_or("子电路引脚未绑定")?;
                        let inner = ports[0];
                        let buses = if c.output {
                            [outer, inner]
                        } else {
                            [inner, outer]
                        };
                        self.clocks
                            .links
                            .entry(buses[1])
                            .or_default()
                            .push(buses[0]);
                        let link = self.add(component(Kind::Gate(Gate::Buffer), c.bits), &buses)?;
                        self.boundaries.insert(link);
                    }
                    Kind::DotMatrix => {
                        // The stable solver does not accept matrix components.
                        // A non-persistent column is just a passive bus tap.
                        view.matrices.insert(key.clone(), c.io.matrix_rows);
                        for &bus in &ports {
                            self.add(component(Kind::Probe, c.io.matrix_rows), &[bus])?;
                        }
                    }
                    Kind::Ram => {
                        let id = self.ram(*c.clone(), &ports)?;
                        self.locations.insert(id, origin);
                        view.rams
                            .insert(key.clone(), (id, c.memory.address_bits, c.bits));
                        // Data, address, select, load, clear, clock, store, input.
                        ports = [0, 1, 3, 7, 6, 4, 5, 2].map(|i| ports[i]).into();
                    }
                    _ => {
                        let id = self.add(*c.clone(), &ports)?;
                        if c.kind.is_storage() || c.kind == Kind::Rom {
                            self.locations.insert(id, origin);
                        }
                        match c.kind {
                            Kind::Rom => {
                                // ROM is immutable. The solver keeps only mutable RAM
                                // in memory_contents, so share the parsed ROM image.
                                view.roms.insert(
                                    key.clone(),
                                    (c.memory.contents.clone(), c.memory.address_bits),
                                );
                            }
                            Kind::Clock => {
                                view.clocks.insert(key.clone(), id);
                            }
                            Kind::Button => {
                                view.buttons.insert(key.clone(), id);
                            }
                            _ => {}
                        }
                        if root {
                            let instrument = match c.kind {
                                Kind::Pin if c.output => Some("Output"),
                                Kind::Pin => Some("Input"),
                                Kind::Button => Some("Button"),
                                Kind::Led => Some("LED"),
                                Kind::Probe => Some("Probe"),
                                Kind::Counter => Some("Counter"),
                                Kind::HexDisplay => Some("Hex"),
                                _ => None,
                            };
                            if let Some(kind) = instrument {
                                self.index.instruments.insert(key.clone(), kind);
                            }
                        }
                        if root && (c.kind == Kind::Button || (c.kind == Kind::Pin && !c.output)) {
                            if c.kind == Kind::Pin && c.pin.three_state {
                                self.index.three_state.insert(key.clone());
                            }
                            self.index.inputs.insert(key.clone(), (id, c.bits));
                        }
                        // Keep observations in file-runtime terminal order.
                        match c.kind {
                            Kind::Register => ports[3..].rotate_right(1),
                            Kind::Counter => ports[3..8].rotate_right(1),
                            Kind::FlipFlop(ff) => {
                                // Q, /Q, clock, data(s), preset, clear ->
                                // data(s), Q, /Q, clear, preset, clock.
                                fn reorder<T>(ports: &mut [T], n: usize) {
                                    ports[n + 3..].swap(0, 1);
                                    ports[2..].rotate_left(1);
                                    ports[..n + 2].rotate_right(n);
                                }
                                let n = 1 + usize::from(ff.paired());
                                let mut offsets = c
                                    .ports()
                                    .into_iter()
                                    .map(|p| p - c.position)
                                    .collect::<Vec<_>>();
                                reorder(&mut ports, n);
                                reorder(&mut offsets, n);
                                view.flip_flops.insert(key.clone(), offsets);
                            }
                            Kind::SevenSegment => {
                                // ITA orders inputs a through g, then decimal point.
                                ports = [2, 3, 6, 5, 4, 1, 0, 7].map(|i| ports[i]).into();
                            }
                            Kind::Arithmetic(Arithmetic::Comparator) => ports[..4].rotate_left(1),
                            Kind::Arithmetic(Arithmetic::BitAdder)
                            | Kind::Plexer(Plexer::BitSelector) => {}
                            Kind::Arithmetic(Arithmetic::BitFinder) => ports.rotate_right(1),
                            Kind::Arithmetic(Arithmetic::Negator) => ports.swap(0, 1),
                            Kind::Arithmetic(_) => ports[..3].rotate_left(1),
                            Kind::Plexer(Plexer::PriorityEncoder) => {
                                ports[1..4].reverse();
                                ports.rotate_left(4);
                            }
                            Kind::Plexer(Plexer::Decoder) => {
                                ports.rotate_left(1 + usize::from(c.plexing.enable));
                            }
                            Kind::Plexer(Plexer::Multiplexer | Plexer::Demultiplexer) => {
                                let n = 2 + usize::from(c.plexing.enable);
                                ports[..n].rotate_left(1);
                                ports.rotate_left(n);
                            }
                            _ => {}
                        }
                    }
                },
            }
            view.ports.insert(key.clone(), ports);
        }
        if !parent.is_empty() {
            return Err("子电路端口与定义不同".into());
        }
        for group in &sheet.mice {
            let sources = group.each_ref().map(|key| view.mouse_ports[key]);
            view.mice.insert(group[0].clone(), sources);
        }
        self.index.views.insert(path.clone(), view);
        if root && let Some(bindings) = &self.bindings {
            super::admission::addresses::check(self, bindings, &self.widths)?;
        }
        if root && !self.screens.is_empty() {
            self.install_screens()?;
        }
        Ok(())
    }
}
