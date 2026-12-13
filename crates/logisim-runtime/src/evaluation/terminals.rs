//! An output pin or trace probe reads the resolved wire, not the value a
//! particular source is trying to put on it. Only terminal networks may
//! have more than one driver or a driver that can release its output.
use super::{Plan, Result, Signal};
use logisim_core::{Bit, Value};
use logisim_sim::combinational::Source;
use std::collections::BTreeMap;

/// The compact source of one bit. Multiple output pins can watch the same
/// shared bus without copying its drivers or resolving them repeatedly.
#[derive(Clone, Copy)]
pub(super) enum Driver {
    Floating,
    Single(Source),
    Shared(usize),
}

#[derive(Default)]
pub(super) struct Drives {
    pub single: BTreeMap<u32, Source>,
    shared: BTreeMap<u32, usize>,
    groups: Vec<Vec<Source>>,
}

impl Drives {
    pub fn add(&mut self, net: u32, source: Source) {
        if let Some(&i) = self.shared.get(&net) {
            self.groups[i].push(source);
        } else if let Some(other) = self.single.remove(&net) {
            self.shared.insert(net, self.groups.len());
            self.groups.push(vec![other, source]);
        } else {
            self.single.insert(net, source);
        }
    }

    pub fn has_shared(&self) -> bool {
        !self.groups.is_empty()
    }

    pub fn driver(&self, net: &u32) -> Driver {
        if let Some(&source) = self.single.get(net) {
            Driver::Single(source)
        } else if let Some(&i) = self.shared.get(net) {
            Driver::Shared(i)
        } else {
            Driver::Floating
        }
    }

    pub fn cache(&self) -> Vec<Option<Bit>> {
        vec![None; self.groups.len()]
    }
}

impl Plan {
    pub(super) fn signal(
        &self,
        sources: &[Driver],
        cache: &mut [Option<Bit>],
        read: impl Fn(&Source) -> Option<Bit>,
    ) -> Result<Signal> {
        let drive = |source: &Source| {
            let value = read(source).ok_or("缺少输出驱动值")?;
            if let Some((control, off)) = self.disabled.get(&source.port.0) {
                let level = read(control).ok_or("无法确认使能端")?;
                if !matches!(level, Bit::Zero | Bit::One)
                    || (level == *off) != (value == Bit::Unknown)
                {
                    return Err("三态输出与使能不一致");
                }
            } else if value == Bit::Unknown {
                // Only a confirmed disabled driver may release a line.
                return Err("驱动值未定义");
            }
            if value == Bit::Error {
                return Err("驱动值错误");
            }
            Ok(value)
        };
        let mut bits = [Bit::Unknown; 32];
        for (bit, source) in bits.iter_mut().zip(sources) {
            *bit = match *source {
                Driver::Floating => Bit::Unknown,
                Driver::Single(src) => drive(&src)?,
                Driver::Shared(i) => {
                    if let Some(value) = cache[i] {
                        value
                    } else {
                        let mut value = Bit::Unknown;
                        for source in &self.drives.groups[i] {
                            let next = drive(source)?;
                            if value == Bit::Unknown {
                                value = next;
                            } else if next != Bit::Unknown && next != value {
                                value = Bit::Error;
                            }
                        }
                        cache[i] = Some(value);
                        value
                    }
                }
            };
        }
        Ok(Value::from_bits(bits.into_iter().take(sources.len())).into())
    }
}
