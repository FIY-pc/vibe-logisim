//! The panel always observes the launch root, regardless of the active canvas.
//! Latch all display outputs at a commit. Switches still show the current drive.
use crate::{
    evaluation::clocked::Clocked,
    simulation::{
        Code, SimError,
        model::{Peripheral, PeripheralPin, PeripheralPort},
    },
};
use std::collections::{BTreeMap, BTreeSet};
use vibe_circuit_document::Circuit;

#[derive(Default)]
pub(super) struct Panel {
    bound: bool,
    state: Peripheral,
    trigger: Option<usize>,
    last: Option<u32>,
}

fn unique(root: &Circuit, id: &str) -> Result<(), SimError> {
    let mut matches = root.components.iter().filter(|p| p.id == id);
    let part = matches.next().ok_or(Code::PeripheralInterface)?;
    if matches.next().is_some()
        || root
            .components
            .iter()
            .any(|p| p.id != id && p.name == part.name && p.location == part.location)
    {
        return Err(Code::PeripheralInterface.into());
    }
    Ok(())
}

fn bits(value: logisim_core::Value) -> String {
    value.binary().replace('X', "x")
}

fn outputs(sim: &Clocked, state: &mut Peripheral, tick: u64) {
    state.captured = Some(tick);
    for (i, port) in state.ports.iter_mut().enumerate() {
        if !port.input {
            port.bits = sim.port(&[], &state.display, i).map(bits);
        }
    }
}

impl Panel {
    fn check(&self, generation: u32) -> Result<(), SimError> {
        if generation != self.state.generation {
            return Err(Code::PeripheralChanged.into());
        }
        if !self.bound {
            return Err(Code::PeripheralNotReady.into());
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn bind(
        &mut self,
        sim: &Clocked,
        root: &Circuit,
        generation: u32,
        display: &str,
        commit: &str,
        pins: &[String],
        tick: u64,
    ) -> Result<(), SimError> {
        if generation != self.state.generation {
            return Err(Code::PeripheralChanged.into());
        }
        if pins.len() > 32 {
            return Err(Code::PeripheralInterface.into());
        }
        let mut state = Peripheral {
            generation: generation.wrapping_add(1),
            display: display.into(),
            commit: commit.into(),
            ..Peripheral::default()
        };
        if !display.is_empty() {
            unique(root, display)?;
            let ports = sim
                .display_ports(display)
                .ok_or(Code::PeripheralInterface)?;
            if ports.len() > 64 || ports.iter().all(|p| p.2) {
                return Err(Code::PeripheralInterface.into());
            }
            let mut labels = BTreeSet::new();
            for (i, (label, width, input)) in ports.iter().enumerate() {
                if label.trim().is_empty()
                    || label.encode_utf16().count() > 128
                    || !labels.insert(label)
                    || sim
                        .port(&[], display, i)
                        .is_none_or(|v| v.width() != *width)
                {
                    return Err(Code::PeripheralInterface.into());
                }
                state.ports.push(PeripheralPort {
                    name: label.clone(),
                    input: *input,
                    width: u32::from(*width),
                    bits: None,
                });
            }
        }
        let trigger = if commit.is_empty() {
            None
        } else {
            Some(
                state
                    .ports
                    .iter()
                    .position(|p| !p.input && p.name == commit)
                    .ok_or(Code::PeripheralInterface)?,
            )
        };
        for id in pins {
            unique(root, id)?;
            let kind = sim.instrument(id).ok_or(Code::PeripheralInterface)?;
            let pin = PeripheralPin {
                input: kind == "Input",
                bits: None,
                axes: None,
            };
            if state.pins.insert(id.clone(), pin).is_some() {
                return Err(Code::PeripheralInterface.into());
            }
        }

        // Replacing switches alone must not expose a partially drawn image.
        if display == self.state.display && commit == self.state.commit {
            state.ports = std::mem::take(&mut self.state.ports);
            state.committed = self.state.committed;
            state.captured = self.state.captured;
        } else {
            self.last = None;
        }
        self.bound = true;
        self.state = state;
        self.trigger = trigger;
        self.capture(sim, tick);
        Ok(())
    }

    fn clear_image(&mut self) {
        self.last = None;
        self.state.captured = None;
        self.state.committed = false;
        for port in &mut self.state.ports {
            port.bits = None;
        }
    }

    pub(super) fn reset(&mut self) {
        self.state.generation = self.state.generation.wrapping_add(1);
        self.clear_image();
    }

    /// Called after every settled edge or input, even between published pictures.
    pub(super) fn capture(&mut self, sim: &Clocked, tick: u64) -> bool {
        let Some(i) = self.trigger else { return false };
        let Some(word) = sim
            .port(&[], &self.state.display, i)
            .and_then(|v| v.number())
        else {
            if self.last.is_some() {
                self.clear_image();
            }
            return false;
        };
        if self.last == Some(word) {
            return false;
        }
        self.state.committed = self.last.replace(word).is_some();
        outputs(sim, &mut self.state, tick);
        self.state.committed
    }

    pub(super) fn snapshot(&self, sim: &Clocked, tick: u64) -> Peripheral {
        let mut state = self.state.clone();
        if self.bound && self.trigger.is_none() {
            outputs(sim, &mut state, tick);
        }
        for (id, pin) in &mut state.pins {
            pin.bits = sim.port(&[], id, 0).map(|v| {
                if let Some(value) = sim.input(id) {
                    format!("{value:0width$b}", width = usize::from(v.width()))
                } else {
                    bits(v)
                }
            });
        }
        state
    }

    pub(super) fn validate_next(&self, generation: u32) -> Result<(), SimError> {
        self.check(generation)?;
        if self.trigger.is_none() {
            return Err(Code::PeripheralNotReady.into());
        }
        Ok(())
    }

    pub(super) fn validate_pulse(
        &self,
        sim: &Clocked,
        generation: u32,
        id: &str,
    ) -> Result<(), SimError> {
        self.check(generation)?;
        if !self.state.pins.contains_key(id)
            || !matches!(sim.instrument(id), Some("Input" | "Button"))
            || sim.input(id) != Some(0)
            || sim.port(&[], id, 0).is_none_or(|v| v.width() != 1)
        {
            return Err(Code::InputNotOperable.into());
        }
        Ok(())
    }

    /// Resolve toggles against the current drives before applying the group.
    pub(super) fn drive<'a>(
        &self,
        sim: &Clocked,
        generation: u32,
        values: &'a BTreeMap<String, String>,
    ) -> Result<Vec<(&'a str, u32)>, SimError> {
        self.check(generation)?;
        if values.is_empty() || values.len() > self.state.pins.len() {
            return Err(Code::PeripheralInterface.into());
        }
        values
            .iter()
            .map(|(id, bits)| {
                if !self.state.pins.get(id).is_some_and(|pin| pin.input) {
                    return Err(Code::InputNotOperable.into());
                }
                let old = sim.input(id).ok_or(Code::InputNotOperable)?;
                let width = sim.port(&[], id, 0).ok_or(Code::InputNotOperable)?.width();
                if bits.len() != usize::from(width) {
                    return Err(Code::InputFormat.into());
                }
                let mut value = 0u32;
                for (index, bit) in bits.bytes().rev().enumerate() {
                    let mask = 1u32 << index;
                    match bit {
                        b'0' => (),
                        b'1' => value |= mask,
                        b'!' => value |= !old & mask,
                        b'x' => {
                            return Err(SimError::new(Code::InputFormat)
                                .with_message("当前仿真不支持未知输入 x，请使用 0 或 1"));
                        }
                        _ => return Err(Code::InputFormat.into()),
                    }
                }
                Ok((id.as_str(), value))
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use vibe_circuit_document::Document;

    const DISPLAY: &str = "c200_100";
    const STROBE: &str = "c120_100";
    const DATA: &str = "c120_120";

    // Two independent pass-through buses. A display commit must capture the
    // second bus at the strobe, even if the next snapshot is much later.
    fn circuit() -> (Clocked, Circuit) {
        fixture(false)
    }

    fn fixture(clock: bool) -> (Clocked, Circuit) {
        let xml = r##"<project source="2.15.0.2.exe" version="1.0">
          <lib name="w" desc="#Wiring"/><main name="main"/>
          <circuit name="main">
            <comp name="child" loc="(200,100)"/>
            <comp lib="w" name="Pin" loc="(120,100)"><a name="tristate" val="false"/></comp>
            <comp lib="w" name="Pin" loc="(120,120)"><a name="width" val="4"/><a name="tristate" val="false"/></comp>
          </circuit>
          <circuit name="child">
            <appear>
              <circ-anchor x="97" y="97" width="6" height="6" facing="east"/>
              <circ-port pin="110,70" x="95" y="95" width="10" height="10"/>
              <circ-port pin="110,90" x="95" y="115" width="10" height="10"/>
              <circ-port pin="40,70" x="16" y="96" width="8" height="8"/>
              <circ-port pin="40,90" x="16" y="116" width="8" height="8"/>
            </appear>
            <comp lib="w" name="Pin" loc="(40,70)"><a name="label" val="CLK"/><a name="tristate" val="false"/></comp>
            <comp lib="w" name="Pin" loc="(40,90)"><a name="label" val="D"/><a name="width" val="4"/><a name="tristate" val="false"/></comp>
            <comp lib="w" name="Pin" loc="(110,70)"><a name="label" val="Commit"/><a name="output" val="true"/></comp>
            <comp lib="w" name="Pin" loc="(110,90)"><a name="label" val="Q"/><a name="width" val="4"/><a name="output" val="true"/></comp>
            <wire from="(40,70)" to="(110,70)"/>
            <wire from="(40,90)" to="(110,90)"/>
          </circuit>
        </project>"##;
        let xml = if clock {
            xml.replace(r#"<comp lib="w" name="Pin" loc="(120,100)"><a name="tristate" val="false"/></comp>"#,r#"<comp lib="w" name="Clock" loc="(120,100)"/>"#)
        } else {
            xml.to_owned()
        };
        let revision =
            Document::from_bytes("test.circ".into(), None, xml.as_bytes().to_vec(), true)
                .unwrap()
                .snapshot();
        let root = revision.circuit_view("main").unwrap().unwrap();
        (Clocked::compile(&revision, "main", None).unwrap(), root)
    }

    fn q(image: &Peripheral) -> &str {
        image
            .ports
            .iter()
            .find(|p| p.name == "Q")
            .unwrap()
            .bits
            .as_deref()
            .unwrap()
    }

    #[test]
    fn commit_keeps_the_whole_image_but_inputs_remain_live() {
        let (mut sim, root) = circuit();
        let mut panel = Panel::default();
        let pins = [DATA.into(), STROBE.into()];
        panel
            .bind(&sim, &root, 0, DISPLAY, "Commit", &pins, 0)
            .unwrap();
        let first = panel.snapshot(&sim, 2);
        assert_eq!(first.captured, Some(0));
        assert!(!first.committed);
        assert_eq!(q(&first), "0000");
        panel.validate_next(1).unwrap();
        panel.validate_pulse(&sim, 1, STROBE).unwrap();
        let values = BTreeMap::from([(DATA.into(), "!001".into()), (STROBE.into(), "1".into())]);
        sim.set_inputs(&panel.drive(&sim, 1, &values).unwrap())
            .unwrap();
        assert!(panel.capture(&sim, 3));
        assert!(panel.validate_pulse(&sim, 1, STROBE).is_err());
        sim.set_inputs(&panel.drive(&sim, 1, &values).unwrap())
            .unwrap();
        assert!(!panel.capture(&sim, 4));
        panel
            .bind(&sim, &root, 1, DISPLAY, "Commit", &[DATA.into()], 5)
            .unwrap();
        let second = panel.snapshot(&sim, 6);
        assert_eq!(second.captured, Some(3));
        assert!(second.committed);
        assert_eq!(q(&second), "1001");
        assert_eq!(second.pins[DATA].bits.as_deref(), Some("0001"));
        panel.reset();
        assert_eq!(
            panel.validate_next(2).unwrap_err().code,
            Code::PeripheralChanged
        );
        assert!(!panel.capture(&sim, 0));
        assert!(!panel.snapshot(&sim, 0).committed);
    }

    #[test]
    fn malformed_binding_or_input_preserves_the_previous_panel() {
        let (mut sim, root) = circuit();
        let mut panel = Panel::default();
        panel
            .bind(
                &sim,
                &root,
                0,
                DISPLAY,
                "",
                &[DATA.into(), STROBE.into()],
                0,
            )
            .unwrap();
        let before = panel.snapshot(&sim, 1);
        assert_eq!(
            panel.validate_next(1).unwrap_err().code,
            Code::PeripheralNotReady
        );
        assert_eq!(
            panel
                .bind(&sim, &root, 1, DISPLAY, "D", &[], 0)
                .unwrap_err()
                .code,
            Code::PeripheralInterface
        );
        assert!(
            panel
                .bind(&sim, &root, 1, "", "", &[DATA.into(), DATA.into()], 0)
                .is_err()
        );
        let bad = BTreeMap::from([(STROBE.into(), "1".into()), (DATA.into(), "000x".into())]);
        let error = panel.drive(&sim, 1, &bad).unwrap_err();
        assert_eq!(error.code, Code::InputFormat);
        assert!(error.message.contains('x'));
        assert_eq!(panel.snapshot(&sim, 1), before);
        sim.set(DATA, 5).unwrap();
        let live = panel.snapshot(&sim, 2);
        assert_eq!(live.captured, Some(2));
        assert_eq!(q(&live), "0101");
    }

    #[test]
    fn next_frame_ignores_playback_rate_and_stops_at_the_first_commit() {
        use super::super::{Command, Session};
        let (sim, root) = fixture(true);
        let mut s = Session::new(sim, 0.25);
        let sheets = &[root];
        s.command(
            &Command::Peripheral {
                generation: 0,
                display: DISPLAY.into(),
                commit: "Commit".into(),
                pins: vec![],
            },
            sheets,
        )
        .unwrap();
        s.command(&Command::NextFrame { generation: 1 }, sheets)
            .unwrap();
        assert!(!s.advance(true).unwrap());
        assert_eq!(s.clock.ticks, 0);
        assert!(s.advance(false).unwrap());
        assert_eq!(s.clock.ticks, 1);
        assert_eq!(s.clock.frequency, 0.25);
        assert!(!s.clock.running);
        assert!(s.deadline().is_none());
        let picture = s.frame(sheets);
        assert_eq!(picture.peripheral.captured, Some(1));
        assert!(picture.peripheral.committed);
        assert!(!picture.peripheral.limit_reached);
        // Q is wired to the steady data input. Limit an unchanging commit.
        s.command(
            &Command::Peripheral {
                generation: 1,
                display: DISPLAY.into(),
                commit: "Q".into(),
                pins: vec![],
            },
            sheets,
        )
        .unwrap();
        s.command(&Command::NextFrame { generation: 2 }, sheets)
            .unwrap();
        for _ in 0..32 {
            assert!(s.advance(false).unwrap());
        }
        assert!(!s.clock.running);
        assert_eq!(s.clock.ticks, 1025);
        assert!(s.frame(sheets).peripheral.limit_reached);
    }
}
