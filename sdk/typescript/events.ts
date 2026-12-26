import { mergeReadings } from "./signals.ts";
import { HostError } from "./host-error.ts";
import type {
  DocumentChange,
  DocumentSummary,
  SourceStatus,
  SimulationEvent,
  Request,
  JsonValue,
  RunInfo,
  LiveFrame,
} from "./index.ts";

/**
 * Host updates keyed by topic. Refresh workspace state on `resync`. Simulation
 * messages include both full frames and deltas.
 */
export type WorkbenchEvent =
  | { topic: "resync"; data: null }
  | { topic: "simulation"; data: SimulationEvent }
  | { topic: "source"; data: { id: string; status: SourceStatus } }
  | { topic: "change"; data: DocumentChange }
  | {
      topic: "workspace";
      data: { documents: DocumentSummary[]; active: string | null };
    }
  | { topic: "warning"; data: { message: string } }
  | { topic: "connection"; data: string }
  | {
      topic: "agent";
      data: {
        sequence: number;
        event: { type: string; [key: string]: JsonValue };
      };
    };

/** Called for each workbench event until its subscription is released. */
export type Listener = (event: WorkbenchEvent) => void;
/**
 * Host adapter for typed requests and a live event stream. Supply one to
 * `createClient()`.
 */
export interface Transport {
  /**
   * Send one request and return the host payload. `createClient()` maps it to the
   * corresponding `Reply` type.
   */
  request(request: Request): Promise<unknown>;
  /** Start a stream, returning the function that releases it. First event is resync. */
  subscribe(listener: Listener): () => void;
}

/** One underlying stream for all listeners on this client. Late joiners
 * get a resync notice, not an unbounded replay of previous changes. */
export function subscriptions(transport: Transport) {
  const listeners = new Set<Listener>();
  let disconnect: (() => void) | undefined;
  let connected = false;
  let latest: LiveFrame | null = null;
  let ended: { runId: string; message?: string } | undefined;
  function fold(event: WorkbenchEvent) {
    if (event.topic === "connection") latest = null;
    if (event.topic !== "simulation") return;
    const delta = event.data;
    if (delta.kind === "run") {
      if (latest?.runId !== delta.run.runId) latest = null;
      return;
    }
    if (delta.kind === "ended") {
      ended = delta.ended;
      if (latest?.runId === delta.ended.runId) latest = null;
      return;
    }
    if (!delta.full && latest?.runId !== delta.runId) return;
    const {
      runId,
      commandSequence,
      clock,
      instancePath,
      circuit,
      rootCircuit,
    } = delta;
    if (
      latest?.runId === runId &&
      (commandSequence < latest.commandSequence ||
        (commandSequence === latest.commandSequence &&
          clock.ticks < latest.clock.ticks))
    )
      return;
    latest = {
      runId,
      commandSequence,
      clock,
      instancePath,
      circuit,
      rootCircuit,
      ...mergeReadings(latest, delta),
    };
  }
  function subscribe(listener: Listener) {
    // Repeated subscriptions by the same callback still have separate lifetimes.
    const entry: Listener = (event) => listener(event);
    listeners.add(entry);
    if (!disconnect) {
      try {
        disconnect = transport.subscribe((event) => {
          connected = event.topic !== "connection";
          fold(event);
          for (const notify of [...listeners]) notify(event);
        });
      } catch (error) {
        listeners.delete(entry);
        throw error;
      }
    } else if (connected)
      queueMicrotask(() => {
        if (listeners.has(entry)) listener({ topic: "resync", data: null });
      });
    return () => {
      if (listeners.delete(entry) && listeners.size === 0) {
        const stop = disconnect;
        disconnect = undefined;
        connected = false;
        latest = null;
        ended = undefined;
        stop?.();
      }
    };
  }
  /** Wait for the named run at or after a command. The acknowledgement can
   * arrive either side of the frame. A newer command can also be visible. */
  function readFrame(
    run: Pick<RunInfo, "runId">,
    through = 0,
    timeout = 30000,
  ): Promise<LiveFrame> {
    const id = run.runId;
    return new Promise<LiveFrame>((resolve, reject) => {
      let stop: (() => void) | undefined;
      const timer = setTimeout(
        () =>
          finish(
            new HostError({
              code: "TIMEOUT",
              message: "等待仿真画面超时",
              retryable: true,
            }),
          ),
        timeout,
      );
      let done = false;
      function finish(result: LiveFrame | Error) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        stop?.();
        if (result instanceof Error) reject(result);
        else resolve(result);
      }
      function check() {
        if (ended?.runId === id)
          return finish(
            new HostError({
              code: "SESSION_ENDED",
              message: ended.message || "仿真已结束",
              retryable: false,
            }),
          );
        if (latest?.runId === id && latest.commandSequence >= through)
          finish(latest);
      }
      check();
      if (done) return;
      try {
        stop = subscribe(check);
        if (done) stop(); // A custom transport may emit synchronously.
      } catch (error) {
        finish(HostError.from(error));
      }
    });
  }
  return { subscribe, readFrame, latestFrame: () => latest };
}
