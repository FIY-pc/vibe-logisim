//! Opt-in stable-edge execution from an immutable document. This does not
//! replace the compatibility verifier or model intermediate delay events.
mod admission;
mod build;
mod design;
mod output;
mod parts;
mod sdk;
mod static_checks;
pub(crate) use static_checks::splitter_aliases;
pub use static_checks::{check_circuit, sheet_snapshot};
mod vram;
pub(crate) use design::{Issue, covered_spans, physical_wires};
pub(crate) use output::OutputChange;
pub(crate) use parts::{factory_name, standard_kind, standard_tools};
pub(crate) use sdk::{Appearance, EditorPort, appearance, editor_layout, gate_ports, receiver};

use crate::Result;
use logisim_core::{Bit, Component, Gate, Id, Point, Value};
use logisim_sim::Simulator;
use std::collections::BTreeMap;
use vibe_circuit_document::Revision;

type Terminal = (Point, Option<u8>);
enum Device {
    Part(Box<Component>),
    Instance {
        name: String,
        pins: Vec<(String, Point, u8)>,
    },
    Bank(Point),
    WideGate {
        gate: Gate,
        bits: u8,
        negated: u32,
        offsets: Vec<Point>,
    },
}

type Wire = ([i32; 4], usize);
type Dot = ([i32; 2], usize);
type PanelPort = (String, u8, bool);

#[derive(Default, PartialEq)]
struct Instance {
    name: String,
    wires: Vec<Wire>,
    dots: Vec<Dot>,
    buttons: BTreeMap<String, Id>,
    mouse_ports: BTreeMap<String, MouseSource>,
    mice: BTreeMap<String, [MouseSource; 4]>,
    clocks: BTreeMap<String, Id>,
    ports: BTreeMap<String, Vec<usize>>,
    matrices: BTreeMap<String, u8>,
    flip_flops: BTreeMap<String, Vec<Point>>,
    receivers: BTreeMap<String, usize>,
    screens: BTreeMap<String, usize>,
    banks: BTreeMap<String, Vec<Id>>,
    rams: BTreeMap<String, (Id, u8, u8)>,
    roms: BTreeMap<String, (logisim_core::MemoryContents, u8)>,
}
/// A validated external input. A panel change can drive several pins in
/// one settle, so validate the entire group before touching any pin.
#[derive(Debug)]
pub(crate) struct PinDrive {
    key: Id,
    known: u32,
    unknown: u32,
}

#[derive(Clone, Copy, PartialEq)]
pub(crate) struct MouseSource(Id, u8);

impl MouseSource {
    pub(crate) fn drive(self, bits: &str) -> Option<PinDrive> {
        if bits.len() != usize::from(self.1) || !bits.bytes().all(|b| matches!(b, b'0' | b'1')) {
            return None;
        }
        Some(PinDrive {
            key: self.0,
            known: u32::from_str_radix(bits, 2).ok()?,
            unknown: 0,
        })
    }

    pub(crate) fn release(self) -> PinDrive {
        PinDrive {
            key: self.0,
            known: 0,
            unknown: 0,
        }
    }
}

#[derive(Default)]
struct Index {
    displays: BTreeMap<String, Vec<PanelPort>>,
    instruments: BTreeMap<String, &'static str>,
    views: BTreeMap<Vec<String>, Instance>,
    inputs: BTreeMap<String, (Id, u8)>,
    three_state: std::collections::BTreeSet<String>,
    probes: BTreeMap<usize, Id>,
    bank_writes: Vec<[usize; 3]>,
    receivers: Vec<Receiver>,
    screens: Vec<vram::Screen>,
}

// A receiver belongs to an expanded occurrence, never to a view or label.
// Retain values in binary form until a camera needs their textual form.
struct Receiver {
    trigger: Option<usize>,
    sources: Vec<Option<usize>>,
    image: Option<Vec<Option<Value>>>,
}

impl Receiver {
    fn capture(&mut self, read: impl Fn(usize) -> Option<Value>) {
        if let Some(i) = self.trigger {
            let Some(trigger) = self.sources[i]
                .and_then(&read)
                .filter(|v| v.number().is_some())
            else {
                self.image = None;
                return;
            };
            if self
                .image
                .as_ref()
                .is_some_and(|image| image[i] == Some(trigger))
            {
                return;
            }
        }
        let image = self
            .image
            .get_or_insert_with(|| Vec::with_capacity(self.sources.len()));
        image.clear();
        image.extend(self.sources.iter().map(|bus| bus.and_then(&read)));
    }
}

/// A fresh run owns its inputs, registers and memory. No Java process,
/// external library code, clock thread or document writes are involved.
pub struct Clocked {
    simulator: Simulator,
    index: Index,
}

impl Clocked {
    /// Explicit opt-in for a recognized external register-file layout.
    /// The caller must verify the library before binding its exact descriptor.
    /// All other reachable external components are rejected.
    pub fn compile(
        source: &Revision,
        root: &str,
        register_file_library: Option<&str>,
    ) -> Result<Self> {
        Self::with_inputs(source, root, register_file_library, &BTreeMap::new())
    }

    // Install restored pins before the first propagation. Applying them after
    // settling power-on defaults could create an unintended write edge.
    pub(crate) fn with_inputs(
        source: &Revision,
        root: &str,
        register_file_library: Option<&str>,
        pins: &BTreeMap<String, String>,
    ) -> Result<Self> {
        Self::build(source, root, register_file_library, pins, false)
    }

    pub(crate) fn build(
        source: &Revision,
        root: &str,
        register_file_library: Option<&str>,
        pins: &BTreeMap<String, String>,
        check_timing: bool,
    ) -> Result<Self> {
        let sheets = design::load(source, root, register_file_library).map_err(|e| e.message)?;
        Self::from_sheets(&sheets, root, pins, check_timing).map_err(|e| e.message)
    }

    fn from_sheets(
        sheets: &BTreeMap<String, design::Sheet>,
        root: &str,
        pins: &BTreeMap<String, String>,
        check_timing: bool,
    ) -> std::result::Result<Self, Issue> {
        let mut builder = build::Builder::default();
        builder.instantiate(sheets, root, &mut vec![], BTreeMap::new())?;
        if !builder.index.bank_writes.is_empty() {
            builder.clocks.check_dedicated()?;
        }
        let mut simulator = Simulator::default();
        simulator.synchronize(&builder.circuit);
        // A bus display already checked this machine with the original
        // five terminals, before its private write-word packing was added.
        if check_timing && builder.index.bank_writes.is_empty() && builder.index.screens.is_empty()
        {
            admission::check(
                builder.circuit,
                &builder.boundaries,
                &simulator,
                &builder.locations,
                false,
            )?;
        }
        let mut run = Self {
            simulator,
            index: builder.index,
        };
        for (id, bits) in pins {
            let drive = run.pin_drive(id, bits).ok_or("输入值与引脚不匹配")?;
            run.drive(drive);
        }
        run.settle()?;
        Ok(run)
    }

    fn settle(&mut self) -> Result<()> {
        self.simulator
            .settle_compiled()
            .map_err(|e| e.to_string())?;
        // An indeterminate decoder select could enable every word. A
        // register would retain its old value on undefined data. Neither
        // matches the external bank, so never advance past such a write.
        let value = |bus| self.bus_value(bus).and_then(|v| v.number());
        for &[enable, address, data] in &self.index.bank_writes {
            match value(enable) {
                Some(0) => continue,
                Some(1) if value(address).is_some_and(|a| a == 0 || value(data).is_some()) => {
                    continue;
                }
                _ => return Err("寄存器堆写入信号不确定，需要原版传播".into()),
            }
        }
        for display in &mut self.index.receivers {
            display.capture(|bus| self.simulator.port_value(*self.index.probes.get(&bus)?, 0));
        }
        for screen in &mut self.index.screens {
            screen.update(&self.simulator)?;
        }
        Ok(())
    }

    fn screen(&self, path: &[String], id: &str) -> Option<&vram::Screen> {
        let index = *self.index.views.get(path)?.screens.get(id)?;
        self.index.screens.get(index)
    }

    /// Current bus display contents, in address order. Raw ports are still
    /// available independently, even when the display has not been shown.
    pub fn vram(&self, path: &[String], id: &str) -> Option<String> {
        Some(self.screen(path, id)?.image())
    }

    pub(crate) fn vram_revision(&self, path: &[String], id: &str) -> Option<u64> {
        Some(self.screen(path, id)?.revision)
    }

    /// The receiver must exist even before it has a valid trigger. Keep this
    /// separate from a missing device or unsupported receiver layout.
    pub fn display_image(&self, path: &[String], id: &str) -> Option<Option<&[Option<Value>]>> {
        let index = *self.index.views.get(path)?.receivers.get(id)?;
        Some(self.index.receivers[index].image.as_deref())
    }

    pub(crate) fn received(&self, path: &[String], id: &str) -> Option<&[Option<Value>]> {
        self.display_image(path, id).flatten()
    }

    /// Width of a root pin or button accepted by `set_inputs`.
    pub fn input_width(&self, id: &str) -> Option<u8> {
        self.index.inputs.get(id).map(|&(_, width)| width)
    }

    /// Change one root pin or button and settle before the next stimulus.
    pub fn set(&mut self, id: &str, value: u32) -> Result<()> {
        self.set_inputs(&[(id, value)])
    }

    /// Validate all changes first and settle once for the entire stimulus.
    pub fn set_inputs(&mut self, inputs: &[(&str, u32)]) -> Result<()> {
        if inputs
            .iter()
            .any(|(id, _)| !self.index.inputs.contains_key(*id))
        {
            return Err("找不到输入端口".into());
        }
        self.apply_inputs(inputs, false)
    }

    /// Explicit SDK drives may target buttons and mouse channels inside
    /// instances. A regular input vector still names only root inputs.
    fn stimulus(&self, path: &[String], id: &str) -> Option<(Id, u8)> {
        let view = self.index.views.get(path)?;
        if let Some(&MouseSource(key, width)) = view.mouse_ports.get(id) {
            return Some((key, width));
        }
        if path.is_empty() {
            return self.index.inputs.get(id).copied();
        }
        Some((*view.buttons.get(id)?, 1))
    }

    pub fn drive_width(&self, path: &[String], id: &str) -> Option<u8> {
        self.stimulus(path, id).map(|(_, width)| width)
    }

    fn apply_inputs(&mut self, inputs: &[(&str, u32)], reset: bool) -> Result<()> {
        self.apply_stimuli(
            inputs.iter().map(|&(id, value)| (&[][..], id, value)),
            reset,
        )
    }

    pub fn set_stimuli<'a>(
        &mut self,
        inputs: impl Iterator<Item = (&'a [String], &'a str, u32)>,
    ) -> Result<()> {
        self.apply_stimuli(inputs, false)
    }

    fn apply_stimuli<'a>(
        &mut self,
        inputs: impl Iterator<Item = (&'a [String], &'a str, u32)>,
        reset: bool,
    ) -> Result<()> {
        let mut changes = BTreeMap::new();
        for (path, id, value) in inputs {
            let (key, width) = self.stimulus(path, id).ok_or("找不到输入端口")?;
            if width < 32 && value >= 1 << width {
                return Err("输入值超出位宽".into());
            }
            if changes.insert(key, value).is_some() {
                return Err("重复指定输入端口".into());
            }
        }
        if reset {
            self.simulator.reset();
            for display in &mut self.index.receivers {
                display.image = None;
            }
        }
        for (key, value) in changes {
            self.simulator.set_input(key, value);
        }
        self.settle()
    }

    /// Whether global oscillator ticks can advance this circuit.
    pub fn has_clocks(&self) -> bool {
        self.simulator.has_clocks()
    }

    /// Advance exactly one oscillator tick, which can be half a cycle.
    pub fn tick(&mut self) -> Result<()> {
        if !self.simulator.tick() {
            return Err("找不到时钟或尚未稳定".into());
        }
        self.settle()
    }

    /// Instance path contains placed component IDs from the selected root.
    pub fn port(&self, path: &[String], id: &str, port: usize) -> Option<Value> {
        let bus = self.index.views.get(path)?.ports.get(id)?.get(port)?;
        self.bus_value(*bus)
    }

    pub(crate) fn input_value(&self, id: &str) -> Option<Value> {
        self.simulator.input(self.index.inputs.get(id)?.0)
    }

    pub(crate) fn input(&self, id: &str) -> Option<u32> {
        self.input_value(id)?.number()
    }

    pub(crate) fn mouse(&self, path: &[String], id: &str) -> Option<&[MouseSource; 4]> {
        self.index.views.get(path)?.mice.get(id)
    }

    fn root_mouse_port(&self, id: &str) -> Option<MouseSource> {
        self.index.views.get(&[][..])?.mouse_ports.get(id).copied()
    }

    pub(crate) fn panel_value(&self, id: &str) -> Option<Value> {
        self.input_value(id)
            .or_else(|| self.simulator.input(self.root_mouse_port(id)?.0))
    }

    pub(crate) fn panel_drive(&self, id: &str, bits: &str) -> Option<PinDrive> {
        self.pin_drive(id, bits)
            .or_else(|| self.root_mouse_port(id)?.drive(bits))
    }

    // Set every bit before the next settle. Unknown bits on three-state pins
    // must remain unknown through a poke on a different bit and through refresh.
    pub(crate) fn pin_drive(&self, id: &str, bits: &str) -> Option<PinDrive> {
        let &(key, width) = self.index.inputs.get(id)?;
        if self.instrument(id) != Some("Input") || bits.len() != usize::from(width) {
            return None;
        }
        let mut known = 0;
        let mut unknown = 0;
        for (i, b) in bits.bytes().rev().enumerate() {
            match b {
                b'0' => (),
                b'1' => known |= 1u32 << i,
                b'x' => unknown |= 1u32 << i,
                _ => return None,
            }
        }
        if unknown != 0 && !self.index.three_state.contains(id) {
            return None;
        }
        Some(PinDrive {
            key,
            known,
            unknown,
        })
    }

    fn drive(
        &mut self,
        PinDrive {
            key,
            known,
            mut unknown,
        }: PinDrive,
    ) {
        // The simulator's public pin operations are a word drive and a bit
        // toggle (1 → X on a three-state pin). No propagation between them.
        self.simulator.set_input(key, known | unknown);
        while unknown != 0 {
            self.simulator
                .toggle_input(key, unknown.trailing_zeros() as u8);
            unknown &= unknown - 1;
        }
    }

    pub(crate) fn set_drives(&mut self, drives: impl IntoIterator<Item = PinDrive>) -> Result<()> {
        for drive in drives {
            self.drive(drive);
        }
        self.settle()
    }

    pub(crate) fn set_bits(&mut self, id: &str, bits: &str) -> Option<Result<()>> {
        self.drive(self.pin_drive(id, bits)?);
        Some(self.settle())
    }

    pub(crate) fn toggle_bit(&mut self, id: &str, bit: u8) -> Result<()> {
        let &(key, width) = self.index.inputs.get(id).ok_or("找不到输入端口")?;
        if bit >= width {
            return Err("超出引脚位宽".into());
        }
        self.simulator.toggle_input(key, bit);
        self.settle()
    }

    pub(crate) fn sheet_name(&self, path: &[String]) -> Option<&str> {
        Some(&self.index.views.get(path)?.name)
    }

    pub(crate) fn geometry(&self, path: &[String]) -> (&[Wire], &[Dot]) {
        let sheet = &self.index.views[path];
        (&sheet.wires, &sheet.dots)
    }

    pub(crate) fn display_ports(&self, id: &str) -> Option<&[PanelPort]> {
        Some(self.index.displays.get(id)?)
    }

    pub(crate) fn instrument(&self, id: &str) -> Option<&'static str> {
        self.index.instruments.get(id).copied()
    }

    /// Positions follow the same terminal order as port(). The reader has
    /// resolved layout, paired inputs and preset/clear defaults for this file.
    pub(crate) fn flip_flop_ports(&self, path: &[String], id: &str) -> Option<&[Point]> {
        Some(self.index.views.get(path)?.flip_flops.get(id)?.as_slice())
    }

    pub(crate) fn port_count(&self, path: &[String], id: &str) -> usize {
        self.index
            .views
            .get(path)
            .and_then(|v| v.ports.get(id))
            .map_or(0, Vec::len)
    }

    /// Restart the compiled snapshot with power-on memory, inputs and clocks.
    pub fn reset(&mut self) -> Result<()> {
        self.reset_with_inputs(&[])
    }

    /// Only real root pins accept direct input commands.
    pub fn is_input_pin(&self, id: &str) -> bool {
        self.instrument(id) == Some("Input") && self.index.inputs.contains_key(id)
    }

    /// The SDK may also initialize explicitly bound root mouse channels.
    pub fn accepts_initial(&self, id: &str) -> bool {
        self.is_input_pin(id) || self.root_mouse_port(id).is_some()
    }

    /// Reset before setting sources so an initially high input cannot create an edge.
    pub fn reset_with_inputs(&mut self, inputs: &[(&str, u32)]) -> Result<()> {
        if inputs.iter().any(|(id, _)| !self.accepts_initial(id)) {
            return Err("只能为根电路输入引脚或鼠标设定初值".into());
        }
        self.apply_inputs(inputs, true)
    }

    pub(crate) fn has_bank(&self) -> bool {
        !self.index.bank_writes.is_empty()
    }

    pub(crate) fn supports_bank_root(&self) -> bool {
        let views = &self.index.views;
        self.simulator.has_clocks()
            && views.values().any(|view| !view.banks.is_empty())
            && views
                .values()
                .all(|view| view.matrices.keys().all(|id| view.ports[id].len() != 2))
    }

    pub(crate) fn poke_clock(&mut self, path: &[String], id: &str) -> Option<Result<()>> {
        let key = *self.index.views.get(path)?.clocks.get(id)?;
        self.simulator.poke_clock(key);
        Some(self.settle())
    }

    pub(crate) fn button(&mut self, path: &[String], id: &str, down: bool) -> Result<()> {
        let key = self
            .index
            .views
            .get(path)
            .and_then(|v| v.buttons.get(id))
            .ok_or("找不到按钮")?;
        self.simulator.set_input(*key, u32::from(down));
        self.settle()
    }

    pub(crate) fn ram_size(&self, path: &[String], id: &str) -> Option<(u8, u8)> {
        let &(_, address, width) = self.index.views.get(path)?.rams.get(id)?;
        Some((address, width))
    }

    pub(crate) fn write_ram(
        &mut self,
        path: &[String],
        id: &str,
        address: u32,
        value: u32,
    ) -> Result<()> {
        let (ram, _, _) = self.index.views[path].rams[id];
        self.simulator.set_memory_word(ram, address, value);
        self.settle()
    }

    pub(crate) fn bus_value(&self, bus: usize) -> Option<Value> {
        self.simulator.port_value(*self.index.probes.get(&bus)?, 0)
    }

    /// Non-persistent display cells in row-major order, starting at top left.
    pub fn matrix_cells(&self, path: &[String], id: &str) -> Option<Vec<Bit>> {
        let view = self.index.views.get(path)?;
        let &rows = view.matrices.get(id)?;
        let columns = view
            .ports
            .get(id)?
            .iter()
            .map(|&bus| self.bus_value(bus))
            .collect::<Option<Vec<_>>>()?;
        Some(
            (0..rows)
                .rev()
                .flat_map(|bit| columns.iter().map(move |column| column.bit(bit)))
                .collect(),
        )
    }

    /// Non-persistent column matrices, top row first.
    pub fn matrix_rows(&self, path: &[String], id: &str) -> Option<Vec<String>> {
        let width = self.index.views.get(path)?.ports.get(id)?.len();
        if width == 0 {
            return None;
        }
        Some(
            self.matrix_cells(path, id)?
                .chunks(width)
                .map(|row| {
                    row.iter()
                        .map(|bit| match bit {
                            Bit::Zero => '0',
                            Bit::One => '1',
                            Bit::Unknown => 'x',
                            Bit::Error => 'e',
                        })
                        .collect()
                })
                .collect(),
        )
    }

    pub fn register_count(&self, path: &[String], id: &str) -> Option<usize> {
        Some(self.index.views.get(path)?.banks.get(id)?.len())
    }

    pub fn register(&self, path: &[String], id: &str, index: usize) -> Option<Value> {
        let word = self.index.views.get(path)?.banks.get(id)?.get(index)?;
        self.simulator.drive_value(*word, 0)
    }

    pub fn memory(&self, path: &[String], id: &str, address: u32) -> Option<u32> {
        let view = self.index.views.get(path)?;
        let (contents, bits) = match view.rams.get(id) {
            Some(&(ram, bits, _)) => (self.simulator.memory_contents(ram)?, bits),
            None => {
                let (rom, bits) = view.roms.get(id)?;
                (rom, *bits)
            }
        };
        if address >= 1 << bits {
            return None;
        }
        Some(contents.get(address))
    }
}

#[cfg(test)]
mod tests;
