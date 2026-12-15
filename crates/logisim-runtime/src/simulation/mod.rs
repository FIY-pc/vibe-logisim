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

pub use error::{Code, SimError};
pub use model::{
    ButtonValue, ClockState, Command, ComponentState, Control, EndReason, EndedInfo, Frame,
    FrameEvent, LiveComponent, LiveEngine, MemoryPage, MemoryStorage, MirrorFrame, PortState,
    RunInfo, Signal, SimulationEvent, Timing, TraceDelta, TraceKey, TraceSample, TraceSignal,
};
pub use paint::{Op, PaintEvent};
pub use registry::{RunDocument, SimulationRegistry, Subscription};
