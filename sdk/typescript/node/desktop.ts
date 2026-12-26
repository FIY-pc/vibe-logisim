/** A single-use, user-approved invitation. A proposed change always requires
 * a separate decision in the original window. See also Client for direct edits. */
import { setTimeout as delay } from "node:timers/promises";
import { Session, invalid } from "./desktop-session.ts";
import {
  DesktopSnapshot,
  DesktopCandidate,
  allItems,
  snapshot,
  pending,
  type Inspection,
  type PendingEdit,
  type Candidate,
} from "./desktop-snapshot.ts";
import { Component, Port } from "./drawing.ts";
import { SDKError } from "./pipe.ts";
import type { DesktopSignals } from "../node.ts";
import type { Plan, Sequence, Values } from "./simulation.ts";

export {
  DesktopCandidate,
  DesktopSnapshot,
  type PendingEdit,
  type DesktopItem,
} from "./desktop-snapshot.ts";
type VectorRows = readonly { inputs: Values; expected?: Values }[];
type Vectors = VectorRows | { toList(): VectorRows };
type Checks = { vectors?: Vectors; sequence?: Plan | Sequence };
/**
 * Changes and optional checks for review in the visible circuit. Use
 * `DesktopPage.preview()` to try a proposal privately before submission.
 */
export type Proposal = Checks & {
  removeWires?: readonly string[];
  wires?: readonly (readonly (readonly [number, number])[])[];
  attributes?:
    | ReadonlyMap<Component, Record<string, string>>
    | readonly { component: string; values: Record<string, string> }[];
};
type Endpoint = Port | readonly [component: string, port: number];
type Change = Proposal & {
  replaceInput?: { source: Address; target: Address };
};
type Address = { component: string; port: number };
type PageOptions = { offset?: number; limit?: number };
function rows(v: Vectors) {
  return "toList" in v ? v.toList() : v;
}

/**
 * Single-use invitation to an approved workbench. Edits require a separate review.
 * For direct editing in an authorized workspace use `Client.attach()`.
 */
export class Desktop {
  #session: Session;
  private constructor(session: Session) {
    this.#session = session;
  }
  /**
   * Start a trusted workbench executable with a private invitation and wait for read
   * approval, up to five minutes by default. Keep the invitation secret and close the
   * resulting session when done.
   */
  static async connect(
    executable: string,
    invitation: string,
    { approvalTimeoutMs = 300000 } = {},
  ) {
    if (!Number.isFinite(approvalTimeoutMs) || approvalTimeoutMs < 0)
      throw new SDKError("INVALID_ARGUMENT", "等待时间必须是非负毫秒数。");
    const session = new Session(executable, invitation);
    const desk = new Desktop(session);
    try {
      await session.initialize();
      const end = performance.now() + approvalTimeoutMs;
      // Initialization only pairs the adapter. Retry this one read, and only
      // while the window explicitly reports a pending decision.
      for (;;) {
        try {
          await desk.inspect(undefined, { limit: 1 });
          return desk;
        } catch (error) {
          if (!(error instanceof SDKError) || error.code !== "APPROVAL_PENDING")
            throw error;
        }
        const left = end - performance.now();
        if (left <= 0)
          throw new SDKError("APPROVAL_TIMEOUT", "工作台尚未批准本次连接。");
        await delay(Math.min(left, 400));
      }
    } catch (error) {
      desk.close();
      throw error;
    }
  }
  /**
   * Read the visible or named circuit, initially up to 40 items by default. Use
   * `DesktopPage.allItems()` to fetch the remaining pages.
   */
  async inspect(circuit?: string, { limit = 40 } = {}) {
    const data = await this.#session.call<Inspection>("inspect_circuit", {
      circuit,
      limit,
    });
    if (
      typeof data.snapshot !== "string" ||
      !data.snapshot ||
      typeof data.circuit !== "string" ||
      !Array.isArray(data.items) ||
      !data.view?.circuit ||
      !data.proposals ||
      typeof data.proposals.enabled !== "boolean" ||
      !("pending" in data.proposals)
    )
      invalid();
    return new DesktopPage(this.#session, data, limit);
  }
  /**
   * Collect a read-only drawing for inspection and independent experiments. Source
   * paths, XML, component bounds and PNGs are unavailable.
   */
  snapshot(): Promise<DesktopSnapshot> {
    return snapshot(this.#session);
  }
  /**
   * End this invitation. Keep the connection open until any pending proposal has been
   * reviewed.
   */
  close() {
    this.#session.close();
  }
  [Symbol.dispose]() {
    this.close();
  }
}

/**
 * One circuit page from `Desktop.inspect()`. Reinspect after a change to the
 * workbench view, document or review permissions.
 */
export class DesktopPage {
  #session: Session;
  #data: Inspection;
  #limit: number;
  /** @internal */
  constructor(session: Session, data: Inspection, limit: number) {
    this.#session = session;
    this.#limit = limit;
    this.#data = data;
    Object.freeze(data.proposals);
    Object.freeze(data.view);
  }
  /**
   * Name of the inspected definition. `view.circuit` identifies the visible
   * definition.
   */
  get circuit() {
    return this.#data.circuit;
  }
  /** Token binding further reads and proposals to the inspected state. */
  get snapshot() {
    return this.#data.snapshot;
  }
  /** Document revision at inspection. */
  get revision() {
    return this.#data.revision;
  }
  /** Whether the inspected workbench document has unsaved changes. */
  get dirty() {
    return this.#data.dirty;
  }
  /** Visible circuit, instance path and selection at inspection. */
  get view() {
    return this.#data.view;
  }
  /** Names of definitions in the inspected document. */
  get circuits() {
    return this.#data.circuits;
  }
  /**
   * Review permissions and pending proposal at inspection. Only one proposal may be
   * pending.
   */
  get proposals() {
    return this.#data.proposals;
  }
  /** Items on this page. Use `allItems()` to read the entire definition. */
  get items() {
    return this.#data.items;
  }
  /** Next item offset or null when the page is complete. */
  get next() {
    return this.#data.next;
  }
  /** Read all items across pages while checking snapshot identity. */
  allItems() {
    return allItems(this.#session, this.#data, this.#limit);
  }
  /**
   * Request a page of native connection data for the specified IDs. For typed
   * terminal queries use `Desktop.snapshot()`.
   */
  connections(
    ids?: readonly string[],
    { offset = 0, limit = 40 }: PageOptions = {},
  ) {
    return this.#session.call<Record<string, unknown>>("trace_connections", {
      circuit: this.circuit,
      snapshot: this.snapshot,
      ids,
      offset,
      limit,
    });
  }
  /**
   * Read live signals without advancing time. Check `available` for a matching frame.
   * Successive pages can reflect different clock ticks.
   */
  signals(
    ids?: readonly string[],
    { offset = 0, limit = 40 }: PageOptions = {},
  ) {
    return this.#session.call<DesktopSignals>("read_signals", {
      snapshot: this.snapshot,
      ids,
      offset,
      limit,
    });
  }
  /**
   * Run isolated vector checks and return the adapter result. Use `Vectors.check()`
   * on a snapshot for a typed report.
   */
  checkVectors(vectors: Vectors) {
    return this.#session.call<Record<string, unknown>>("check_vectors", {
      circuit: this.circuit,
      snapshot: this.snapshot,
      vectors: rows(vectors),
    });
  }
  /**
   * Run a timing plan and return the adapter result. Use `Sequence.check()` on a
   * snapshot for a typed report.
   */
  checkTiming(sequence: Plan | Sequence) {
    return this.#session.call<Record<string, unknown>>("check_timing", {
      circuit: this.circuit,
      snapshot: this.snapshot,
      sequence,
    });
  }
  /**
   * Send an enabled change on the visible circuit for user review. `pending` means
   * the decision is outstanding. Keep the session open.
   */
  propose(reason: string, change: Proposal = {}) {
    return this.#offer(reason, change, false);
  }
  /**
   * Create a private candidate for testing when proposals and previews are enabled.
   * Call `candidate.propose()` to request review or close it to discard.
   */
  preview(reason: string, change: Proposal = {}) {
    return this.#offer(reason, change, true);
  }
  /**
   * Submit a replacement for one input branch for review. Pass the target first, then
   * the new source, using snapshot ports or `[componentId, index]` pairs.
   */
  async replaceInput(
    target: Endpoint,
    source: Endpoint,
    { reason, ...checks }: Checks & { reason: string },
  ) {
    return this.#offer(
      reason,
      {
        ...checks,
        replaceInput: {
          source: this.#endpoint(source),
          target: this.#endpoint(target),
        },
      },
      false,
    );
  }
  /**
   * Privately test the same input replacement as `replaceInput()` before deciding
   * whether to propose it.
   */
  async previewInput(
    target: Endpoint,
    source: Endpoint,
    { reason, ...checks }: Checks & { reason: string },
  ) {
    return this.#offer(
      reason,
      {
        ...checks,
        replaceInput: {
          source: this.#endpoint(source),
          target: this.#endpoint(target),
        },
      },
      true,
    );
  }
  #member(item: Component | Port) {
    const c = item.circuit,
      doc = c.owner;
    if (
      !(doc instanceof DesktopSnapshot) ||
      c.name !== this.circuit ||
      c.instance.length ||
      !doc.belongsTo(this.#session, this.#data)
    )
      throw new SDKError(
        "REFERENCE",
        "请使用本次连接的可见电路定义中的元件或端口。",
      );
    item.check();
  }
  #endpoint(input: Endpoint) {
    if (input instanceof Port) {
      this.#member(input);
      return input.address();
    }
    const [component, port] = input;
    if (
      typeof component !== "string" ||
      !Number.isSafeInteger(port) ||
      port < 0
    )
      throw new TypeError("需要元件 ID 与从零开始的端口索引");
    return { component, port };
  }
  #offer(reason: string, change: Change, preview: false): Promise<PendingEdit>;
  #offer(
    reason: string,
    change: Change,
    preview: true,
  ): Promise<DesktopCandidate>;
  async #offer(
    reason: string,
    { removeWires, wires, attributes, vectors, sequence, replaceInput }: Change,
    preview: boolean,
  ) {
    if (this.view.circuit !== this.circuit || !this.proposals.enabled)
      throw new SDKError(
        "REVIEW_DISABLED",
        "请在工作台开启修改建议并重新读取可见电路。",
      );
    if (this.proposals.pending !== null)
      throw new SDKError(
        "REVIEW_PENDING",
        "已有待审建议，请等待处理后重新读取电路。",
      );
    // Older adapters may ignore unrecognized fields and submit immediately.
    if (preview && this.proposals.previewOnly !== true)
      throw new SDKError(
        "UNSUPPORTED",
        "当前工作台不支持私下试改，请更新工作台。",
      );
    const changes =
      attributes && !Array.isArray(attributes)
        ? Array.from(
            attributes as ReadonlyMap<Component, Record<string, string>>,
            ([part, values]) => {
              if (!(part instanceof Component))
                throw new TypeError("请用元件作键");
              this.#member(part);
              return { component: part.id, values };
            },
          )
        : attributes;
    const args = {
      snapshot: this.snapshot,
      reason,
      removeWires,
      wires,
      attributes: changes,
      replaceInput,
      vectors: vectors && rows(vectors),
      sequence,
    };
    if (!preview) {
      return pending(
        await this.#session.call<PendingEdit>("propose_edits", args),
        this.circuit,
      );
    }
    const receipt = await this.#session.call<Candidate>("propose_edits", {
      ...args,
      previewOnly: true,
    });
    return (await snapshot(
      this.#session,
      this.#data,
      receipt,
    )) as DesktopCandidate;
  }
}
