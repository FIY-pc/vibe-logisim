/** The invitation returns a paginated, restricted projection. Reassemble it
 * only within one design/selection. Private candidates never address the live
 * workspace or share experiments with another snapshot. */
import { Drawing, type Snapshot } from "./documents.ts";
import { Component, Port } from "./drawing.ts";
import type { Observation, End } from "./networks.ts";
import type { Component as Part, Point, Wire } from "../index.ts";
import { Session, invalid } from "./desktop-session.ts";
import { SDKError } from "./pipe.ts";
import {
  Failure,
  CircuitTest,
  TimingReport,
  VectorReport,
  type Sequence,
  type Vectors,
} from "./simulation.ts";

/** A wire or component record visible through an invitation. */
export type DesktopItem =
  | ({ kind: "wire" } & Wire)
  | {
      kind: "component";
      id: string;
      part: string;
      location: Point;
      attributes: Record<string, string>;
      origin: string;
      subcircuit: boolean;
    };
type Identity = {
  document: string;
  scope: string;
  revision: string;
  dependencies: string;
};
interface Page<T> {
  circuit: string;
  snapshot: string;
  items: T[];
  next: number | null;
}
export type Inspection = Page<DesktopItem> &
  Identity & {
    portSnapshot?: string;
    dirty: boolean;
    main: string;
    circuits: string[];
    proposals: {
      enabled: boolean;
      previewOnly?: boolean;
      pending: string | null;
      last: unknown;
    };
    view: {
      circuit: string;
      selection: string[];
      instance: string[];
      selectionCount: number;
    };
  };
function stale(): never {
  throw new SDKError("STALE", "电路或视图已改变，请重新读取工作台快照。");
}

const fields = ["scope", "document", "revision", "dependencies"] as const;
function verifyIdentity(page: Identity, expected: Identity) {
  for (const key of fields) {
    if (!page[key] || typeof page[key] !== "string") invalid();
    if (page[key] !== expected[key]) stale();
  }
}
async function collect<T, P extends Page<T>>(
  first: P,
  fetch: (offset: number) => Promise<P>,
  identity?: Identity,
): Promise<T[]> {
  const items: T[] = [];
  let page = first,
    offset = 0;
  while (true) {
    if (page.snapshot !== first.snapshot || page.circuit !== first.circuit)
      stale();
    if (identity) verifyIdentity(page as P & Identity, identity);
    if (!Array.isArray(page.items)) invalid();
    items.push(...page.items);
    if (page.next === null) return items;
    if (
      !Number.isSafeInteger(page.next) ||
      page.next <= offset ||
      !page.items.length ||
      (identity && page.next !== items.length)
    )
      invalid();
    offset = page.next;
    page = await fetch(offset);
  }
}
export function allItems(
  session: Session,
  first: Inspection,
  limit: number,
  candidate?: string,
) {
  return collect<DesktopItem, Inspection>(
    first,
    (offset) =>
      session.call("inspect_circuit", {
        circuit: first.circuit,
        snapshot: first.snapshot,
        offset,
        limit,
        candidate,
      }),
    first,
  );
}

type PortRow =
  | {
      componentId: string;
      factoryClass: string;
      factoryName: string;
      location: Point;
      ends: End[];
      tunnelGroup?: string;
    }
  | {
      widthConflict: number;
      points: Observation["widthIncompatibilities"][number]["points"];
    }
  | { atom: Observation["wires"][number] }
  | { bundle: Observation["wireBundles"][number] }
  | { segment: Wire };
type Ports = Page<PortRow> & {
  widthIncompatibilities: number;
  revision?: string;
};
async function network(
  first: Ports,
  fetch: (offset: number) => Promise<Ports>,
) {
  const parts = new Map<string, Observation["components"][number]>();
  const nets = new Map<string, Observation["bitNets"][number]["contacts"]>();
  const uncertain = new Set<string>(),
    groups = new Map<string, Set<string>>();
  const wires: Wire[] = [];
  const focus: Observation = {
    circuit: first.circuit,
    components: [],
    widthIncompatibilities: [],
    wires: [],
    wireBundles: [],
    bitNets: [],
    uncertainNets: [],
    tunnels: [],
  };
  // A large component can span multiple pages. Cursor units are terminals or
  // conflict points, so advancing by a count of component rows loses pins.
  for (const row of await collect<PortRow, Ports>(first, fetch)) {
    if ("atom" in row) focus.wires.push(row.atom);
    else if ("bundle" in row) focus.wireBundles.push(row.bundle);
    else if ("segment" in row) wires.push(row.segment);
    else if ("widthConflict" in row) {
      const list = focus.widthIncompatibilities;
      if (row.widthConflict === list.length) list.push({ points: [] });
      if (row.widthConflict !== list.length - 1 || row.widthConflict < 0)
        invalid();
      list[row.widthConflict].points.push(...row.points);
    } else {
      const id = row.componentId;
      if (!id || !Array.isArray(row.ends)) invalid();
      // An invitation includes terminal positions, but no component bounds.
      let part = parts.get(id);
      if (!part) {
        part = { ...row, ends: [] };
        parts.set(id, part);
      }
      if (row.tunnelGroup) {
        if (!groups.has(row.tunnelGroup))
          groups.set(row.tunnelGroup, new Set());
        groups.get(row.tunnelGroup)!.add(id);
      }
      for (const end of row.ends) {
        if (part.ends.some((e) => e.index === end.index)) invalid();
        part.ends.push(end);
        for (const bit of end.netBits ?? []) {
          if (!bit.netId) continue;
          if ("uncertain" in bit && bit.uncertain) uncertain.add(bit.netId);
          if (!nets.has(bit.netId)) nets.set(bit.netId, []);
          const contact = {
            componentId: id,
            endIndex: end.index,
            bit: bit.bit,
            location: end.location,
          };
          nets.get(bit.netId)!.push(contact);
        }
      }
    }
  }
  if (focus.widthIncompatibilities.length !== first.widthIncompatibilities)
    invalid();
  focus.components = [...parts.values()];
  focus.bitNets = Array.from(nets, ([netId, contacts]) => ({
    netId,
    contacts,
  }));
  focus.uncertainNets = [...uncertain].sort();
  const owned = new Map<string, Set<string>>();
  for (const { bundleId, wireId } of focus.wires) {
    if (!wireId || !bundleId) continue;
    if (!owned.has(bundleId)) owned.set(bundleId, new Set());
    owned.get(bundleId)!.add(wireId);
  }
  for (const bundle of focus.wireBundles)
    bundle.wireIds = [...(owned.get(bundle.bundleId) ?? [])].sort();
  for (const group of groups.values())
    for (const componentId of group)
      focus.tunnels.push({ componentId, sameLabelPeers: [...group] });
  return { focus, wires };
}

export type Candidate = Pick<Identity, "document" | "scope" | "revision"> & {
  id: string;
  state: "private";
  circuit: string;
};
/**
 * A submitted proposal awaiting the workbench user's decision. Check the page again
 * after review.
 */
export type PendingEdit = { id: string; state: "pending"; circuit: string };
export function pending(receipt: PendingEdit, circuit: string) {
  if (
    receipt.state !== "pending" ||
    receipt.circuit !== circuit ||
    typeof receipt.id !== "string" ||
    !receipt.id
  )
    invalid();
  return receipt;
}
type Message = Record<string, unknown>;
class Experiments {
  readonly session: Session;
  readonly identity: Identity;
  readonly tokens = new Map<string, { snapshot: string; ports: string }>();
  readonly candidate?: Candidate;
  #ended = false;
  #runs = new Map<string, string>();
  #queue = Promise.resolve();
  constructor(session: Session, identity: Identity, candidate?: Candidate) {
    this.session = session;
    this.identity = identity;
    this.candidate = candidate;
  }
  get closed() {
    return this.#ended || this.session.closed;
  }
  #operation<T>(work: () => Promise<T>): Promise<T> {
    const result = this.#queue.then(work);
    this.#queue = result.then(
      () => {},
      () => {},
    );
    return result;
  }
  #run<T>(action: Message) {
    return this.session.call<T>("run_experiment", {
      scope: this.identity.scope,
      candidate: this.candidate?.id,
      action,
    });
  }
  async #execute(op: string, args: Message): Promise<unknown> {
    const { revision, draft, ...inputs } = args;
    if (op === "observe") {
      if (inputs.mode === "layout")
        throw new SDKError("UNAVAILABLE", "桌面快照不含元件外形尺寸");
      const circuit = String(inputs.circuit),
        snapshot = this.tokens.get(circuit)?.ports;
      if (!snapshot) stale();
      const fetch = (offset: number) =>
        this.session.call<Ports>("inspect_ports", {
          candidate: this.candidate?.id,
          circuit,
          snapshot,
          offset,
          limit: 40,
          wiring: true,
        });
      return (await network(await fetch(0), fetch)).focus;
    }
    if (op === "picture")
      throw new SDKError(
        "UNAVAILABLE",
        "一次性连接不提供电路图，可用 show 提示查看位置。",
      );
    let expected = this.identity.revision;
    let action: Message = { ...inputs, op };
    if (op === "start" || op === "fragment") {
      if (revision !== expected || draft != null) stale();
      if (op === "fragment") {
        const pins = (
          inputs.pins as { component: string; port: number }[] | undefined
        )?.map(({ component, port }) => ({ component, port }));
        const first = await this.#run<Ports>({
          op,
          circuit: inputs.circuit,
          keep: inputs.keep,
          pins,
        });
        if (
          !first.snapshot ||
          first.circuit !== inputs.circuit ||
          !first.revision
        )
          invalid();
        const fragment = first.snapshot;
        if (!inputs.start) {
          const data = await network(first, async (offset) => {
            const page = await this.#run<Ports>({
              op: "page",
              offset,
              fragment,
            });
            if (page.revision !== first.revision) stale();
            return page;
          });
          return { ...data, revision: first.revision };
        }
        if (first.revision !== inputs.preview) stale();
        expected = first.revision;
        op = "start";
        action = { ...inputs.start, op, fragment };
      }
    } else if (
      !["tick", "until", "read", "reset", "set", "stop", "device"].includes(op)
    ) {
      throw new SDKError("READ_ONLY", "快照只供读取和独立实验。");
    } else if (!this.#runs.has(inputs.run as string))
      throw new SDKError("REFERENCE", "实验不属于这次快照");
    const result = await this.#run<{
      run: string;
      revision: string;
      stopped?: boolean;
    }>(action);
    if (op === "start") {
      if (
        !result.run ||
        typeof result.run !== "string" ||
        this.#runs.has(result.run)
      )
        invalid();
      this.#runs.set(result.run, expected);
    } else if (result.run !== inputs.run) invalid();
    if (op === "stop") {
      if (result.stopped !== true) invalid();
      this.#runs.delete(result.run);
    } else if (result.revision !== this.#runs.get(result.run)) invalid();
    return result;
  }
  request<T>(op: string, args: Message = {}): Promise<T> {
    return this.#operation(async () => {
      if (this.closed) throw new SDKError("CLOSED", "桌面实验已关闭");
      try {
        return (await this.#execute(op, args)) as T;
      } catch (error) {
        if (error instanceof SDKError && error.code === "STALE")
          this.#ended = true;
        throw error;
      }
    });
  }
  finish(action: "submit" | "discard") {
    return this.#operation(async () => {
      if (this.closed) {
        if (action === "discard") return;
        throw new SDKError("CLOSED", "候选已结束");
      }
      try {
        if (this.candidate) {
          const result = await this.session.call<PendingEdit>(
            "finish_preview",
            { candidate: this.candidate.id, action },
          );
          if (action === "submit")
            return pending(result, this.candidate.circuit);
        } else {
          let failure;
          for (const run of this.#runs.keys()) {
            try {
              await this.#execute("stop", { run });
            } catch (e) {
              failure ??= e;
            }
          }
          if (failure) throw failure;
        }
      } catch (error) {
        if (
          action !== "discard" ||
          !(error instanceof SDKError) ||
          !["STALE", "CLOSED", "DISCONNECTED"].includes(error.code)
        )
          throw error;
      } finally {
        this.#ended = true;
      }
    });
  }
  close() {
    return this.finish("discard");
  }
}

/**
 * Restricted drawing returned by `Desktop.snapshot()`. Experiments run in isolation.
 * File paths, rendering and direct edits are unavailable.
 */
export class DesktopSnapshot extends Drawing {
  /** @internal */
  readonly maxTicks = 65536;
  /** @internal */
  readonly experiments: Experiments;
  /** @internal */
  constructor(pipe: Experiments, view: Snapshot) {
    super(pipe, view);
    this.experiments = pipe;
  }
  /** @internal */
  belongsTo(session: Session, page: Inspection) {
    const pipe = this.experiments;
    if (pipe.session !== session || pipe.candidate) return false;
    verifyIdentity(pipe.identity, page);
    if (pipe.tokens.get(page.circuit)?.snapshot !== page.snapshot) stale();
    return true;
  }
  /**
   * Offer a location the user can choose to visit. A failed report includes its first
   * counterexample. A private candidate cannot offer locations.
   */
  async show(
    target: Component | Port | Failure | TimingReport | VectorReport,
    {
      message,
      cases,
    }: { message?: string; cases?: CircuitTest | Vectors | Sequence } = {},
  ) {
    this.check();
    if (this.experiments.candidate)
      throw new SDKError("READ_ONLY", "候选仅供独立实验。");
    if (target instanceof TimingReport || target instanceof VectorReport) {
      if (cases)
        throw new TypeError("报告已包含反例，另附用例时请指定元件或端口");
      cases = CircuitTest.fromFailure(target);
      if (target instanceof TimingReport) {
        const row = target.failed[0];
        message ??=
          "第 " +
          row.tick +
          " 步，预期 " +
          row.expected +
          "，读到 " +
          (row.value ?? row.bits);
        target = row.failure();
      } else {
        const row = target.failed[0],
          key = row.failedOutputs[0];
        message ??=
          "预期 " +
          row.expected[key] +
          "，读到 " +
          row.actual[key] +
          "（二进制）";
        target = await row.sample!.port(this, key);
      }
    }
    if (target instanceof Failure) {
      const batch = target.source.batch
        ? " · 第 " + target.source.batch + " 批输入"
        : "";
      message ??=
        "T" +
        target.ticks +
        batch +
        " · " +
        target.signal +
        " = " +
        target.actual +
        "，预期 " +
        target.expected.toString(2).padStart(target.actual.length, "0");
      target = await target.port(this);
    }
    if (
      !(target instanceof Component || target instanceof Port) ||
      target.circuit.owner !== this
    )
      throw new SDKError("REFERENCE", "请使用当前桌面快照中的元件或端口。");
    target.check();
    if (
      message !== undefined &&
      (typeof message !== "string" ||
        [...message].length > 240 ||
        /\p{C}/u.test(message))
    )
      throw new SDKError(
        "INVALID_ARGUMENT",
        "定位说明最多 240 字，请使用单行纯文本。",
      );
    const { root, instance } = target.circuit;
    const test =
      cases instanceof CircuitTest || !cases
        ? cases
        : new CircuitTest(target.circuit.name, cases);
    if (test && test.circuit !== target.circuit.name)
      throw new TypeError("用例指定的电路与定位对象不一致");
    const reply = await this.experiments.session.call<{ offered: boolean }>(
      "point_to",
      {
        scope: this.experiments.identity.scope,
        root,
        path: instance,
        component: target instanceof Port ? target.component.id : target.id,
        port: target instanceof Port ? target.index : undefined,
        message,
        cases: test?.toJSON().cases,
      },
    );
    if (!reply.offered) invalid();
  }
  /**
   * Finish private experiments and discard any unsubmitted candidate. The invitation
   * stays open.
   */
  override async close(): Promise<void> {
    this.release();
    await this.experiments.close();
  }
  override [Symbol.dispose]() {
    void this.close().catch(() => {});
  }
  async [Symbol.asyncDispose]() {
    await this.close();
  }
}

/**
 * Private result of `DesktopPage.preview()` or `previewInput()`. Simulate it before
 * requesting review. Closing without submission discards the change.
 */
export class DesktopCandidate extends DesktopSnapshot {
  /** A candidate identifies itself as a draft while remaining read-only. */
  override get origin() {
    return "draft" as const;
  }
  /**
   * End this private preview and queue it for user review. Keep the invitation open
   * until the user decides.
   */
  async propose() {
    this.check();
    const receipt = await this.experiments.finish("submit");
    return receipt ?? invalid();
  }
}

export async function snapshot(
  session: Session,
  source?: Inspection,
  receipt?: Candidate,
) {
  const candidate = receipt?.id;
  if (receipt && (!candidate || receipt.state !== "private" || !source))
    invalid();
  try {
    if (
      receipt &&
      (receipt.circuit !== source!.circuit ||
        receipt.scope === source!.scope ||
        receipt.revision === source!.revision ||
        typeof receipt.document !== "string" ||
        !receipt.document.startsWith("candidate:"))
    )
      invalid();
    const page = await session.call<Inspection>("inspect_circuit", {
      limit: 40,
      candidate,
    });
    verifyIdentity(
      page,
      receipt ? { ...receipt, dependencies: source!.dependencies } : page,
    );
    const pipe = new Experiments(session, page, receipt);
    const circuits: Snapshot["circuits"] = [];
    if (!Array.isArray(page.circuits)) invalid();
    for (const name of page.circuits) {
      if (pipe.tokens.has(name)) invalid();
      const sheet =
        page.circuit === name
          ? page
          : await session.call<Inspection>("inspect_circuit", {
              circuit: name,
              limit: 40,
              candidate,
            });
      verifyIdentity(sheet, page);
      if (!sheet.snapshot || typeof sheet.snapshot !== "string") invalid();
      pipe.tokens.set(name, {
        snapshot: sheet.snapshot,
        ports: sheet.portSnapshot ?? sheet.snapshot,
      });
      const components: Part[] = [],
        wires: Wire[] = [];
      for (const entry of await allItems(session, sheet, 40, candidate)) {
        if (entry.kind === "wire") wires.push(entry);
        else if (entry.kind === "component")
          components.push({
            id: entry.id,
            name: entry.part,
            location: entry.location,
            attributes: entry.attributes,
            library: entry.subcircuit ? null : entry.origin,
          });
        else invalid();
      }
      circuits.push({ name, components, wires });
    }
    if (!pipe.tokens.has(page.main) || !pipe.tokens.has(page.circuit))
      invalid();
    const view: Snapshot = {
      id: page.document,
      document: page.document,
      dependencies: page.dependencies,
      path: null,
      dirty: page.dirty,
      main: page.main,
      revision: page.revision,
      circuits,
    };
    return receipt
      ? new DesktopCandidate(pipe, view)
      : new DesktopSnapshot(pipe, view);
  } catch (error) {
    if (candidate)
      await session
        .call("finish_preview", { candidate, action: "discard" })
        .catch(() => {});
    throw error;
  }
}
