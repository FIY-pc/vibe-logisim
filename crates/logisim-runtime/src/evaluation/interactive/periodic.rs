//! A root with oscillators but no storage. Only the input assignment and
//! clock phase can affect its settled ports. Verify both against every
//! phase of the original simulation before using this for interactive ticks.
use super::{InputPin, Plan, Result};
use logisim_core::{Bit, Id, Kind, Value};
use logisim_sim::{Simulator, combinational::Source};
use std::collections::BTreeMap;

// Also bound the work needed to transfer elapsed time to a fresh session.
pub(super) fn period(mut periods: impl Iterator<Item = usize>) -> Result<usize> {
    periods.try_fold(1, |multiple, next| {
        if !(1..=32).contains(&next) {
            return Err("时钟周期超出加速范围".into());
        }
        (multiple..=32)
            .step_by(multiple)
            .find(|candidate| *candidate % next == 0)
            .ok_or_else(|| "时钟周期超出加速范围".into())
    })
}

pub(super) struct Periodic {
    simulator: Simulator,
    phase: usize,
}

impl Periodic {
    pub fn new(
        plan: &mut Plan,
        pins: &BTreeMap<String, InputPin>,
        count: usize,
    ) -> Result<(Self, usize)> {
        let mut cycles = Vec::new();
        for component in &mut plan.circuit.components {
            if component.kind == Kind::Clock {
                let settings = &component.sequential;
                cycles.push((settings.low_ticks + settings.high_ticks) as usize);
            } else if component.kind.is_sequential() {
                return Err("存储元件需要原版仿真".into());
            } else if component.kind == Kind::Pin && !component.output {
                let pin = pins.get(&component.label).ok_or("无法确认输入引脚")?;
                component.pin.three_state = pin.radix == 3;
            }
        }
        if cycles.len() != count || count == 0 {
            return Err("时钟数量不同".into());
        }
        let cycle = period(cycles.into_iter())?;
        let mut simulator = Simulator::default();
        simulator.synchronize(&plan.circuit);
        plan.timing.verify(&simulator)?;
        // A new simulator can have all default inputs and still have
        // pending component outputs, even with only clocks on the sheet.
        simulator
            .settle_compiled()
            .map_err(|_| "时序电路未能稳定")?;
        Ok((
            Self {
                simulator,
                phase: 0,
            },
            cycle,
        ))
    }

    pub fn evaluate(
        &mut self,
        inputs: &BTreeMap<(Id, usize), Value>,
        cycle: usize,
        index: usize,
    ) -> Result<()> {
        let sim = &mut self.simulator;
        let settle = |sim: &mut Simulator| sim.settle_compiled().map_err(|_| "时序电路未能稳定");
        let mut changed = false;
        for (&(id, _), &value) in inputs {
            if sim.input(id) == Some(value) {
                continue;
            }
            changed = true;
            if let Some(number) = value.number() {
                sim.set_input(id, number);
            } else {
                // The public simulator accepts known words, all unknown,
                // or a toggle at one bit. Set all bits before settling.
                sim.set_input_unknown(id);
                for bit in 0..value.width() {
                    match value.bit(bit) {
                        Bit::One => {
                            sim.toggle_input(id, bit);
                            sim.toggle_input(id, bit);
                        }
                        Bit::Zero => sim.toggle_input(id, bit),
                        _ => {}
                    }
                }
            }
            if sim.input(id) != Some(value) {
                return Err("时钟电路输入值不符".into());
            }
        }
        if changed {
            settle(sim)?;
        }
        // Only the residual phase matters between samples. A complete
        // cycle without new inputs leaves no state to restore.
        while self.phase != index % cycle {
            if !sim.tick() {
                return Err("时钟尚未稳定".into());
            }
            settle(sim)?;
            self.phase = (self.phase + 1) % cycle;
        }
        Ok(())
    }

    pub fn read(&self, source: &Source) -> Option<Bit> {
        self.simulator
            .drive_value(source.port.0, source.port.1)
            .map(|value| value.bit(source.bit))
    }
}

#[cfg(test)]
mod tests {
    use super::period;

    #[test]
    fn clocks_have_a_bounded_common_period() {
        assert_eq!(period([2, 3, 4, 6, 2].into_iter()).unwrap(), 12);
        assert_eq!(period([16, 32].into_iter()).unwrap(), 32);
        assert!(period([5, 7].into_iter()).is_err());
        assert!(period([33].into_iter()).is_err());
        assert!(period([0].into_iter()).is_err());
    }
}
