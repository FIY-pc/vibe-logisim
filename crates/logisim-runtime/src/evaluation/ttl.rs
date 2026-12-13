//! Check the native pinout before using each ITA package. Lower independent
//! gates separately and keep cascade and carry signals on their own nets.
use super::{
    Result,
    hierarchy::{Element, Expanded},
    model::{End, Part},
};
use logisim_core::{Arithmetic, Component, Gate, Kind};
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

#[derive(Clone, Copy)]
enum Package {
    Independent(Gate, usize),
    Adder,
    Comparator,
}

impl Package {
    fn pins(self) -> usize {
        match self {
            Self::Independent(..) => 12,
            Self::Adder | Self::Comparator => 14,
        }
    }

    fn identify<'a>(
        name: &str,
        factory: &str,
        ports: impl ExactSizeIterator<Item = (usize, &'a str, usize)>,
    ) -> Option<Self> {
        if factory.strip_prefix("com.cburch.logisim.std.ttl.Ttl")? != name {
            return None;
        }
        let (part, outputs): (Self, &[usize]) = match name {
            "74283" => (Self::Adder, &[0, 3, 7, 8, 11]),
            "7485" => (Self::Comparator, &[4, 5, 6]),
            _ => match gate(name)? {
                Gate::Not => (Self::Independent(Gate::Not, 2), &[1, 3, 5, 6, 8, 10]),
                other => (Self::Independent(other, 3), &[2, 5, 6, 9]),
            },
        };
        let pins = part.pins();
        if ports.len() != pins && ports.len() != pins + 2 {
            return None;
        }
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
            .then_some(part)
    }
}

/// Number of terminals per independent gate for the pinouts shared by
/// both runtimes. Arithmetic packages do not split into independent gates.
pub fn ttl_gate_span<'a>(
    name: &str,
    factory: &str,
    ports: impl ExactSizeIterator<Item = (usize, &'a str, usize)>,
) -> Option<usize> {
    match Package::identify(name, factory, ports)? {
        Package::Independent(_, span) => Some(span),
        _ => None,
    }
}

fn internal(next: &mut u32) -> u32 {
    *next += 1;
    *next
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
        let package = Package::identify(
            name,
            &part.factory,
            ends.iter()
                .enumerate()
                .map(|(i, e)| (i, e.direction.as_str(), e.bits.len())),
        )
        .ok_or_else(unsupported)?;
        // Exposed power controls all outputs. Only a low GND and a high
        // VCC drive the pins. Disabled outputs float, they do not drive 0.
        let enable = match (part.attr("VccGndPorts"), &ends[package.pins()..]) {
            (Some("false"), []) => None,
            (Some("true"), [gnd, vcc]) => {
                let powered = internal(next_net);
                let mut component = Component::new(Kind::Gate(Gate::And), self.position());
                component.gate_options.negated = 1;
                self.elements.push(Element {
                    name,
                    link: false,
                    component,
                    ends: vec![End::bit(powered, "output"), gnd.clone(), vcc.clone()],
                });
                Some(powered)
            }
            _ => return Err(unsupported()),
        };
        match package {
            Package::Independent(kind, span) => {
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
                    self.supply(name, &mut pins, enable, next_net);
                    self.elements.push(Element {
                        name,
                        link: false,
                        component: Component::new(Kind::Gate(kind), self.position()),
                        ends: pins,
                    });
                }
            }
            Package::Adder | Package::Comparator => {
                let mut pins = ends[..14].to_vec();
                self.supply(name, &mut pins, enable, next_net);
                if matches!(package, Package::Adder) {
                    self.add4(name, &pins);
                } else {
                    self.compare4(name, &pins, next_net);
                }
            }
        }
        Ok(())
    }

    // A separate enable per terminal preserves each single-bit driver,
    // including a carry pin that can be probed independently of the sum.
    fn supply(&mut self, name: &'a str, pins: &mut [End], enable: Option<u32>, next: &mut u32) {
        let Some(enable) = enable else {
            return;
        };
        for pin in pins.iter_mut().filter(|p| p.direction == "output") {
            let data = internal(next);
            let output = std::mem::replace(pin, End::bit(data, "output"));
            self.elements.push(Element {
                name,
                link: false,
                component: Component::new(Kind::ControlledBuffer, self.position()),
                ends: vec![output, End::bit(data, "input"), End::bit(enable, "input")],
            });
        }
    }

    fn add4(&mut self, name: &'a str, p: &[End]) {
        let mut component = Component::new(Kind::Arithmetic(Arithmetic::Adder), self.position());
        component.bits = 4;
        self.elements.push(Element {
            name,
            link: false,
            component,
            ends: vec![
                word(p, [3, 0, 11, 8]),
                word(p, [4, 2, 12, 10]),
                word(p, [5, 1, 13, 9]),
                p[6].clone(),
                p[7].clone(),
            ],
        });
    }

    fn compare4(&mut self, name: &'a str, p: &[End], next: &mut u32) {
        let (gt, eq, lt) = (internal(next), internal(next), internal(next));
        let mut component =
            Component::new(Kind::Arithmetic(Arithmetic::Comparator), self.position());
        component.bits = 4;
        component.arithmetic.signed = false;
        self.elements.push(Element {
            name,
            link: false,
            component,
            ends: vec![
                End::bit(eq, "output"),
                word(p, [8, 10, 11, 13]),
                word(p, [7, 9, 12, 0]),
                End::bit(gt, "output"),
                End::bit(lt, "output"),
            ],
        });
        // On equal words, both ITA versions give cascade equality priority.
        // All-zero cascade inputs assert *both* strict outputs, while
        // simultaneous LT and GT (without EQ) deassert all three.
        let (less, equal, greater) = (p[1].bits[0], p[2].bits[0], p[3].bits[0]);
        let mut gate = |kind, output: End, inputs: &[u32], negated| {
            let mut component = Component::new(Kind::Gate(kind), self.position());
            component.gate_options.inputs = inputs.len() as u8;
            component.gate_options.negated = negated;
            let mut ends = vec![output];
            ends.extend(inputs.iter().map(|&i| End::bit(i, "input")));
            self.elements.push(Element {
                name,
                link: false,
                component,
                ends,
            });
        };
        gate(Gate::And, p[5].clone(), &[eq, equal], 0);
        for (own, opposite, pin) in [(gt, less, 4), (lt, greater, 6)] {
            let cascade = internal(next);
            gate(
                Gate::And,
                End::bit(cascade, "output"),
                &[eq, equal, opposite],
                0b110,
            );
            gate(Gate::Or, p[pin].clone(), &[own, cascade], 0);
        }
    }
}

// Native terminal numbers in least-significant-bit order. All four
// terminals have already been checked to carry one bit of the same role.
fn word(pins: &[End], indices: [usize; 4]) -> End {
    End {
        pin: None,
        direction: pins[indices[0]].direction.clone(),
        bits: indices.iter().map(|&i| pins[i].bits[0]).collect(),
    }
}
