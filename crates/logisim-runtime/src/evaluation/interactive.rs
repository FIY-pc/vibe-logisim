//! A root without storage, operated by component id. The drawing may have unnamed
//! pins or duplicate labels. The synthetic labels below stay in the plan.
mod periodic;
use super::{
    Plan, Result, checked_netlist,
    hierarchy::{Instance, PortNets},
    model::{InputGroups, Netlist, Part},
    projection,
    terminals::Driver,
};
use logisim_core::{Bit, Value};
use logisim_sim::combinational::{Evaluator, Source};
use periodic::Periodic;
use std::collections::{BTreeMap, BTreeSet};
use vibe_circuit_document::Revision;

// Sorted component ids determine the order shared with CircuitSession.
// Every input is a digit in the assignment, with x following 0 and 1 for
// a three-state pin. Unrelated pins keep their digits on a single edit.
const LEVELS: [&str; 3] = ["0", "1", "x"];

pub(crate) struct InputPin {
    pub bounds: [i32; 4],
    pub width: u8,
    radix: usize,
    stride: usize,
}

impl InputPin {
    fn digit(&self, index: usize) -> usize {
        index / self.stride % self.radix
    }

    pub fn level(&self, index: usize) -> &'static str {
        LEVELS[self.digit(index)]
    }

    pub fn set(&self, index: usize, level: &str) -> Option<usize> {
        let digit = LEVELS[..self.radix].iter().position(|&v| v == level)?;
        Some(index - self.digit(index) * self.stride + digit * self.stride)
    }

    pub fn initial(&self) -> String {
        (if self.radix == 3 { "x" } else { "0" }).repeat(usize::from(self.width))
    }

    pub fn stimulus(&self, bits: &str) -> Option<String> {
        if bits.len() != usize::from(self.width)
            || !bits.bytes().all(|b| matches!(b, b'0' | b'1' | b'x'))
        {
            return None;
        }
        // Pin.setValue on a two-state input clears just the unknown bits.
        Some(if self.radix == 2 {
            bits.replace('x', "0")
        } else {
            bits.to_owned()
        })
    }

    pub fn next(&self, bit: u8) -> Option<u8> {
        Some(match bit {
            b'0' => b'1',
            b'1' if self.radix == 3 => b'x',
            b'1' | b'x' => b'0',
            _ => return None,
        })
    }

    pub fn poke(&self, index: usize) -> usize {
        let digit = self.digit(index);
        index - digit * self.stride + (digit + 1) % self.radix * self.stride
    }
}

enum Engine {
    Logic(Evaluator),
    Periodic(Box<Periodic>),
}

type Levels = BTreeMap<String, Vec<String>>;

pub(crate) struct InputValues {
    pub root: Levels,
    pub views: BTreeMap<Vec<String>, Levels>,
}

pub(crate) struct InputPlan {
    pub period: usize,
    pub circuits: Vec<InputCircuit>,
    pub layout: Option<InputLayout>,
    pub resume_trace: bool,
    pub resume_reset: bool,
}

pub(crate) struct InputCircuit {
    pub views: BTreeMap<Vec<String>, Instance>,
    plan: Plan,
    engine: Engine,
    pub pins: BTreeMap<String, InputPin>,
    pub clocks: BTreeSet<String>,
    pub period: usize,
    pub combinations: usize,
}

/// Map a drawing to independent regions of the root. The native
/// worker proposes a partition. Check it against every terminal bit before
/// using it to combine drawings from different input assignments.
#[derive(Default)]
pub(crate) struct InputLayout {
    pub components: BTreeMap<String, usize>,
    // Only explicitly reported, terminal-free bundles have no owner.
    pub wires: BTreeMap<[i32; 4], Option<usize>>,
    pub dots: BTreeMap<[i32; 2], Option<usize>>,
}

impl InputLayout {
    fn partition(groups: InputGroups, parts: Vec<Part>) -> Result<(Vec<Vec<Part>>, Self)> {
        if groups.components.len() != parts.len() {
            return Err("分组与元件数量不同".into());
        }
        let mut layout = InputLayout::default();
        let mut nets = BTreeMap::new();
        let mut indices = BTreeMap::new();
        let mut regions = Vec::new();
        for part in parts {
            let group = groups.components.get(&part.id).ok_or("元件未分组")?;
            let region = *indices.entry(group).or_insert_with(|| {
                regions.push(Vec::new());
                regions.len() - 1
            });
            for end in &part.ends {
                if !(1..=32).contains(&end.bits.len()) {
                    return Err("端口宽度不正确".into());
                }
                for &net in &end.bits {
                    if nets
                        .insert(net, region)
                        .is_some_and(|owner| owner != region)
                    {
                        return Err("不同分组共享网络".into());
                    }
                }
            }
            if layout.components.insert(part.id.clone(), region).is_some() {
                return Err("分组元件重复".into());
            }
            regions[region].push(part);
        }
        let mut add = |[x, y, u, v]: [i32; 4], region| -> Result<()> {
            if layout.wires.insert([x, y, u, v], region).is_some() {
                return Err("连线重复".into());
            }
            for point in [[x, y], [u, v]] {
                if layout
                    .dots
                    .insert(point, region)
                    .is_some_and(|owner| owner != region)
                {
                    return Err("不同分组共享结点".into());
                }
            }
            Ok(())
        };
        for (x, y, u, v, net) in groups.wires {
            let &region = nets.get(&net).ok_or("连线未接到元件")?;
            add([x, y, u, v], Some(region))?;
        }
        for wire in groups.loose {
            add(wire, None)?;
        }
        Ok((regions, layout))
    }
}

impl InputCircuit {
    pub(crate) const MAX_PINS: usize = 4;

    pub fn compile(revision: &Revision, root: &str, bytes: &[u8], hash: &str) -> Result<InputPlan> {
        let ids = revision.circuits().map_err(|e| e.to_string())?;
        let netlist = checked_netlist(bytes, ids, hash)?;
        Self::assemble(netlist, root, false)
    }

    pub fn builtin(design: &crate::builtin::Design) -> Result<InputPlan> {
        let netlist = Netlist::builtin(design)?;
        Self::assemble(netlist, &design.root.0.circuit.name, true)
    }

    fn assemble(mut netlist: Netlist, root: &str, local: bool) -> Result<InputPlan> {
        let resume_trace = netlist.resume_trace;
        let Some(groups) = netlist.input_groups.take() else {
            let circuit = Self::region(&mut netlist, root, local)?;
            return Ok(InputPlan {
                period: circuit.period,
                circuits: vec![circuit],
                layout: None,
                resume_trace,
                resume_reset: netlist.resume_reset,
            });
        };
        // A root instance belongs to one region with all its terminals.
        // Keep the child definitions so expand() gives each occurrence its
        // own nets and binds its ports by the original loader's pin ids.
        let parts = netlist.circuits.remove(root).ok_or("电路不存在")?;
        if !local
            && parts
                .iter()
                .flat_map(|p| &p.ends)
                .any(|e| e.bits.len() != 1)
        {
            return Err("多位连接需要原版仿真".into());
        }
        let (regions, layout) = InputLayout::partition(groups, parts)?;
        let mut circuits = Vec::with_capacity(regions.len());
        for parts in regions {
            netlist.circuits.insert(root.into(), parts);
            circuits.push(Self::region(&mut netlist, root, local)?);
        }
        // The compatibility session must be able to restore all oscillator
        // phases together, even if the regions have different periods.
        let period = periodic::period(circuits.iter().map(|c| c.period))?;
        Ok(InputPlan {
            period,
            circuits,
            layout: Some(layout),
            resume_trace,
            resume_reset: netlist.resume_reset,
        })
    }

    fn region(netlist: &mut Netlist, root: &str, local: bool) -> Result<Self> {
        let mut pins = BTreeMap::new();
        let mut clocks = BTreeSet::new();
        for part in netlist.circuits.get_mut(root).ok_or("电路不存在")? {
            if part.factory == "com.cburch.logisim.std.wiring.Clock" {
                clocks.insert(part.id.clone());
                continue;
            }
            if part.factory != "com.cburch.logisim.std.wiring.Pin" {
                continue;
            }
            let [end] = part.ends.as_slice() else {
                return Err("引脚端口不匹配".into());
            };
            if end.direction == "output" {
                if !(1..=32).contains(&end.bits.len())
                    || (!local && end.bits.len() != 1)
                    || part.attr("pull") != Some("none")
                {
                    return Err("输入需要原版仿真".into());
                }
                let radix = match part.attr("tristate") {
                    Some("false") => 2,
                    Some("true") => 3,
                    _ => return Err("无法确定三态属性".into()),
                };
                pins.insert(
                    part.id.clone(),
                    InputPin {
                        bounds: part.poke.ok_or("未确认引脚范围")?,
                        width: end.bits.len() as u8,
                        radix,
                        stride: 1,
                    },
                );
            }
            part.attrs.insert("label".into(), part.id.clone());
        }
        let mut expanded = netlist.expand_views(root, true)?;
        let views = std::mem::take(&mut expanded.views);
        let mut plan = projection::compile(expanded, projection::Mode::Interactive)?;
        if (!local && pins.len() > Self::MAX_PINS) || !pins.keys().eq(plan.inputs.keys()) {
            return Err("需要原版仿真".into());
        }
        let (engine, period) = if clocks.is_empty() {
            if plan.timing.stateful {
                return Err("时序电路需要原版仿真".into());
            }
            (Engine::Logic(plan.compiled.evaluator()), 1)
        } else {
            // An older bridge can verify individual ticks but would
            // silently pause the live clock on a request for a trace.
            if !netlist.resume_clock {
                return Err("兼容桥不支持恢复运行中的时钟".into());
            }
            let (simulator, period) = Periodic::new(&mut plan, &pins, clocks.len())?;
            (Engine::Periodic(Box::new(simulator)), period)
        };
        let mut combinations = period;
        // Only the original reader supplies a table enumerating input
        // combinations. Native runs store the actual bits of each pin.
        if !local {
            for pin in pins.values_mut() {
                pin.stride = combinations;
                combinations = combinations
                    .checked_mul(pin.radix)
                    .filter(|&n| n <= usize::MAX / 2)
                    .ok_or("同一组输入过多，需要兼容运行时")?;
            }
            if plan.ports.len() * combinations > 512 {
                return Err("输入画面超出加速范围".into());
            }
        }
        Ok(Self {
            views,
            combinations,
            engine,
            plan,
            period,
            pins,
            clocks,
        })
    }

    /// Evaluate every port including internal gates, not only output pins.
    /// A floating bit or an incomplete evaluation rejects the run.
    pub fn evaluate(
        &mut self,
        index: usize,
        levels: &BTreeMap<String, String>,
    ) -> Result<InputValues> {
        let plan = &self.plan;
        let mut inputs = BTreeMap::new();
        for (name, &(id, bits)) in &plan.inputs {
            let value = levels.get(name).ok_or("缺少输入引脚")?;
            if value.len() != usize::from(bits)
                || !value.bytes().all(|b| matches!(b, b'0' | b'1' | b'x'))
            {
                return Err("输入位数或格式不符".into());
            }
            inputs.insert(
                (id, 0),
                Value::from_bits(value.bytes().rev().map(|b| match b {
                    b'0' => Bit::Zero,
                    b'1' => Bit::One,
                    _ => Bit::Unknown,
                })),
            );
        }
        let has_unknown = inputs.values().any(|v| v.contains(Bit::Unknown));
        let evaluator = match &mut self.engine {
            Engine::Periodic(clock) => {
                clock.evaluate(&inputs, self.period, index)?;
                return Self::observe(plan, &self.views, has_unknown, |source| clock.read(source));
            }
            Engine::Logic(evaluator) => evaluator,
        };
        evaluator
            .evaluate_cached(|port| inputs.get(&port).copied())
            .map_err(|_| "不能确定所有驱动值")?;
        Self::observe(plan, &self.views, has_unknown, |source| {
            evaluator
                .value(source.port)
                .or_else(|| inputs.get(&source.port).copied())
                .map(|value| value.bit(source.bit))
        })
    }

    fn observe(
        plan: &Plan,
        views: &BTreeMap<Vec<String>, Instance>,
        has_unknown: bool,
        read: impl Fn(&Source) -> Option<Bit>,
    ) -> Result<InputValues> {
        plan.check_rom(&read)?;
        let mut cache = plan.drives.cache();
        // A pin retains its stimulus even if the wire reads E. Gate
        // inputs are resolved by logisim-rs. Resolve independently here
        // for display, checking against the native picture before use.
        let drive = |source: &Source| -> Result<Bit> {
            let value = plan.drive(source, &read, has_unknown)?;
            if value == Bit::Error
                && !has_unknown
                && !plan.drives.has_shared()
                && plan.disabled.is_empty()
            {
                return Err("驱动值错误".into());
            }
            Ok(value)
        };
        let mut levels = |nets: &PortNets| -> Result<Levels> {
            let mut components = BTreeMap::new();
            for (id, ports) in nets {
                let mut values = Vec::with_capacity(ports.len());
                for nets in ports {
                    let mut value = String::with_capacity(nets.len());
                    for net in nets.iter().rev() {
                        let driver = plan.drives.driver(net);
                        if matches!(driver, Driver::Floating) {
                            return Err("端口悬空".into());
                        }
                        value.push(match plan.drives.resolve(driver, &mut cache, drive)? {
                            Bit::Zero => '0',
                            Bit::One => '1',
                            Bit::Unknown => 'x',
                            Bit::Error => 'E',
                        });
                    }
                    values.push(value);
                }
                components.insert(id.clone(), values);
            }
            Ok(components)
        };
        Ok(InputValues {
            root: levels(&plan.ports)?,
            views: views
                .iter()
                .map(|(path, view)| Ok((path.clone(), levels(&view.ports)?)))
                .collect::<Result<_>>()?,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reject_separate_groups_that_share_a_bit_or_a_wire_endpoint() {
        let part = |id: &str, bit: u32| {
            serde_json::from_value(serde_json::json!({
                "id": id, "name": "Pin", "factory": "pin", "attrs": {},
                "ends": [{"direction": "output", "bits": [bit]}]
            }))
            .unwrap()
        };
        let split = |bit, start, loose| {
            let groups = InputGroups {
                components: [("a".into(), 1), ("b".into(), 2)].into(),
                wires: vec![(0, 0, 10, 0, 1), (start, 0, 30, 0, bit)],
                loose,
            };
            InputLayout::partition(groups, vec![part("a", 1), part("b", bit)])
        };
        assert!(split(2, 20, vec![]).is_ok());
        assert!(split(1, 20, vec![]).is_err());
        assert!(split(2, 10, vec![]).is_err());
        let (_, layout) = split(2, 20, vec![[40, 0, 50, 0]]).unwrap();
        assert_eq!(layout.wires[&[40, 0, 50, 0]], None);
        assert!(split(2, 20, vec![[30, 0, 40, 0]]).is_err());
        assert!(split(2, 20, vec![[0, 0, 10, 0]]).is_err());
    }
}
