//! One new simulation per trace. ITA settles after every input batch,
//! including each single assignment sent as an individual event.
use super::{Evaluation, Plan, Result, Signal, terminals::Driver};
use logisim_core::{Circuit, Id};
use logisim_sim::Simulator;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Clone, Debug, Deserialize, Serialize, ts_rs::TS)]
pub struct TraceWatch {
    pub component: String,
    pub port: u32,
    /// Sample label; defaults to `component:port`.
    #[serde(default)]
    pub name: Option<String>,
}
#[derive(Clone, Debug, Deserialize, Serialize, ts_rs::TS)]
pub struct InputEvent {
    pub tick: u32,
    pub input: String,
    pub value: u32,
}
impl TraceWatch {
    pub fn key(&self) -> String {
        self.name
            .clone()
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| format!("{}:{}", self.component, self.port))
    }
}

#[derive(Serialize)]
pub struct Sample {
    tick: u32,
    oscillating: bool,
    signals: BTreeMap<String, Signal>,
}

fn settle(simulator: &mut Simulator, plan: &Plan) -> Result<()> {
    simulator
        .settle_compiled()
        .map_err(|_| "时序电路未能稳定")?;
    plan.check_rom(|src| {
        simulator
            .drive_value(src.port.0, src.port.1)
            .map(|v| v.bit(src.bit))
    })
}

impl Plan {
    pub(super) fn watches(&self, watches: &[TraceWatch]) -> Result<BTreeMap<String, Vec<Driver>>> {
        let mut signals = BTreeMap::new();
        for watch in watches {
            let bits = self
                .ports
                .get(&watch.component)
                .and_then(|ports| ports.get(watch.port as usize))
                .filter(|bits| (1..=32).contains(&bits.len()))
                .ok_or("无法确认观察端口")?;
            let sources = bits
                .iter()
                .map(|bit| match self.drives.driver(bit) {
                    Driver::Floating => Err("观察端口悬空"),
                    source => Ok(source),
                })
                .collect::<std::result::Result<Vec<_>, _>>()?;
            if signals.insert(watch.key(), sources).is_some() {
                return Err("观察端口重复".into());
            }
        }
        Ok(signals)
    }

    // A temporary program clears all remaining words. It belongs to this
    // trace alone, including when the same revision is checked concurrently.
    fn programmed(&self, target: &str, words: &[u32]) -> Result<Circuit> {
        let id = *self.roms.get(target).ok_or("程序目标不是当前电路的 ROM")?;
        let mut circuit = self.circuit.clone();
        let rom = circuit
            .components
            .iter_mut()
            .find(|c| c.id == id)
            .ok_or("找不到程序 ROM")?;
        if rom.memory.address_bits > 12 || words.len() > 1 << rom.memory.address_bits {
            return Err("临时程序或 ROM 超出原版装入范围".into());
        }
        rom.memory.contents = super::model::memory_image(words, rom.bits)?;
        Ok(circuit)
    }
}

impl Evaluation {
    pub fn trace(
        &self,
        ticks: u32,
        inputs: &BTreeMap<String, u32>,
        watches: &[TraceWatch],
        events: &[InputEvent],
        program: Option<(&str, &[u32])>,
    ) -> Result<Vec<Sample>> {
        self.trace_batches(
            ticks,
            inputs,
            watches,
            events
                .iter()
                .map(|e| (e.tick, vec![(e.input.as_str(), e.value)])),
            program,
        )
    }

    pub fn trace_batches<'a>(
        &self,
        ticks: u32,
        inputs: &BTreeMap<String, u32>,
        watches: &[TraceWatch],
        events: impl IntoIterator<Item = (u32, Vec<(&'a str, u32)>)>,
        program: Option<(&str, &[u32])>,
    ) -> Result<Vec<Sample>> {
        let plan = &self.plan;
        if inputs.len() != plan.inputs.len() || ticks > 10_000 {
            return Err("输入引脚或时长不匹配".into());
        }
        let input = |name: &str, value| -> Result<Id> {
            let &(id, width) = plan.inputs.get(name).ok_or("缺少引脚输入")?;
            if width < 32 && value >= 1 << width {
                return Err("输入值超出位宽".into());
            }
            Ok(id)
        };
        let mut schedule = vec![Vec::new(); ticks as usize + 1];
        for (tick, batch) in events {
            if batch.is_empty() {
                return Err("输入事件不能为空".into());
            }
            if batch.len() > 1
                && let Some(reason) = &plan.batch_error
            {
                return Err(reason.clone());
            }
            let values = batch
                .into_iter()
                .map(|(name, value)| Ok((input(name, value)?, value)))
                .collect::<Result<Vec<_>>>()?;
            schedule
                .get_mut(tick as usize)
                .ok_or("输入事件超出范围")?
                .push(values);
        }
        let signals = plan.watches(watches)?;
        let mut simulator = Simulator::default();
        if let Some((target, words)) = program {
            simulator.synchronize(&plan.programmed(target, words)?);
        } else {
            simulator.synchronize(&plan.circuit);
        }
        plan.timing.verify(&simulator)?;
        for (name, &value) in inputs {
            let id = input(name, value)?;
            if Some(id) == plan.timing.clock_pin && value != 0 {
                return Err("时钟初始为高时使用原版仿真".into());
            }
            simulator.set_input(id, value);
        }
        settle(&mut simulator, plan)?;
        let mut samples = Vec::with_capacity(schedule.len());
        let mut cache = plan.drives.cache();
        for (tick, changes) in schedule.into_iter().enumerate() {
            if tick != 0 && simulator.has_clocks() {
                if !simulator.tick() {
                    return Err("时钟尚未稳定".into());
                }
                settle(&mut simulator, plan)?;
            }
            for batch in changes {
                for (id, value) in batch {
                    simulator.set_input(id, value);
                }
                settle(&mut simulator, plan)?;
            }
            let mut values = BTreeMap::new();
            cache.fill(None);
            for (name, sources) in &signals {
                let signal = plan.signal(sources, &mut cache, |src| {
                    simulator
                        .drive_value(src.port.0, src.port.1)
                        .map(|value| value.bit(src.bit))
                })?;
                values.insert(name.clone(), signal);
            }
            samples.push(Sample {
                tick: tick as u32,
                oscillating: false,
                signals: values,
            });
        }
        Ok(samples)
    }
}
