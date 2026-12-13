//! Lower each independent gate of a known ITA package separately. A wire
//! between two gates in the same IC is not necessarily feedback.
use super::{
    Result,
    hierarchy::{Element, Expanded},
    model::{End, Part},
};
use logisim_core::{Component, Gate, Kind};
use std::collections::BTreeSet;

fn gate(name: &str) -> Option<Gate> {
    // 7402 is deliberately absent: its output positions differ between
    // the bundled versions. Never select a package from the label alone.
    Some(match name {
        "7400" => Gate::Nand,
        "7404" => Gate::Not,
        "7408" => Gate::And,
        "7432" => Gate::Or,
        "7486" => Gate::Xor,
        "747266" => Gate::Xnor,
        _ => return None,
    })
}

/// Number of terminals per gate for the pinouts shared by both runtimes.
/// Each tuple is the native (index, direction, width), in native order.
/// The optional ground and supply pins always follow the twelve logic pins.
pub fn ttl_gate_span<'a>(
    name: &str,
    factory: &str,
    ports: impl ExactSizeIterator<Item = (usize, &'a str, usize)>,
) -> Option<usize> {
    if factory.strip_prefix("com.cburch.logisim.std.ttl.Ttl")? != name
        || !matches!(ports.len(), 12 | 14)
    {
        return None;
    }
    let (span, outputs): (usize, &[usize]) = match gate(name)? {
        Gate::Not => (2, &[1, 3, 5, 6, 8, 10]),
        _ => (3, &[2, 5, 6, 9]),
    };
    ports
        .enumerate()
        .all(|(i, (index, direction, width))| {
            let expected = if outputs.contains(&i) {
                "output"
            } else {
                "input"
            };
            i == index && direction == expected && width == 1
        })
        .then_some(span)
}

impl End {
    fn bit(net: u32, direction: &str) -> Self {
        Self {
            pin: None,
            direction: direction.into(),
            bits: vec![net],
        }
    }
}

impl<'a> Expanded<'a> {
    pub(super) fn package(
        &mut self,
        part: &'a Part,
        ends: &[End],
        shared: &BTreeSet<u32>,
        next_net: &mut u32,
    ) -> Result<()> {
        let name = part.name.as_str();
        let unsupported = || format!("{name} 的封装或端口需要原版仿真");
        let span = ttl_gate_span(
            name,
            &part.factory,
            ends.iter()
                .enumerate()
                .map(|(i, e)| (i, e.direction.as_str(), e.bits.len())),
        )
        .ok_or_else(unsupported)?;
        let kind = gate(name).ok_or_else(unsupported)?;
        // Exposed power controls all outputs. Only a low GND and a high
        // VCC drive the pins. Disabled outputs float, they do not drive 0.
        let enable = match (part.attr("VccGndPorts"), &ends[12..]) {
            (Some("false"), []) => None,
            (Some("true"), [gnd, vcc]) => {
                *next_net += 1;
                let mut component = Component::new(Kind::Gate(Gate::And), self.position());
                component.gate_options.negated = 1;
                self.elements.push(Element {
                    name,
                    link: false,
                    component,
                    ends: vec![End::bit(*next_net, "output"), gnd.clone(), vcc.clone()],
                });
                Some(*next_net)
            }
            _ => return Err(unsupported()),
        };
        for (i, group) in ends[..12].chunks_exact(span).enumerate() {
            // Skip only a wholly isolated spare gate. An observed port
            // would share a bit with another terminal or require fallback.
            if part.ends[i * span..(i + 1) * span]
                .iter()
                .all(|end| !shared.contains(&end.bits[0]))
            {
                continue;
            }
            let mut pins = group.to_vec();
            let driver = pins
                .iter()
                .position(|e| e.direction == "output")
                .ok_or_else(unsupported)?;
            pins[..=driver].rotate_right(1);
            if let Some(enable) = enable {
                *next_net += 1;
                let output = std::mem::replace(&mut pins[0], End::bit(*next_net, "output"));
                self.elements.push(Element {
                    name,
                    link: false,
                    component: Component::new(Kind::ControlledBuffer, self.position()),
                    ends: vec![
                        output,
                        End::bit(*next_net, "input"),
                        End::bit(enable, "input"),
                    ],
                });
            }
            self.elements.push(Element {
                name,
                link: false,
                component: Component::new(Kind::Gate(kind), self.position()),
                ends: pins,
            });
        }
        Ok(())
    }
}
