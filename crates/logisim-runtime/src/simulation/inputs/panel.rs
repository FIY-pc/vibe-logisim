//! A standalone combinational run can drive native root pins together.
//! If a compatibility runtime is available it still owns the panel, so
//! subsequent commands or navigation cannot lose a binding on handover.
use super::{Action, Circuit, Command, Inputs, Peripheral, RawFrame};
use crate::simulation::{Code, SimError, model::PeripheralPin};

impl Inputs {
    pub(in crate::simulation) fn request(
        &mut self,
        action: &Action,
        standalone: Option<&[Circuit]>,
    ) -> Result<Option<RawFrame>, SimError> {
        let (Some(sheets), Action::Command(command)) = (standalone, action) else {
            return Ok(self.apply(action));
        };
        match command {
            Command::Peripheral {
                generation,
                display,
                commit,
                pins,
            } => {
                if !display.is_empty() || !commit.is_empty() {
                    return Ok(None);
                }
                if self.panel.as_ref().map_or(0, |p| p.generation) != *generation {
                    return Err(Code::PeripheralChanged.into());
                }
                let root = sheets
                    .iter()
                    .find(|s| s.name == self.root)
                    .ok_or(Code::UnknownCircuit)?;
                let mut panel = Peripheral {
                    generation: generation.wrapping_add(1),
                    ..Default::default()
                };
                for id in pins {
                    Peripheral::unique(root, id)?;
                    if !self.pin_regions.contains_key(id) {
                        return Ok(None);
                    }
                    let pin = PeripheralPin {
                        axes: None,
                        input: true,
                        bits: None,
                    };
                    if panel.pins.insert(id.clone(), pin).is_some() {
                        return Err(Code::PeripheralInterface.into());
                    }
                }
                self.panel = Some(panel);
            }
            Command::Drive { generation, values } => {
                let panel = self.panel.as_ref().ok_or(Code::PeripheralNotReady)?;
                if *generation != panel.generation {
                    return Err(Code::PeripheralChanged.into());
                }
                // Resolve flips from one settled sample. The regular
                // propagation step validates and commits all regions at once.
                let mut values = values.clone();
                for (id, bits) in &mut values {
                    let old = panel
                        .pins
                        .get(id)
                        .and_then(|p| p.bits.as_deref())
                        .ok_or(Code::InputNotOperable)?;
                    if old.len() != bits.len() {
                        return Err(Code::InputFormat.into());
                    }
                    if bits.contains('!') {
                        *bits = bits
                            .bytes()
                            .zip(old.bytes())
                            .map(|(bit, prev)| match bit {
                                b'!' if prev == b'1' => '0',
                                b'!' => '1',
                                other => char::from(other),
                            })
                            .collect();
                    }
                }
                return Ok(self.apply(&Action::Command(Command::Drive {
                    generation: *generation,
                    values,
                })));
            }
            _ => {}
        }
        Ok(self.apply(action))
    }

    pub(super) fn panel_snapshot(&mut self) -> Peripheral {
        let Some(panel) = &mut self.panel else {
            return Peripheral::default();
        };
        panel.captured = Some(self.clock.ticks);
        for (id, pin) in &mut panel.pins {
            let region = &self.regions[self.pin_regions[id]];
            let root = &region.pictures[region.picture_index(region.index)].root;
            pin.bits.clone_from(&root.ports[id].input);
        }
        panel.clone()
    }
}
