//! One new simulation per trace. ITA observes after every individual
//! event settles, even when several events have the same tick.
use super::{Evaluation, Result, Signal};
use logisim_core::{Bit, Id, Value};
use logisim_sim::{Simulator, combinational::Source};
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

fn read(simulator: &Simulator, sources: &[Source]) -> Result<Signal> {
    let mut bits = [Bit::Unknown; 32];
    for (bit, source) in bits.iter_mut().zip(sources) {
        *bit = simulator
            .drive_value(source.port.0, source.port.1)
            .ok_or("缺少观察端口的驱动值")?
            .bit(source.bit);
        if matches!(bit, Bit::Unknown | Bit::Error) {
            return Err("观察值未定义或冲突".into());
        }
    }
    Ok(Value::from_bits(bits.into_iter().take(sources.len())).into())
}

fn settle(simulator: &mut Simulator) -> Result<()> {
    simulator
        .settle_compiled()
        .map(|_| ())
        .map_err(|_| "时序电路未能稳定".into())
}

impl Evaluation {
    pub fn trace(
        &self,
        ticks: u32,
        inputs: &BTreeMap<String, u32>,
        watches: &[TraceWatch],
        events: &[InputEvent],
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
        for event in events {
            schedule
                .get_mut(event.tick as usize)
                .ok_or("输入事件超出范围")?
                .push((input(&event.input, event.value)?, event.value));
        }
        let mut signals = BTreeMap::new();
        for watch in watches {
            let bits = plan
                .ports
                .get(&watch.component)
                .and_then(|ports| ports.get(watch.port as usize))
                .filter(|bits| (1..=32).contains(&bits.len()))
                .ok_or("无法确认观察端口")?;
            let sources = bits
                .iter()
                .map(|bit| plan.drives.get(bit).copied())
                .collect::<Option<Vec<_>>>()
                .ok_or("观察端口悬空")?;
            if signals.insert(watch.key(), sources).is_some() {
                return Err("观察端口重复".into());
            }
        }
        let mut simulator = Simulator::default();
        simulator.synchronize(&plan.circuit);
        plan.timing.verify(&simulator)?;
        for (name, &value) in inputs {
            let id = input(name, value)?;
            if Some(id) == plan.timing.clock_pin && value != 0 {
                return Err("时钟初始为高时使用原版仿真".into());
            }
            simulator.set_input(id, value);
        }
        settle(&mut simulator)?;
        let mut samples = Vec::with_capacity(schedule.len());
        for (tick, changes) in schedule.into_iter().enumerate() {
            if tick != 0 && simulator.has_clocks() {
                if !simulator.tick() {
                    return Err("时钟尚未稳定".into());
                }
                settle(&mut simulator)?;
            }
            for (id, value) in changes {
                simulator.set_input(id, value);
                settle(&mut simulator)?;
            }
            let mut values = BTreeMap::new();
            for (name, sources) in &signals {
                values.insert(name.clone(), read(&simulator, sources)?);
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
