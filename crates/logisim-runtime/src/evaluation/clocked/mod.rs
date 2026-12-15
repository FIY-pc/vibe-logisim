//! Opt-in stable-edge execution from an immutable document. This does not
//! replace the compatibility verifier or model intermediate delay events.
mod build;
mod design;
mod parts;

use crate::Result;
use logisim_core::{Component, Id, Point, Value};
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

#[derive(Default)]
struct Instance {
    ports: BTreeMap<String, Vec<usize>>,
    banks: BTreeMap<String, Vec<Id>>,
    rams: BTreeMap<String, (Id, u8)>,
}
#[derive(Default)]
struct Index {
    views: BTreeMap<Vec<String>, Instance>,
    inputs: BTreeMap<String, (Id, u8)>,
    probes: BTreeMap<usize, Id>,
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
        let sheets = design::load(source, root, register_file_library)?;
        let mut builder = build::Builder::default();
        builder.instantiate(&sheets, root, &mut vec![], BTreeMap::new())?;
        let mut simulator = Simulator::default();
        simulator.synchronize(&builder.circuit);
        let mut run = Self {
            simulator,
            index: builder.index,
        };
        run.settle()?;
        Ok(run)
    }

    fn settle(&mut self) -> Result<()> {
        self.simulator
            .settle_compiled()
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Change one root pin or button and settle before the next stimulus.
    pub fn set(&mut self, id: &str, value: u32) -> Result<()> {
        let &(key, width) = self.index.inputs.get(id).ok_or("找不到输入端口")?;
        if width < 32 && value >= 1 << width {
            return Err("输入值超出位宽".into());
        }
        self.simulator.set_input(key, value);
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
        self.simulator.port_value(*self.index.probes.get(bus)?, 0)
    }

    pub fn register(&self, path: &[String], id: &str, index: usize) -> Option<Value> {
        let word = self.index.views.get(path)?.banks.get(id)?.get(index)?;
        self.simulator.drive_value(*word, 0)
    }

    pub fn memory(&self, path: &[String], id: &str, address: u32) -> Option<u32> {
        let &(ram, bits) = self.index.views.get(path)?.rams.get(id)?;
        if address >= 1 << bits {
            return None;
        }
        Some(self.simulator.memory_contents(ram)?.get(address))
    }
}

#[cfg(test)]
mod tests;
