use super::super::vectors::{builtin_pin, output_pin, pin_width};
use super::{
    Expected, PORT, Result,
    drivers::{DRIVER, Drivers},
};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use vibe_circuit_document::{Circuit, Component};

/// Watch an output or its unique driver by label, or any terminal by address.
#[derive(Clone, PartialEq, Deserialize, Serialize, JsonSchema)]
#[serde(untagged, deny_unknown_fields)]
pub(super) enum Watch {
    Pin {
        /// Exact label of a unique built-in output pin in this definition (1–128 UTF-8 bytes).
        pin: String,
        /// Optional unsigned values to check. Up to 64 checks total.
        #[serde(default)]
        expected: Vec<Expected>,
    },
    Driver {
        /// Exact output pin label. Follow the unique, same-width driver in bit order.
        driver: String,
        #[serde(default)]
        expected: Vec<Expected>,
    },
    Port {
        /// Component ID from this definition.
        component: String,
        /// Port index from trace_connections.
        port: u32,
        /// Optional unsigned values to check. Up to 64 checks total.
        #[serde(default)]
        expected: Vec<Expected>,
    },
}

pub(super) struct Target<'a> {
    pub component: &'a Component,
    pub port: u32,
    pub output: Option<&'a Component>,
    watch: &'a Watch,
    pub width: Option<u32>,
    pub expected: &'a [Expected],
}

impl Target<'_> {
    pub fn describe(&self, row: &mut Value) {
        match self.watch {
            Watch::Pin { pin, .. } => row["pin"] = json!(pin),
            Watch::Driver { driver, .. } => row["driver"] = json!(driver),
            Watch::Port { .. } => {}
        }
    }

    pub fn address(&self) -> Value {
        let mut row = json!({"component": self.component.id, "port": self.port});
        self.describe(&mut row);
        row
    }
}

const PIN: &str = "请填写本电路唯一的输出引脚标签，最多 128 字节。";

impl Watch {
    pub fn expected(&self) -> &[Expected] {
        match self {
            Self::Pin { expected, .. }
            | Self::Driver { expected, .. }
            | Self::Port { expected, .. } => expected,
        }
    }

    pub fn bind<'a>(
        &'a self,
        circuit: &'a Circuit,
        libraries: &[(String, String)],
        drivers: Option<&Drivers>,
    ) -> Result<Target<'a>> {
        let (component, port, output) = match self {
            Self::Pin { pin, .. } | Self::Driver { driver: pin, .. } => {
                if pin.trim().is_empty() || pin.len() > 128 {
                    return Err(PIN);
                }
                // Check uniqueness before direction. A matching input and
                // output do not form a unique public interface.
                let mut matches = circuit.components.iter().filter(|part| {
                    part.attributes.get("label") == Some(pin) && builtin_pin(part, libraries)
                });
                let part = matches.next().ok_or(PIN)?;
                if matches.next().is_some() || !output_pin(part) {
                    return Err(PIN);
                }
                if matches!(self, Self::Driver { .. }) {
                    let (driver, port) =
                        drivers.ok_or(DRIVER)?.source(&part.id, pin_width(part)?)?;
                    let source = circuit
                        .components
                        .iter()
                        .find(|part| part.id == driver)
                        .ok_or(DRIVER)?;
                    (source, port, Some(part))
                } else {
                    (part, 0, Some(part))
                }
            }
            Self::Port {
                component, port, ..
            } => {
                let part = circuit
                    .components
                    .iter()
                    .find(|c| &c.id == component)
                    .ok_or(PORT)?;
                (part, *port, None)
            }
        };
        // Both spellings of a Pin have the same declared width. Other
        // components need native terminal metadata, not a guessed width.
        let width = if let Some(pin) =
            output.or_else(|| builtin_pin(component, libraries).then_some(component))
        {
            if output.is_none() && port != 0 {
                return Err(PORT);
            }
            let width = pin_width(pin)?;
            if self
                .expected()
                .iter()
                .any(|e| u64::from(e.value) >= (1u64 << width))
            {
                return Err(super::WIDTH);
            }
            Some(width)
        } else {
            None
        };
        Ok(Target {
            component,
            port,
            output,
            watch: self,
            width,
            expected: self.expected(),
        })
    }
}
