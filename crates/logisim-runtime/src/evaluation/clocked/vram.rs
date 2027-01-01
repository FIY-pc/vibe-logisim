//! Sample a bus write in the solver's simultaneous storage phase. Counter
//! outputs may already have advanced by the time settle_compiled returns.
use super::build::{Builder, Bus, Origin, component};
use super::{Issue, admission};
use crate::Result;
use logisim_core::{Id, Kind, MemoryInterface};
use logisim_sim::Simulator;
use vibe_circuit_document::display::Vram;

pub(super) struct Inputs<'a> {
    pub spec: Vram,
    pub origin: Origin<'a>,
    pub ports: [Option<Bus>; 5],
}

pub(super) struct Screen {
    spec: Vram,
    latch: Option<Id>,
    previous: u32,
    // Update only the touched cell. A camera clones the wire image only
    // when emitting this occurrence, independently of the tick frequency.
    hex: Vec<u8>,
    pub(super) revision: u64,
}

fn digits(spec: Vram) -> usize {
    usize::from(spec.bits.div_ceil(4))
}

impl Screen {
    pub(super) fn layout(&self) -> (Vram, Option<Id>) {
        (self.spec, self.latch)
    }

    pub(super) fn image(&self) -> String {
        String::from_utf8(self.hex.clone()).expect("hexadecimal cell data")
    }

    pub(super) fn update(&mut self, sim: &Simulator) -> Result<()> {
        let Some(id) = self.latch else { return Ok(()) };
        let word = sim.memory_contents(id).ok_or("显存屏采样失败")?.get(0);
        // The same write is idempotent. Clear, including reset, also
        // restores the latch to zero so subsequent writes are observed.
        if self.previous == word {
            return Ok(());
        }
        self.previous = word;
        let bits = self.spec.bits;
        let payload = bits + self.spec.address_bits();
        if word == 0 {
            self.hex.fill(b'0');
        } else if word >> payload == 1 {
            let address = ((word & ((1 << payload) - 1)) >> bits) as usize;
            let n = digits(self.spec);
            let Some(cell) = self.hex.get_mut(address * n..(address + 1) * n) else {
                return Ok(());
            };
            let mut data = word & ((1 << bits) - 1);
            let mut changed = false;
            for digit in cell.iter_mut().rev() {
                let next = b"0123456789abcdef"[(data & 15) as usize];
                changed |= *digit != next;
                *digit = next;
                data >>= 4;
            }
            if !changed {
                return Ok(());
            }
        } else {
            return Ok(());
        }
        self.revision = self.revision.wrapping_add(1);
        Ok(())
    }
}

impl<'a> Builder<'a> {
    fn zero(&mut self, width: u8) -> Result<Bus> {
        let bus = self.bus(width);
        let mut c = component(Kind::Constant, width);
        c.constant = 0;
        self.add(c, &[bus])?;
        Ok(bus)
    }

    fn screen_ram(&mut self, [addr, data, we, clock, clear]: [Bus; 5]) -> Result<Id> {
        let mut ram = component(Kind::Ram, self.widths[data]);
        ram.memory.address_bits = self.widths[addr];
        ram.memory.interface = MemoryInterface::Separate;
        ram.memory.select_high = false;
        ram.memory.simple = false;
        let output = self.bus(ram.bits);
        let select = self.zero(1)?;
        self.add(ram, &[output, addr, data, select, clock, we, clear])
    }

    fn capture_word(&mut self, [addr, data, we, clock, clear]: [Bus; 5]) -> Result<Id> {
        // Native RAM stores all ones on invalid data and treats X on
        // Store as active. Pack Clr:WE:Addr:Data into its data input.
        // Known writes have prefix 01, invalid words 11. WE=0 holds,
        // while asynchronous clear takes priority and leaves an exact 0.
        let fields = [data, addr, we, clear];
        let width: u8 = fields.iter().map(|&bus| self.widths[bus]).sum();
        if width > 32 {
            return Err("显存屏写入信号超出位宽".into());
        }
        let mut pack = component(Kind::Splitter, width);
        pack.splitter.fanout = fields.len() as u8;
        let mut bit = 0;
        for (branch, &bus) in fields.iter().enumerate() {
            let end = bit + usize::from(self.widths[bus]);
            pack.splitter.mapping[bit..end].fill(Some(branch as u8));
            bit = end;
        }
        let word = self.bus(width);
        self.add(pack, &[word, data, addr, we, clear])?;
        let zero = self.zero(2)?;
        self.screen_ram([zero, word, we, clock, clear])
    }

    pub(super) fn install_screens(&mut self) -> std::result::Result<(), Issue> {
        // Prove the original terminals together with all other state in
        // this machine. The private packer is passive wiring, but showing
        // it to the proof would hide clock reuse and data path delays.
        let mut proof = self.timing_copy();
        // Only these output-only receivers can never feed another clock
        // domain. Never extend this allowance to real RAM or CPU storage.
        let displays_only = !proof
            .circuit
            .components
            .iter()
            .any(|part| part.kind.is_storage() || part.kind == Kind::Ram);
        for Inputs {
            spec,
            ports,
            origin,
        } in std::mem::take(&mut self.screens)
        {
            let latch = if let [Some(a), Some(d), Some(we), Some(clk), clear] = ports {
                let clear_proof = match clear {
                    Some(c) => c,
                    None => proof.zero(1)?,
                };
                let ram = proof.screen_ram([a, d, we, clk, clear_proof])?;
                proof.locations.insert(ram, origin);
                let clear = match clear {
                    Some(c) => c,
                    None => self.zero(1)?,
                };
                Some(self.capture_word([a, d, we, clk, clear])?)
            } else {
                // A permanently missing write signal leaves the screen blank.
                None
            };
            self.index.screens.push(Screen {
                spec,
                latch,
                previous: 0,
                hex: vec![b'0'; spec.cells() * digits(spec)],
                revision: 0,
            });
        }
        let mut sim = Simulator::default();
        sim.synchronize(&proof.circuit);
        admission::check(
            proof.circuit,
            &self.boundaries,
            &sim,
            &proof.locations,
            displays_only,
        )
    }
}
