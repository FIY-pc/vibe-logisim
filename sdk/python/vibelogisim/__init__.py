"""Work with existing circuit files, deterministic experiments and approved desktop sessions.

For an AI agent quick reference, run vibelogisim guide agent.
"""

from .circuit import Bit, Circuit, Component, Port, Wire
from .cases import CircuitTest
from .capture import Capture
from .desktop import Desktop
from .errors import SDKError, WaitTimeout
from .evidence import Failure, Probe, Source
from .live import Client
from .vectors import Vectors
from .sequence import Record, Sequence
from .peripherals import ScreenPlacement, Vram
from .project import Draft, Project
from .simulation import BitReading, Sample, Simulation, Transition

__all__ = [
    "Bit", "BitReading", "Capture", "Circuit", "CircuitTest", "Client", "Component", "Desktop", "Draft", "Failure", "Port", "Probe", "Project",
    "Record", "SDKError", "ScreenPlacement", "Sequence", "Source", "Transition", "Sample", "Simulation", "Vectors", "Vram", "WaitTimeout", "Wire",
]
