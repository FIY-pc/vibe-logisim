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
    ButtonValue, ClockState, Command, ComponentState, Control, EndReason, EndedInfo, Frame,
    FrameEvent, LiveComponent, LiveEngine, MemoryPage, MemoryStorage, MirrorFrame, PortState,
    RunInfo, Signal, SimulationEvent, Timing, TraceDelta, TraceKey, TraceSample, TraceSignal,
};
pub use paint::{Op, PaintEvent};
pub use registry::{RunDocument, SimulationRegistry, Subscription};
