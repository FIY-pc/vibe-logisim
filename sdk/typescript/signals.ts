import type {
  ComponentState,
  FrameEvent,
  MemoryPage,
  ClockState,
  LiveComponent,
  Signal,
  TraceDelta,
} from "./index.ts";

/** A frame value in Logisim's long form: digits grouped by four, the number
 * when every bit is defined. `-` is a port without width. */
export function signalOf(bits: string): Signal {
  if (bits === "-") return { width: 0, bits };
  const width = bits.length;
  let grouped = "";
  for (let index = 0; index < width; index++) {
    if (index > 0 && (width - index) % 4 === 0) grouped += " ";
    grouped += bits[index];
  }
  return width <= 32 && /^[01]+$/.test(bits)
    ? { width, bits: grouped, value: Number.parseInt(bits, 2) }
    : { width, bits: grouped };
}

/**
 * Expand a compact frame component into inspector readings. For displays, `ports`
 * show current wires and `display` records the inputs accepted at refresh.
 */
export function componentState(
  id: string,
  component: LiveComponent,
): ComponentState {
  return {
    id,
    ...(component.display === undefined
      ? {}
      : { display: [...component.display] }),
    ...(component.control ? { control: component.control } : {}),
    ...(component.input === undefined
      ? {}
      : { input: signalOf(component.input) }),
    ports: component.ports.map((bits, index) => ({
      index,
      ...signalOf(bits),
    })),
  };
}

/** A waveform delta applied to the kept samples: a new id starts over, a full
 * delta replaces them, and a delta with dropped samples trims what fell out. */
export function traced(
  previous: TraceDelta | null,
  delta: TraceDelta,
): TraceDelta {
  const samples =
    previous && previous.id === delta.id && !delta.full
      ? [...previous.samples, ...delta.samples]
      : delta.samples;
  return {
    ...delta,
    signals:
      delta.signals.length || !previous || previous.id !== delta.id
        ? delta.signals
        : previous.signals,
    samples: samples.filter((sample) => sample.sample >= delta.dropped),
  };
}

/** Fully merged readings for a single displayed instance. Paint and the
 * secondary display follow their own transport-specific patch rules. */
export interface Readings {
  components: FrameEvent["components"];
  trace: TraceDelta | null;
  page: MemoryPage | null;
}
/**
 * Merged state for one live instance. Use `runId`, `commandSequence` and
 * `clock.ticks` to identify the observation.
 */
export interface LiveFrame extends Readings {
  runId: string;
  commandSequence: number;
  clock: ClockState;
  circuit: string;
  rootCircuit?: string;
  instancePath: string[];
}

/**
 * Merge a delta with readings from the same run and instance. A full frame replaces
 * all fields, including absent traces and memory.
 */
export function mergeReadings(
  previous: Readings | null,
  event: FrameEvent,
): Readings {
  if (!previous || event.full)
    return {
      components: event.components,
      trace: event.trace ?? null,
      page: event.memory ?? null,
    };
  return {
    components: { ...previous.components, ...event.components },
    trace: event.trace ? traced(previous.trace, event.trace) : previous.trace,
    page: event.memory ?? previous.page,
  };
}
