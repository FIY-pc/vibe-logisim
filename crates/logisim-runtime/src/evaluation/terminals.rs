//! Wire values combine all attached output drives. Isolated checks restrict
//! shared and releasable drives to terminal networks. Interactive runs also
//! check every consumer against the original runtime on every assignment.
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

    // Sources are added in component id, port and bit order, the same
    // canonical order used by the compiled circuit.
    pub fn sources(&self, net: &u32) -> &[Source] {
        if let Some(source) = self.single.get(net) {
            std::slice::from_ref(source)
        } else if let Some(&i) = self.shared.get(net) {
            &self.groups[i]
        } else {
            &[]
        }
    }

    pub fn resolve(
        &self,
        driver: Driver,
        cache: &mut [Option<Bit>],
        drive: impl Fn(&Source) -> Result<Bit>,
    ) -> Result<Bit> {
        let i = match driver {
            Driver::Floating => return Ok(Bit::Unknown),
            Driver::Single(source) => return drive(&source),
            Driver::Shared(i) => i,
        };
        if let Some(value) = cache[i] {
            return Ok(value);
        }
        let mut value = Bit::Unknown;
        for source in &self.groups[i] {
            let next = drive(source)?;
            if value == Bit::Unknown {
                value = next;
            } else if next != Bit::Unknown && next != value {
                value = Bit::Error;
            }
        }
        cache[i] = Some(value);
        Ok(value)
    }

    pub fn cache(&self) -> Vec<Option<Bit>> {
        vec![None; self.groups.len()]
    }
}

impl Plan {
    pub(super) fn drive(
        &self,
        source: &Source,
        read: impl Fn(&Source) -> Option<Bit>,
        unknown_input: bool,
    ) -> Result<Bit> {
        let value = read(source).ok_or("缺少输出驱动值")?;
        if let Some((control, off)) = self.disabled.get(&source.port.0) {
            let level = read(control).ok_or("无法确认使能端")?;
            if !matches!(level, Bit::Zero | Bit::One) || (level == *off) != (value == Bit::Unknown)
            {
                return Err("三态输出与使能不一致".into());
            }
        } else if value == Bit::Unknown && !unknown_input {
            // Without an explicit x only a disabled driver may release a line.
            return Err("驱动值未定义".into());
        }
        Ok(value)
    }

    pub(super) fn signal(
        &self,
        sources: &[Driver],
        cache: &mut [Option<Bit>],
        read: impl Fn(&Source) -> Option<Bit>,
    ) -> Result<Signal> {
        let drive = |source: &Source| -> Result<Bit> {
            let value = self.drive(source, &read, false)?;
            if value == Bit::Error {
                return Err("驱动值错误".into());
            }
            Ok(value)
        };
        let mut bits = [Bit::Unknown; 32];
        for (bit, source) in bits.iter_mut().zip(sources) {
            *bit = self.drives.resolve(*source, cache, drive)?;
        }
        Ok(Value::from_bits(bits.into_iter().take(sources.len())).into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use Bit::{Error, One, Unknown, Zero};

    #[test]
    fn shared_bus_keeps_each_drive_and_resolves_once_per_assignment() {
        let mut drives = Drives::default();
        let sources = [1, 2, 3].map(|id| Source {
            port: (id, 0),
            bit: 0,
        });
        for source in sources {
            drives.add(7, source);
        }
        assert_eq!(drives.sources(&7), &sources);
        let wire = drives.driver(&7);
        for (pins, expected) in [
            ([Unknown, Unknown, Unknown], Unknown),
            ([Unknown, One, Unknown], One),
            ([Zero, Unknown, Zero], Zero),
            ([One, One, Zero], Error),
            ([Zero, One, Unknown], Error),
            ([Error, One, Zero], Error),
        ] {
            let mut cache = drives.cache();
            let result = drives.resolve(wire, &mut cache, |s| Ok(pins[s.port.0 as usize - 1]));
            assert_eq!(result, Ok(expected));
            assert_eq!(
                drives.resolve(wire, &mut cache, |_| unreachable!()),
                Ok(expected)
            );
        }
        let mut cache = drives.cache();
        let incomplete = drives.resolve(wire, &mut cache, |source| {
            if source.port.0 == 3 {
                Err("missing".into())
            } else {
                Ok(One)
            }
        });
        assert!(incomplete.is_err());
        assert_eq!(cache, vec![None]);
    }
}
