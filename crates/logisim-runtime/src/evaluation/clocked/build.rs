//! Flatten into a private electrical circuit. Physical contacts have already
//! been resolved, so no document wire is reinterpreted by another importer.
use super::{Device, Index, Instance, Receiver, design::Sheet};
use crate::Result;
use logisim_core::{Circuit, Component, Gate, Id, Kind, Plexer, Point};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Default)]
pub(super) struct Builder {
    pub circuit: Circuit,
    pub index: Index,
    widths: Vec<u8>,
    parts: usize,
    instances: usize,
    pub clocks: ClockTree,
    pub boundaries: BTreeSet<Id>,
    /// Only requested while proving a change to an already running machine.
    pub bindings: Option<Vec<Vec<usize>>>,
}
type Bus = usize;

// A stable-edge solver may see the new enable or data before the edge,
// whereas the original simulator can sample the old value. Accept only
// dedicated clock nets, including those passed through instance pins.
#[derive(Default)]
pub(super) struct ClockTree {
    sources: BTreeSet<Bus>,
    links: BTreeMap<Bus, Vec<Bus>>,
    clocks: BTreeSet<Bus>,
    other: BTreeSet<Bus>,
}

impl ClockTree {
    fn observe(&mut self, device: &Device, ports: &[Bus], root: bool) {
        let clock = match device {
            Device::Bank => Some(4),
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
                | Kind::DotMatrix => return,
                Kind::Register | Kind::Counter => Some(2),
                Kind::Ram => Some(4),
                _ => None,
            },
            Device::WideOr(..) => None,
        };
        for (i, &bus) in ports.iter().enumerate() {
            if Some(i) == clock {
                self.clocks.insert(bus);
            } else {
                self.other.insert(bus);
            }
        }
    }

    pub fn dedicated(mut self) -> bool {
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
        self.clocks.is_subset(&self.sources) && self.sources.is_disjoint(&self.other)
    }
}

fn component(kind: Kind, bits: u8) -> Component {
    let mut c = Component::new(kind, Point::ZERO);
    c.bits = bits;
    c
}

impl Builder {
    fn bus(&mut self, width: u8) -> Bus {
        let id = self.widths.len();
        self.widths.push(width);
        id
    }

    // Each component occupies a separate strip. Only matching private
    // tunnel IDs conduct, including where a splitter joins selected bits.
    fn add(&mut self, mut c: Component, buses: &[Bus]) -> Result<Id> {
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
            let mut link = Component::new(Kind::Tunnel, at);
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
        self.add(
            component(Kind::ControlledBuffer, c.bits),
            &[ports[0], raw, ports[7]],
        )?;
        let mut memory = ports[..7].to_vec();
        memory[0] = raw;
        self.add(c, &memory)
    }

    fn wide_or(&mut self, bits: u8, ports: &[Bus]) -> Result<()> {
        let mut inputs = ports[1..].to_vec();
        while inputs.len() > 1 {
            let n = inputs.len().min(Gate::MAX_INPUTS.into());
            let mut gate = component(Kind::Gate(Gate::Or), bits);
            gate.gate_options.inputs = n as u8;
            let out = if n == inputs.len() {
                ports[0]
            } else {
                self.bus(bits)
            };
            let mut terminals = vec![out];
            terminals.extend(inputs.drain(..n));
            self.add(gate, &terminals)?;
            inputs.push(out);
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
        sheets: &BTreeMap<String, Sheet>,
        name: &str,
        path: &mut Vec<String>,
        mut parent: BTreeMap<String, Bus>,
    ) -> Result<()> {
        let sheet = &sheets[name];
        self.instances += 1;
        self.parts += sheet.devices.len();
        if self.instances > 1024 || self.parts > 8192 || path.len() > 32 {
            return Err("子电路递归或规模过大".into());
        }
        let nets: BTreeMap<_, _> = sheet
            .nets
            .widths
            .iter()
            .map(|(&net, &bits)| (net, self.bus(bits)))
            .collect();
        let root = path.is_empty();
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
        for (key, device) in &sheet.devices {
            let mut ports: Vec<_> = sheet.nets.ports[key].iter().map(|n| nets[n]).collect();
            self.clocks.observe(device, &ports, root);
            match device {
                Device::Instance { name, pins } => {
                    if let Some(display) = sheet.receivers.get(key) {
                        let mut sources = Vec::with_capacity(pins.len());
                        for ((pin, _, _), &net) in pins.iter().zip(&sheet.nets.ports[key]) {
                            if !matches!(sheets[name].devices.get(pin), Some(Device::Part(c)) if !c.output)
                            {
                                return Err("显示器需要输入引脚".into());
                            }
                            let connected = sheet.nets.wires.contains(&net)
                                || sheet
                                    .nets
                                    .ports
                                    .values()
                                    .flatten()
                                    .filter(|&&n| n == net)
                                    .nth(1)
                                    .is_some();
                            sources.push(connected.then_some(nets[&net]));
                        }
                        view.receivers
                            .insert(key.clone(), self.index.receivers.len());
                        self.index.receivers.push(Receiver {
                            trigger: display.trigger,
                            sources,
                            image: None,
                        });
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
                Device::WideOr(bits, _) => self.wide_or(*bits, &ports)?,
                Device::Bank => {
                    view.banks.insert(key.clone(), self.bank(&ports)?);
                }
                Device::Part(c) => match c.kind {
                    Kind::Tunnel | Kind::Text => {}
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
                        view.rams
                            .insert(key.clone(), (id, c.memory.address_bits, c.bits));
                        // Data, address, select, load, clear, clock, store, input.
                        ports = [0, 1, 3, 7, 6, 4, 5, 2].map(|i| ports[i]).into();
                    }
                    _ => {
                        let id = self.add(*c.clone(), &ports)?;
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
                            self.index.inputs.insert(key.clone(), (id, c.bits));
                        }
                        // Keep observations in file-runtime terminal order.
                        match c.kind {
                            Kind::Register => ports[3..].rotate_right(1),
                            Kind::Counter => ports[3..8].rotate_right(1),
                            Kind::Arithmetic(logisim_core::Arithmetic::Comparator) => {
                                ports[..4].rotate_left(1)
                            }
                            Kind::Arithmetic(_) => ports[..3].rotate_left(1),
                            Kind::Plexer(_) => {
                                ports[..2].swap(0, 1);
                                ports.rotate_left(2);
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
        self.index.views.insert(path.clone(), view);
        Ok(())
    }
}
