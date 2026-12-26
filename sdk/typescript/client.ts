import type {
  Command,
  DocumentView,
  Edit,
  Request,
  Reply,
  RunInfo,
  Transport,
  TestVector,
} from "./index.ts";
import { subscriptions } from "./events.ts";
import { HostError } from "./host-error.ts";

type Options<K extends Request["op"]> = Omit<
  Extract<Request, { op: K }>,
  "op" | "id" | "revision" | "circuit" | "documentId"
>;
type Revision = Pick<DocumentView, "id" | "revision">;
const identity = ({ id, revision }: Revision) => ({ id, revision });

/**
 * Connect an application to its Workbench Host using a supplied transport.
 * Use explicit document IDs and revisions from `status()` or `read()`. Refresh
 * after changes. For Node scripts import `Project` or `Client` from
 * `@vibe-logisim/sdk/node`.
 */
export function createClient(transport: Transport) {
  async function request<const R extends Request>(body: R): Promise<Reply<R>> {
    try {
      return (await transport.request(body)) as Reply<R>;
    } catch (error) {
      throw HostError.from(error);
    }
  }

  function circuit(doc: Revision, name: string) {
    const target = { ...identity(doc), circuit: name };
    return {
      /**
       * Apply one host edit to this revision. Merge the returned change with
       * `applyDocumentChange()` before the next edit.
       */
      edit: (edit: Edit) => request({ op: "edit", ...target, edit }),
      /** Render a circuit image and viewport for this revision. */
      render: (options: Options<"render"> = {}) =>
        request({ ...options, ...target, op: "render" }),
      /**
       * Resolve electrical connections into a `ConnectionFocus`. Use
       * `connectionIndex()` and `signalTrace()` to follow individual bits.
       */
      connections: (options: Options<"connections">) =>
        request({ ...options, ...target, op: "connections" }),
      /**
       * Measure vectors in isolation. Inspect `unchecked` separately from failures.
       * To control the live workbench use `start()`.
       */
      simulate: (
        vectors: TestVector[],
        options: Omit<Options<"simulate">, "vectors"> = {},
      ) => request({ ...options, ...target, op: "simulate", vectors }),
      /**
       * Request an isolated timing trace. Check `completed` before relying on all
       * requested samples.
       */
      trace: (options: Options<"trace">) =>
        request({ ...options, ...target, op: "trace" }),
      /** Check serialized cases against this document revision in isolation. */
      check: (input: string) => request({ ...target, op: "checkCases", input }),
      /**
       * Start a live workbench simulation and return its run identity. Use `drive()`
       * and `readFrame()` with this identity. Call `stop()` to end the run.
       */
      start: (options: Options<"simulationStart"> = {}) =>
        request({
          ...options,
          op: "simulationStart",
          documentId: target.id,
          revision: target.revision,
          circuit: name,
        }),
    };
  }

  const events = subscriptions(transport);
  return {
    /**
     * Send a typed host request, normalizing rejections to `HostError`. The reply
     * shape depends on the operation and options.
     */
    request,
    /**
     * Listen to workspace events. Refresh the workspace on `resync`.
     * The returned function releases this subscription.
     */
    subscribe: events.subscribe,
    /**
     * Wait for a live frame at or beyond a command sequence (default zero).
     * Timeout is in milliseconds and defaults to 30000. Later commands may
     * already be reflected in the returned frame.
     */
    readFrame: events.readFrame,
    /**
     * Read the latest cached live frame while subscribed, or null if none
     * is available. Use `readFrame()` to wait for a specific command.
     */
    latestFrame: events.latestFrame,
    /** Send one live command, then read a frame that includes it. Other
     * participants may already have issued subsequent commands. */
    async drive(
      run: Pick<RunInfo, "runId">,
      command: Command,
      timeout?: number,
    ) {
      const { runId } = run;
      const receipt = await request({
        op: "simulationCommand",
        runId,
        command,
      });
      return events.readFrame({ runId }, receipt.commandSequence, timeout);
    },
    /** Stop the shared live run by ID. Inspect `stopped` in the receipt. */
    stop: ({ runId }: Pick<RunInfo, "runId">) =>
      request({ op: "simulationStop", runId }),
    /**
     * Read the workspace including open document snapshots, active ID, folder and
     * runtime capabilities.
     */
    status: () => request({ op: "status" }),
    /** Open a project folder in the host workspace. */
    openFolder: (path: string) => request({ op: "folderOpen", path }),
    /**
     * Open a file as a workbench document. For isolated Node work, use
     * `Project.open()` from the Node entry point.
     */
    open: (path: string) => request({ op: "open", path }),
    /** Create an unsaved document in the workbench. */
    create: (name: string) => request({ op: "new", name }),
    /** Import circuit XML as a named document in the workbench. */
    importXml: (name: string, xml: string) =>
      request({ op: "import", name, xml }),
    /**
     * Read a complete document by ID. Refresh this way when a change cannot be
     * merged.
     */
    read: (id: string) => request({ op: "read", id }),
    /**
     * Retrieve the current circuit XML and revision for the specified document
     * snapshot.
     */
    source: (doc: Revision) => request({ op: "source", ...identity(doc) }),
    /** Check the file backing an open document for external changes. */
    sourceStatus: (id: string) => request({ op: "sourceStatus", id }),
    /**
     * Undo on this document revision. Apply the returned change before issuing
     * another edit.
     */
    undo: (doc: Revision) => request({ op: "undo", ...identity(doc) }),
    /**
     * Redo on this document revision. Apply the returned change before issuing
     * another edit.
     */
    redo: (doc: Revision) => request({ op: "redo", ...identity(doc) }),
    /**
     * Save this revision through the workbench and return the resulting document with
     * any warnings.
     */
    save: (doc: Revision, options: Options<"save"> = {}) =>
      request({ ...options, op: "save", ...identity(doc) }),
    /**
     * Close the host document. Explicitly setting `discard` permits losing unsaved
     * changes.
     */
    close: (doc: Revision, discard = false) =>
      request({ op: "close", ...identity(doc), discard }),
    /**
     * Bind circuit operations to this explicit document ID, revision and definition
     * name. Rebind after an edit.
     */
    circuit,
  };
}
/**
 * Host-facing application client returned by `createClient()`. For an external Node
 * program see `Client` in `@vibe-logisim/sdk/node`.
 */
export type WorkbenchClient = ReturnType<typeof createClient>;
