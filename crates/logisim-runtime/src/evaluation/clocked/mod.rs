//! Opt-in stable-edge execution from an immutable document. This does not
//! replace the compatibility verifier or model intermediate delay events.
mod build;
mod design;
mod parts;

use crate::Result;
use logisim_core::{Bit, Component, Id, Point, Value};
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
    Bank,
    WideOr(u8, u8),
}

type Wire = ([i32; 4], usize);
type Dot = ([i32; 2], usize);
type PanelPort = (String, u8, bool);

#[derive(Default)]
struct Instance {
    name: String,
    wires: Vec<Wire>,
    dots: Vec<Dot>,
    buttons: BTreeMap<String, Id>,
    clocks: BTreeMap<String, Id>,
    ports: BTreeMap<String, Vec<usize>>,
    matrices: BTreeMap<String, u8>,
    receivers: BTreeMap<String, usize>,
    banks: BTreeMap<String, Vec<Id>>,
    rams: BTreeMap<String, (Id, u8, u8)>,
    roms: BTreeMap<String, (logisim_core::MemoryContents, u8)>,
}
#[derive(Default)]
struct Index {
    displays: BTreeMap<String, Vec<PanelPort>>,
    instruments: BTreeMap<String, &'static str>,
    views: BTreeMap<Vec<String>, Instance>,
    inputs: BTreeMap<String, (Id, u8)>,
    probes: BTreeMap<usize, Id>,
    bank_writes: Vec<[usize; 3]>,
    receivers: Vec<Receiver>,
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
        let sheets = design::load(source, root, register_file_library)?;
        let mut builder = build::Builder::default();
        builder.instantiate(&sheets, root, &mut vec![], BTreeMap::new())?;
        if !builder.index.bank_writes.is_empty() && !builder.clocks.dedicated() {
            return Err("时钟与其他信号共用路径，需要原版传播".into());
        }
        let mut simulator = Simulator::default();
        simulator.synchronize(&builder.circuit);
        let mut run = Self {
            simulator,
            index: builder.index,
        };
        for (id, bits) in pins {
            let &(key, width) = run.index.inputs.get(id).ok_or("找不到待恢复的输入")?;
            if run.instrument(id) != Some("Input")
                || bits.len() != usize::from(width)
                || !bits.bytes().all(|b| matches!(b, b'0' | b'1'))
            {
                return Err("输入值与引脚不匹配".into());
            }
            run.simulator
                .set_input(key, u32::from_str_radix(bits, 2).map_err(|_| "无效输入")?);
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
        Ok(())
    }

    pub(crate) fn received(&self, path: &[String], id: &str) -> Option<&[Option<Value>]> {
        let index = *self.index.views.get(path)?.receivers.get(id)?;
        self.index.receivers[index].image.as_deref()
    }

    /// Change one root pin or button and settle before the next stimulus.
    pub fn set(&mut self, id: &str, value: u32) -> Result<()> {
        self.set_inputs(&[(id, value)])
    }

    /// Validate all changes first and settle once for the entire stimulus.
    pub fn set_inputs(&mut self, inputs: &[(&str, u32)]) -> Result<()> {
        let mut changes = BTreeMap::new();
        for &(id, value) in inputs {
            let &(key, width) = self.index.inputs.get(id).ok_or("找不到输入端口")?;
            if width < 32 && value >= 1 << width {
                return Err("输入值超出位宽".into());
            }
            if changes.insert(key, value).is_some() {
                return Err("重复指定输入端口".into());
            }
        }
        for (key, value) in changes {
            self.simulator.set_input(key, value);
        }
        self.settle()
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

    pub(crate) fn input(&self, id: &str) -> Option<u32> {
        self.simulator.input(self.index.inputs.get(id)?.0)?.number()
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

    pub(crate) fn port_count(&self, path: &[String], id: &str) -> usize {
        self.index
            .views
            .get(path)
            .and_then(|v| v.ports.get(id))
            .map_or(0, Vec::len)
    }

    pub(crate) fn reset(&mut self) -> Result<()> {
        self.simulator.reset();
        for display in &mut self.index.receivers {
            display.image = None;
        }
        self.settle()
    }

    // All selectable definitions have to belong to this simulation. A
    // standalone view would require a second, independent state.
    pub(crate) fn supports_workspace(&self, definitions: usize) -> bool {
        let views = &self.index.views;
        self.simulator.has_clocks()
            && views.values().any(|view| !view.banks.is_empty())
            && views
                .values()
                .map(|view| &view.name)
                .collect::<std::collections::BTreeSet<_>>()
                .len()
                == definitions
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
