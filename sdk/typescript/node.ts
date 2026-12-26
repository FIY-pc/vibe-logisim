/** Node bindings for the same file service and desktop branches as Python. */
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { realpath } from "node:fs/promises";
import type {
  ClockState,
  ComponentState,
  LiveComponent,
  Point,
} from "./index.ts";
import { EditableProject, type Snapshot } from "./node/documents.ts";
import { focusOn, targets, type Targets } from "./node/drawing.ts";
import { Pipe, SDKError, saveImage } from "./node/pipe.ts";

export { Project, Drawing, EditableProject, Draft } from "./node/documents.ts";
export {
  Circuit,
  Component,
  Port,
  Wire,
  Bit,
  type BatchDrawing,
  type PinSettings,
  type Search,
  type Attributes,
  type Position,
  type PlaceOptions,
  type RouteOptions,
  type Routes,
  type Target,
  type Targets,
} from "./node/drawing.ts";
export { SDKError } from "./node/pipe.ts";
export type { Link } from "./node/networks.ts";
export { Fragment, type Connection } from "./node/fragment.ts";
export type { SymbolOptions } from "./node/symbols.ts";
export {
  SheetSnapshot,
  SheetDiff,
  type Preservation,
} from "./node/preserve.ts";
export * from "./node/simulation.ts";
export * from "./node/peripherals.ts";
export * from "./node/desktop.ts";

type Source = { window: string; document: string; revision: string };
type View = { circuit: string; instance: string[]; selection: string[] };
/**
 * Current document and view in an authorized workbench window. The path can be null
 * for unsaved work.
 */
export type WindowInfo = Source &
  View & { name: string; path: string | null; dirty: boolean };
/**
 * Canvas selection captured at copy time. Use `root` then follow `instance` via
 * `Component.inside` to find the selected objects.
 */
export type CanvasReference = Source &
  View & {
    kind?: "canvas";
    id: string;
    label: string;
    root: string;
    /**
     * Whether the original document and revision are still current. Only `current`
     * references can attach.
     */
    status: "current" | "inactive" | "changed";
    bounds: Point & { width: number; height: number };
    /**
     * Optional readings from the copy operation. Query `AttachedProject.sample()` for
     * a fresh frame.
     */
    sample?: {
      runId: string;
      ticks: number;
      commandSequence: number;
      values: ({ id: string } & (
        | Pick<LiveComponent, "input" | "ports" | "display" | "axes">
        | { bits: string }
      ))[];
    };
    items: (
      | {
          kind: "component";
          id: string;
          name: string;
          location: Point;
          label?: string;
        }
      | { kind: "wire"; id: string; from: Point; to: Point }
    )[];
    /**
     * Requested image path, null when no image was captured, or absent when no path
     * was requested.
     */
    image?: string | null;
  };
/** A copied history entry. Its revision is the result of that edit. */
export type ChangeReference = Source & {
  kind: "change";
  id: string;
  label: string;
  entry: string;
  status: "current" | "inactive" | "changed";
  image?: null;
};
/** Check for `kind === "change"` before using canvas selection fields. */
export type Reference = CanvasReference | ChangeReference;
type ChangeVersion = {
  revision: string;
  /** Absent for summaries, null if this definition did not exist. */
  xml?: string | null;
};
/** One workbench edit and the document as of the time of this read. */
export type DesktopChange = {
  kind: "change";
  id: string;
  window: string;
  document: string;
  entry: string;
  label: string;
  /** Definitions differing between before and after. */
  changedCircuits: string[];
  /** Definitions differing between after and current. */
  currentChangedCircuits: string[];
  /** Present when the caller requested a particular definition's XML. */
  circuit?: string;
  before: ChangeVersion;
  after: ChangeVersion;
  current: ChangeVersion;
};
/**
 * Specify a canvas reference, a `Client.change()` result, or a window and/or
 * path. Exactly one current document must match.
 */
export type AttachOptions = {
  reference?: string | Reference;
  change?: DesktopChange;
  window?: string;
  path?: string;
};

function identity() {
  const keys = [
    "VIBE_WORKSPACE_CONNECTION",
    process.platform === "win32" ? "LOCALAPPDATA" : "HOME",
    "VIBE_SDK_APP",
    "VIBE_SDK_BIN",
    "VIBE_WORKBENCH_RESOURCES",
    "PATH",
  ];
  return createHash("sha256")
    .update(JSON.stringify(keys.map((k) => process.env[k])))
    .digest("hex");
}
function same(a: Source, b: Source) {
  return (
    a.window === b.window &&
    a.document === b.document &&
    a.revision === b.revision
  );
}
function keyFor(text: string) {
  const token = /^[0-9a-f]{12}$/;
  const matches = token.test(text.trim())
    ? [text.trim()]
    : [...text.matchAll(/(?<![0-9A-Za-z_])VL#([0-9A-Za-z_]*)/g)].map(
        (m) => m[1],
      );
  if (!matches.length || matches.some((m) => !token.test(m)))
    throw new SDKError("REFERENCE", "请粘贴完整的引用。");
  if (matches.length > 1)
    throw new SDKError("AMBIGUOUS", "有多处引用，请指定要使用的那一处。");
  return matches[0];
}
function validChange(value: DesktopChange, circuit?: string) {
  return (
    value?.kind === "change" &&
    [value.id, value.window, value.document, value.entry, value.label].every(
      (s) => typeof s === "string" && s,
    ) &&
    [value.changedCircuits, value.currentChangedCircuits].every(
      (names) =>
        Array.isArray(names) && names.every((s) => typeof s === "string"),
    ) &&
    value.circuit === circuit &&
    [value.before, value.after, value.current].every(
      (v) =>
        typeof v?.revision === "string" &&
        v.revision &&
        (circuit === undefined
          ? v.xml === undefined
          : v.xml === null || typeof v.xml === "string"),
    )
  );
}
async function read(
  pipe: Pipe,
  id: string,
  image?: string,
): Promise<Reference> {
  const value = await pipe.request<Reference & { png?: string }>("reference", {
    id,
    image: image !== undefined,
  });
  if (
    value?.id !== id ||
    ![value.window, value.document, value.revision].every(
      (s) => typeof s === "string" && s,
    ) ||
    typeof value.label !== "string" ||
    (value.kind === "change" &&
      (typeof value.entry !== "string" || !value.entry)) ||
    !["current", "inactive", "changed"].includes(value.status)
  )
    throw new SDKError("PROTOCOL", "无法确认引用的来源");
  const { png, ...ref } = value;
  if (image !== undefined) {
    ref.image = null;
    if (png != null) {
      await saveImage(image, png);
      ref.image = image;
    }
  }
  return ref;
}
async function canonical(path: string) {
  const full = await realpath(path).catch(() => resolve(path));
  return process.platform === "win32" ? full.toLowerCase() : full;
}

type Branch = Snapshot & {
  document: string;
  desktop: View & { autoSave: boolean };
};
/**
 * Live workbench readings for one instance and frame. Check `available` before
 * reading `components`. A display's `ports` are its current wires and `display` holds
 * accepted input bits in port order.
 */
export type DesktopSignals = { snapshot: string } & (
  | { available: false }
  | {
      available: true;
      root: string;
      circuit: string;
      instance: string[];
      startedAt: number;
      at: number;
      commandSequence: number;
      clock: Omit<ClockState, "failure" | "actualFrequency"> & {
        failed: boolean;
      };
      components: ComponentState[];
      total: number;
      offset: number;
      next: number | null;
    }
);
/**
 * Result of `AttachedProject.apply()` or `replace()`. `applied` confirms the
 * workbench change. Check `saved`, `dirty` and any warning separately.
 */
export type DesktopReceipt = {
  /** Whether the workbench saved during this operation. */
  saved: boolean;
  /** Whether the document still contains unsaved edits. */
  dirty: boolean;
  warning?: string;
  /** Optional VL# reference for Client.change(). Its absence never implies failure. */
  change?: string;
  /** The edit succeeded but the branch can no longer be used. Do not retry. */
  detached?: true;
} & ({ state: "applied"; revision: string } | { state: "unchanged" });

/**
 * Workbench document summary with per-definition counts, pin descriptions and
 * optional component details.
 */
export type DesktopOutline = {
  name: string;
  sourceVersion: string | null;
  main: string;
  revision: string;
  libraries: Record<string, string>;
  circuits: {
    name: string;
    components: number;
    wires: number;
    subcircuits: Record<string, number>;
    pins: {
      name: string;
      id: string;
      width: string;
      direction: "in" | "out";
    }[];
    parts?: {
      id: string;
      kind: string;
      library: string | null;
      origin: string;
      label: string;
      x: number;
      y: number;
    }[];
  }[];
};

/**
 * Authorized access to an open workbench document including unsaved edits. Drafts and
 * simulations stay private. `apply()` and `replace()` change the workbench
 * immediately and may trigger auto-save.
 */
export class AttachedProject extends EditableProject<DesktopReceipt> {
  /** Identifies the workbench as the source of this drawing. */
  override get origin() {
    return "desktop" as const;
  }
  #view: Branch["desktop"];
  /**
   * View and auto-save setting at attachment or the last accepted edit. A copied
   * `Reference` describes the earlier copy operation.
   */
  get view() {
    return this.#view;
  }
  readonly window: string;
  /**
   * Original reference when attached through `Client.reference()` or a copied
   * identifier.
   */
  readonly referenced?: CanvasReference;
  readonly #release: () => void;
  /** Use `Client.attach()` or `Project.attach()` to obtain a verified branch. */
  constructor(
    pipe: Pipe,
    branch: Branch,
    window: string,
    ref: CanvasReference | undefined,
    release: () => void,
  ) {
    super(pipe, branch);
    this.#view = branch.desktop;
    this.window = window;
    this.referenced = ref;
    this.#release = release;
  }
  /**
   * Read up to 100 live components from the matching instance. Use `next` as the next
   * offset. The clock can advance between pages. Use `sample()` for a single-frame
   * comparison.
   */
  signals(ids?: readonly string[], { offset = 0 } = {}) {
    return this.request<DesktopSignals>("signals", { ids, offset });
  }
  /**
   * Read up to 2048 live components in one workbench frame without advancing the
   * clock. Check `available`. Compare `ports` with `display` to distinguish present
   * wires from accepted data. For controlled stimuli, use `simulate()`.
   */
  sample(ids?: readonly string[]) {
    return this.request<DesktopSignals>("signals", { ids, complete: true });
  }
  /**
   * Get a structured project summary. Pass a circuit name to include component
   * details.
   */
  outline(circuit?: string, options?: { json?: true }): Promise<DesktopOutline>;
  /** Request a text outline of the whole project or one named definition. */
  outline(
    circuit: string | undefined,
    options: { json: false },
  ): Promise<string>;
  outline(circuit?: string, { json = true } = {}) {
    return this.request<DesktopOutline | string>("outline", { circuit, json });
  }
  /**
   * Submit complete `.circ` XML as one workbench edit. Preserve library declarations.
   * Check the returned receipt for auto-save, warnings or detachment. Use `edit()`
   * and `apply()` for targeted changes.
   */
  async replace(xml: string, { title = "修改电路" } = {}) {
    if (typeof xml !== "string") throw new TypeError("请提供 .circ 文本");
    return this.accept(await this.request("replace", { xml, title }));
  }
  protected override accept(result: unknown): DesktopReceipt {
    const branch = result as Branch & {
      receipt: DesktopReceipt;
      detached?: boolean;
    };
    const receipt = branch?.receipt;
    if (
      !receipt ||
      typeof receipt.dirty !== "boolean" ||
      typeof receipt.saved !== "boolean" ||
      !(
        receipt.state === "unchanged" ||
        (receipt.state === "applied" &&
          typeof receipt.revision === "string" &&
          receipt.revision)
      )
    ) {
      this.close();
      throw new SDKError(
        "PROTOCOL",
        "无法核对提交回执，请检查工作台，勿重复提交。",
      );
    }
    const revision =
      receipt.state === "applied" ? receipt.revision : this.revision;
    if (
      branch.detached ||
      branch.document !== this.document ||
      branch.revision !== revision ||
      !branch.desktop
    ) {
      this.close();
      return { ...receipt, detached: true };
    }
    this.setSnapshot(branch);
    this.#view = branch.desktop;
    return receipt;
  }
  /**
   * Release the branch and its private resources without closing the workbench
   * window.
   */
  override close() {
    this.#release();
    super.close();
  }
}

/**
 * Discover and edit documents shared by a local workbench. Keep one Client for
 * attachment and location links. For an invitation requiring review use
 * `Desktop.connect()`.
 */
export class Client {
  #identity = identity();
  #closed = false;
  #discovery?: Pipe;
  #branches = new Map<AttachedProject, Pipe>();
  #attaching = new Set<Pipe>();
  #check() {
    if (this.#closed) throw new SDKError("CLOSED", "客户端已关闭");
    if (this.#identity !== identity())
      throw new SDKError(
        "STALE_WORKSPACE",
        "工作台连接环境已改变，请重新创建 Client",
      );
  }
  #lookup() {
    this.#check();
    if (!this.#discovery || this.#discovery.closed)
      this.#discovery = new Pipe(true);
    return this.#discovery;
  }
  /**
   * List authorized windows and their current document, revision, selection and
   * unsaved status.
   */
  async windows() {
    return this.#lookup().request<WindowInfo[]>("windows");
  }
  /**
   * Resolve exactly one copied `VL#` reference or bare ID. Optionally write its
   * original image to a new path. For `kind === "change"` use `change(text)`.
   * Check a canvas reference's `status` before attachment.
   */
  async reference(text: string, { image }: { image?: string } = {}) {
    this.#check();
    const id = keyFor(text);
    return read(this.#lookup(), id, image);
  }

  /**
   * Review an edit using a receipt's `change` or one copied VL# reference.
   * Pass `circuit` to include that definition's XML before, after and currently.
   * Use `attach({ change: result })` to work on the current version.
   */
  async change(text: string, { circuit }: { circuit?: string } = {}) {
    this.#check();
    const id = keyFor(text);
    if (
      circuit !== undefined &&
      (typeof circuit !== "string" || !circuit.trim())
    )
      throw new TypeError("请指定电路名称");
    const result = await this.#lookup().request<DesktopChange>("change", {
      id,
      circuit,
    });
    if (!validChange(result, circuit) || result.id !== id)
      throw new SDKError(
        "PROTOCOL",
        "工作台返回的改动与请求不符，请重新读取。",
      );
    return result;
  }

  /**
   * Attach to exactly one authorized, currently open document. With no selector the
   * window must be unambiguous. `path` filters open windows. Use `Project.open()` for
   * disk contents. Reattach after `STALE_WORKSPACE` and check the latest edit before
   * retrying.
   */
  async attach({ path, window, reference, change }: AttachOptions = {}) {
    this.#check();
    if (change !== undefined) {
      if (path !== undefined || window !== undefined || reference !== undefined)
        throw new TypeError("请单独使用 change");
      if (!validChange(change, change?.circuit))
        throw new SDKError(
          "REFERENCE",
          "请先用 client.change(text) 读取改动。",
        );
    }
    if (reference !== undefined && (path !== undefined || window !== undefined))
      throw new TypeError("请单独使用 reference");
    const id =
      reference === undefined
        ? undefined
        : keyFor(typeof reference === "string" ? reference : reference.id);
    const pipe = new Pipe(true);
    this.#attaching.add(pipe);
    try {
      let ref: CanvasReference | undefined;
      let expected: Source | undefined;
      if (id) {
        const found = await read(pipe, id);
        if (found.kind === "change")
          throw new SDKError(
            "REFERENCE",
            "这是改动引用，请先用 client.change(text) 读取改动。",
          );
        ref = found;
        if (
          ref.status !== "current" ||
          (typeof reference === "object" && !same(reference, ref))
        )
          throw new SDKError("STALE_WORKSPACE", "引用已变化或原文档未激活");
        window = ref.window;
        expected = ref;
      } else if (change) {
        // The copied entry names the historical result. Only the current
        // revision as of the review may be used to start a new branch.
        const { id, entry, document, after, current } = change;
        window = change.window;
        expected = { window, document, revision: current.revision };
        const revision = after.revision;
        const original = await read(pipe, keyFor(id));
        if (
          original.kind !== "change" ||
          original.status === "inactive" ||
          original.id !== id ||
          original.entry !== entry ||
          !same(original, { window, document, revision })
        )
          throw new SDKError(
            "STALE_WORKSPACE",
            "原改动或文档已变化，请重新核对。",
          );
      }
      const expectedPath =
        path === undefined ? undefined : await canonical(path);
      const choices = [];
      for (const current of await pipe.request<WindowInfo[]>("windows")) {
        if (window !== undefined && current.window !== window) continue;
        if (
          expectedPath !== undefined &&
          (!current.path || (await canonical(current.path)) !== expectedPath)
        )
          continue;
        choices.push(current);
      }
      if (!choices.length)
        throw new SDKError("NOT_FOUND", "找不到对应的当前电路。");
      if (choices.length !== 1)
        throw new SDKError("AMBIGUOUS", "找到多个工作区，请指定窗口或引用。");
      const target = choices[0];
      if (expected && !same(target, expected))
        throw new SDKError("STALE_WORKSPACE", "工作台已切换文档或修订");
      const result = await pipe.request<Branch>("attach", { target });
      this.#check();
      if (
        typeof target.document !== "string" ||
        !target.document ||
        typeof target.revision !== "string" ||
        !target.revision ||
        result?.document !== target.document ||
        result.revision !== target.revision
      )
        throw new SDKError("STALE_WORKSPACE", "连接期间文档或修订已改变");
      const doc = new AttachedProject(pipe, result, target.window, ref, () => {
        this.#branches.delete(doc);
      });
      this.#branches.set(doc, pipe);
      return doc;
    } catch (e) {
      pipe.close();
      throw e;
    } finally {
      this.#attaching.delete(pipe);
    }
  }

  /**
   * Return a local link to current targets without moving the workbench view. Select
   * targets in one instance attached through this client. Links can expire when the
   * document or connection changes.
   */
  location(highlight?: Targets, { mark }: { mark?: Targets } = {}) {
    return this.#point("location", highlight, mark);
  }
  /**
   * Immediately show the specified objects in their workbench window and return a
   * location link. For a link without changing the view use `location()`.
   */
  show(highlight?: Targets, { mark }: { mark?: Targets } = {}) {
    return this.#point("show", highlight, mark);
  }
  async #point(op: "location" | "show", highlight?: Targets, mark?: Targets) {
    this.#check();
    const c = (targets(highlight)[0] ?? targets(mark)[0])?.circuit;
    if (!c) throw new TypeError("请至少指定一个元件、端口或导线");
    c.owner.check();
    const pipe =
      c.owner instanceof AttachedProject
        ? this.#branches.get(c.owner)
        : undefined;
    if (!pipe)
      throw new SDKError(
        "REFERENCE",
        "请选择这个 Client 接入的工作台文档中的对象",
      );
    const focus = focusOn(c, { highlight, mark });
    const result = await pipe.request<{ url: string }>(op, {
      revision: c.owner.revision,
      draft: null,
      circuit: c.name,
      focus,
    });
    const valid =
      /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})\/#[0-9a-f]{32}$/.exec(
        result?.url,
      );
    if (!valid || valid[0] !== result.url || Number(valid[1]) > 65535)
      throw new SDKError("PROTOCOL", "工作台没有返回有效的本机定位链接");
    return result.url;
  }

  /**
   * Close this client and all its branches. The workbench and its sharing settings
   * stay open.
   */
  close() {
    this.#closed = true;
    this.#discovery?.close();
    for (const pipe of this.#attaching) pipe.close();
    for (const doc of this.#branches.keys()) doc.close();
  }
  [Symbol.dispose]() {
    this.close();
  }
}
