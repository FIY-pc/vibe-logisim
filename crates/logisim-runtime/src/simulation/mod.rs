//! One interactive run owned by a [`SimulationRegistry`]. Automatic starts
//! may preflight a private snapshot on an idle editor worker. Live commands
//! and frames never wait on editor or isolated verification work.
mod clocked;
mod error;
mod inputs;
mod model;
mod paint;
mod protocol;
mod registry;
mod run;
mod startup;

/// Playback settings in ticks per second, shared with the workbench
/// through the generated host contract.
pub const DEFAULT_CLOCK_FREQUENCY: f64 = 2.0;
pub const MIN_CLOCK_FREQUENCY: f64 = 0.25;

pub use error::{Code, SimError};
pub use model::{
    ButtonValue, ClockState, Command, ComponentState, Control, EndReason, EndedInfo,
    FallbackTarget, Frame, FrameEvent, IndependentInputs, LiveComponent, LiveEngine, MemoryPage,
    MemoryStorage, MirrorFrame, PortState, RefreshInputs, RunInfo, Signal, SimulationEvent, Timing,
    TraceDelta, TraceKey, TraceSample, TraceSignal,
};
pub use paint::{Op, PaintEvent};
pub use registry::{RunDocument, SimulationRegistry, Subscription};

/// Both native experiments and workbench sessions must bind the same receivers.
pub fn display_binding(
    circuit: &str,
    part: &vibe_circuit_document::Component,
) -> Option<[(&'static str, String); 6]> {
    let display = vibe_circuit_document::display::Display::of(part)?;
    if display.widths.is_empty() {
        return None;
    }
    Some([
        ("circuit", circuit.to_string()),
        ("factory", part.name.clone()),
        ("x", part.location.x.to_string()),
        ("y", part.location.y.to_string()),
        (
            "trigger",
            display
                .trigger
                .map_or_else(|| "-1".into(), |i| i.to_string()),
        ),
        (
            "widths",
            display
                .widths
                .iter()
                .map(u8::to_string)
                .collect::<Vec<_>>()
                .join(","),
        ),
    ])
}

/// In private runtime copies only, replace validated passive constants with
/// instance-local sources. Never infer a device from a component name alone.
pub fn mouse_bindings(
    sheet: &vibe_circuit_document::Circuit,
    libraries: &[(String, String)],
) -> impl Iterator<Item = [(&'static str, String); 5]> {
    vibe_circuit_document::mouse::devices(&sheet.components, |lib| {
        libraries
            .iter()
            .any(|(id, desc)| id == lib && desc == "#Wiring")
    })
    .into_iter()
    .map(|device| {
        let loc = device.ports[0].location;
        [
            ("circuit", sheet.name.clone()),
            ("x", loc.x.to_string()),
            ("y", loc.y.to_string()),
            ("widthX", device.widths[0].to_string()),
            ("widthY", device.widths[1].to_string()),
        ]
    })
}
