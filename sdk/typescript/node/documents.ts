import type { Operation } from "../generated/service.ts";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { Pipe, SDKError, saveImage } from "./pipe.ts";
import {
  renderDefinition,
  type RenderOptions,
  type Rendered,
} from "./render.ts";
import type {
  Circuit as Sheet,
  Component as Part,
  DocumentView,
} from "../index.ts";
import {
  Circuit,
  type Component,
  type Focus,
  type Picture,
} from "./drawing.ts";
import type {
  AttachOptions,
  AttachedProject,
  WindowInfo,
  Reference,
} from "../node.ts";
import type { VectorRow } from "./vectors.ts";
import type { End, Observation } from "./networks.ts";

type Channel = Pick<Pipe, "request" | "close" | "closed">;
export type Snapshot = Pick<
  DocumentView,
  "id" | "main" | "revision" | "circuits" | "path" | "dirty"
> &
  Partial<Pick<DocumentView, "libraries">> & {
    document?: string;
    dependencies?: string | null;
  };
type Patch = Omit<Snapshot, "circuits"> & {
  base: string;
  order: string[];
  imported?: string;
  placed?: { componentId: string; ends: Omit<End, "netBits">[] }[];
  circuits: (Sheet & { keep: { components: number; wires: number } })[];
};
type ChangeArgs = { circuit: string } & Record<string, unknown>;
type Fork = { id: string; view: Snapshot };

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

/**
 * A project, draft or read-only view. Use `main` or `circuit(name)` for a definition
 * and `Component.inside` for an instance. Only definitions belonging to a `Draft`
 * accept structural edits.
 */
export abstract class Drawing {
  #pipe: Channel;
  #view!: Snapshot;
  #dependencies!: string;
  #sheets = new Map<string, Circuit>();
  #observations = new Map<string, Promise<Observation>>();
  // Placement already measured these terminals. Net membership is never
  // cached here and must always be resolved against the current revision.
  #placed = new Map<Component, End[]>();
  #closed = false;
  readonly #draft: string | null;
  /** Private draft handle, or null on a project. Use `edit()` to create a draft. */
  get draft() {
    return this.#draft;
  }
  protected constructor(
    pipe: Channel,
    snapshot: Snapshot,
    draft: string | null = null,
  ) {
    this.#pipe = pipe;
    this.#draft = draft;
    this.setSnapshot(snapshot);
  }
  /** Whether this drawing has been released or disconnected. */
  get closed() {
    return this.#closed || this.#pipe.closed;
  }
  /** @internal */
  check() {
    if (this.closed) throw new SDKError("CLOSED", "工程或草稿已关闭");
  }
  /** Origin of this view, such as `file`, `memory`, `draft` or `desktop`. */
  get origin(): string {
    return this.draft
      ? "draft"
      : this.#view.document
        ? "desktop"
        : this.dirty || !this.path
          ? "memory"
          : "file";
  }
  /**
   * Opaque document identity. A draft and its parent have different identities even
   * before the first edit.
   */
  get document(): string {
    if (this.draft) return "draft:" + digest(this.draft);
    if (this.#view.document) return this.#view.document;
    if (!this.path) return "untitled:" + this.#view.id;
    return (
      "file:" +
      digest(process.platform === "win32" ? this.path.toLowerCase() : this.path)
    );
  }
  /**
   * Revision of the circuit structure. Driving an isolated simulation leaves it
   * unchanged.
   */
  get revision() {
    return this.#view.revision;
  }
  /**
   * Dependency fingerprint used together with document and revision to validate
   * observations.
   */
  get dependencies() {
    return this.#dependencies;
  }
  /** Whether the project snapshot contains unsaved changes. */
  get dirty() {
    return this.#view.dirty;
  }
  /** Path associated with the drawing, or null when unsaved or withheld. */
  get path() {
    return this.#view.path;
  }
  /**
   * Main circuit definition used by default for simulation. A workbench can be
   * displaying another sheet.
   */
  get main() {
    return this.circuit(this.#view.main);
  }
  /** All local circuit definitions in document order, each listed once. */
  get circuits(): readonly Circuit[] {
    return this.#view.circuits.map((c) => this.circuit(c.name));
  }
  /**
   * Library IDs mapped to descriptors. Restricted desktop snapshots withhold these
   * paths.
   */
  get libraries(): Readonly<Record<string, string>> {
    if (!this.#view.libraries)
      throw new SDKError("READ_ONLY", "桌面快照不共享元件库路径");
    return Object.fromEntries(
      this.#view.libraries.map((l) => [l.id, l.descriptor]),
    );
  }
  /** @internal */
  originOf(part: Part) {
    if (part.library === null)
      return this.#view.circuits.some((c) => c.name === part.name)
        ? "local"
        : "unknown";
    if (!this.#view.libraries) return part.library;
    const entry = this.#view.libraries.find((l) => l.id === part.library);
    return !entry
      ? "unknown"
      : entry.descriptor.startsWith("#")
        ? "builtIn"
        : "library";
  }
  /**
   * Look up a local definition by exact name. For a specific placement, enter through
   * `component.inside`.
   */
  circuit(name: string) {
    this.check();
    const circuit = this.#sheets.get(name);
    if (!circuit) throw new SDKError("NOT_FOUND", "找不到电路 " + name);
    return circuit;
  }
  /** @internal */
  containsDefinition(circuit: Circuit) {
    return this.#sheets.get(circuit.name) === circuit;
  }
  protected setSnapshot(
    snapshot: Snapshot,
    continuing = false,
    changedSymbol?: string,
  ) {
    if (
      new Set(snapshot.circuits.map((row) => row.name)).size !==
      snapshot.circuits.length
    )
      throw new SDKError("AMBIGUOUS", "电路名重复，无法确定定义");
    const previous = new Map(this.#view?.circuits.map((s) => [s.name, s]));
    const altered = new Set<string>();
    if (changedSymbol !== undefined) altered.add(changedSymbol);
    const pins = (s: Sheet) =>
      JSON.stringify(s.components.filter((p) => p.name === "Pin"));
    for (const sheet of snapshot.circuits) {
      const old = previous.get(sheet.name);
      if (old && old !== sheet && pins(old) !== pins(sheet))
        altered.add(sheet.name);
    }
    if (snapshot.dependencies !== undefined)
      this.#dependencies = snapshot.dependencies ?? "";
    if (this.#dependencies === undefined)
      throw new SDKError("PROTOCOL", "缺少工程依赖版本");
    this.#view = snapshot;
    this.#observations.clear();
    if (!continuing) this.#placed.clear();
    const next = new Map<string, Circuit>();
    for (const sheet of snapshot.circuits) {
      const current = this.#sheets.get(sheet.name);
      current?.refresh(sheet, continuing);
      next.set(sheet.name, current ?? new Circuit(this, sheet, sheet.name, []));
    }
    this.#sheets = next;
    for (const c of this.#sheets.values()) c.refreshInstances(altered);
  }
  /** @internal */
  async raw<T>(op: Operation, args: object = {}): Promise<T> {
    return this.#pipe.request<T>(op, args);
  }
  /** @internal */
  async request<T>(op: Operation, args: object = {}): Promise<T> {
    this.check();
    return this.raw<T>(op, {
      ...args,
      revision: this.revision,
      draft: this.draft,
    });
  }
  /** @internal */
  async change(op: Operation, args: ChangeArgs): Promise<string | undefined> {
    this.check();
    if (!this.draft)
      throw new SDKError("READ_ONLY", "请在 edit() 返回的草稿中修改");
    const patch = await this.request<Patch>(op, args);
    if (patch.id !== this.#view.id || patch.base !== this.revision)
      throw new SDKError("STALE_REVISION", "草稿改动与当前文档不符");
    if (patch.revision === this.revision) return;
    // Only the transport reuses equal prefixes. IDs can still have changed owners.
    const byName = new Map(this.#view.circuits.map((c) => [c.name, c]));
    for (const { keep, ...sheet } of patch.circuits) {
      const old = byName.get(sheet.name);
      function expand<T>(prefix: T[], n: number, suffix: T[]) {
        if (!Number.isSafeInteger(n) || n < 0 || n > prefix.length)
          throw new SDKError("PROTOCOL", "草稿内容不完整");
        return prefix.slice(0, n).concat(suffix);
      }
      byName.set(sheet.name, {
        ...sheet,
        components: expand(
          old?.components ?? [],
          keep.components,
          sheet.components,
        ),
        wires: expand(old?.wires ?? [], keep.wires, sheet.wires),
      });
    }
    const circuits = patch.order.map((name) => {
      const sheet = byName.get(name);
      if (!sheet) throw new SDKError("PROTOCOL", "缺少草稿电路 " + name);
      return sheet;
    });
    this.setSnapshot(
      { ...patch, circuits },
      true,
      op === "setSymbol" ? args.circuit : undefined,
    );
    const edit = args.edit as { kind: string } | undefined;
    if (op === "edit" && (edit?.kind === "place" || edit?.kind === "wire")) {
      const sheet = this.circuit(args.circuit);
      for (const part of this.#placed.keys())
        if (part.circuit !== sheet || !sheet.contains(part))
          this.#placed.delete(part);
    } else if (op !== "route") this.#placed.clear();
    for (const part of patch.placed ?? []) {
      this.#placed.set(
        this.circuit(args.circuit).component(part.componentId),
        part.ends.map((e) => ({ ...e, netBits: [] })),
      );
    }
    return patch.imported;
  }
  /** @internal */
  placed(part: Component) {
    const name = part.circuit.name;
    if (
      !this.#observations.has("electrical:" + name) &&
      !this.#observations.has("layout:" + name)
    )
      return this.#placed.get(part);
  }
  /** @internal */
  async observe(circuit: string, geometry = false): Promise<Observation> {
    this.check();
    const mode = geometry ? "layout" : "electrical";
    const key = mode + ":" + circuit;
    let observed =
      this.#observations.get("layout:" + circuit) ??
      this.#observations.get(key);
    if (!observed) {
      observed = this.request<Observation>("observe", { circuit, mode });
      this.#observations.set(key, observed);
      observed.catch(() => {
        if (this.#observations.get(key) === observed)
          this.#observations.delete(key);
      });
    }
    const view = this.#view;
    const data = await observed;
    this.check();
    if (view !== this.#view || data.circuit !== circuit)
      throw new SDKError("STALE_REVISION", "观测来自旧修订或其他电路");
    return data;
  }

  /**
   * Write a new PNG and return dimensions, revision and coverage. Defaults to the
   * main definition or the attached desktop view. Pass a measured `VectorRow` from
   * this exact drawing revision to show its readings. Use `Circuit.picture()` for
   * highlights.
   */
  async picture(
    path: string,
    { circuit, row }: { circuit?: string | Circuit; row?: VectorRow } = {},
  ) {
    if (circuit instanceof Circuit) {
      if (circuit.owner !== this || circuit.instance.length)
        throw new SDKError("REFERENCE", "请指定当前工程中的电路定义");
      circuit.check();
      circuit = circuit.name;
    }
    let trial: object | undefined;
    if (row !== undefined) {
      const { VectorRow } = await import("./vectors.ts");
      if (!(row instanceof VectorRow) || !row.sample)
        throw new TypeError("请使用 Vectors.check 返回的有效实测行");
      const src = row.sample.source;
      if (
        src.document !== this.document ||
        src.revision !== this.revision ||
        src.dependencies !== this.dependencies
      )
        throw new SDKError("STALE_REVISION", "读数来自另一份电路或修订");
      if (circuit !== undefined && src.circuit !== circuit)
        throw new SDKError("REFERENCE", "读数与电路不符");
      circuit = src.circuit;
      trial = {
        inputs: Object.entries(row.inputs),
        outputs: Object.keys(row.expected).map((k) => [k, row.sample!.read(k)]),
      };
    }
    // With no explicit selection, an attached desktop renders its current
    // sheet. Standalone files and drafts default to their main definition.
    return this.pictureOf(
      path,
      circuit ?? (this.origin === "desktop" ? null : this.main.name),
      undefined,
      trial,
    );
  }
  /** @internal */
  async pictureOf(
    path: string,
    circuit: string | null,
    focus?: Focus,
    trial?: object,
  ) {
    const { png, ...info } = await this.request<Picture & { png: string }>(
      this.draft ? "draftPicture" : "picture",
      { circuit, focus, trial },
    );
    if (
      info.revision !== this.revision ||
      !this.#sheets.has(info.circuit) ||
      (circuit !== null && info.circuit !== circuit)
    )
      throw new SDKError("STALE_REVISION", "图片与当前电路不符");
    const actual = info.focus;
    const keys = ["kind", "id", "port", "mark"] as const;
    if (
      focus &&
      (actual?.circuit !== circuit ||
        actual.root !== focus.root ||
        JSON.stringify(focus.instance) !== JSON.stringify(actual.instance) ||
        actual.items?.length !== focus.items.length ||
        !focus.items.every((it, i) =>
          keys.every((k) => it[k] === actual.items[i]?.[k]),
        ))
    )
      throw new SDKError("PROTOCOL", "绘图结果缺少指定的标记");
    await saveImage(path, png);
    return info;
  }
  /** @internal */
  forkOf(result: Fork, parent: EditableProject<unknown>) {
    return new Draft(parent, this.#pipe, result);
  }
  /** @internal */
  release() {
    this.#closed = true;
  }
  /**
   * Release the drawing and invalidate its handles. Closing alone never applies or
   * saves edits.
   */
  close() {
    this.release();
    this.#pipe.close();
  }
  [Symbol.dispose]() {
    this.close();
  }
}

/**
 * Common editing workflow for a standalone `Project` and an `AttachedProject`. Build
 * changes in an isolated `Draft` and apply them once.
 */
export abstract class EditableProject<T = void> extends Drawing {
  /**
   * Read the project's current circuit XML, including unsaved edits but excluding
   * unapplied drafts.
   */
  async source() {
    return this.request<string>("source");
  }
  /**
   * Create an independent editable `Draft` at this revision. Select targets from that
   * draft. Call `apply(draft)` to accept or `draft.discard()` to abandon changes.
   */
  async edit(): Promise<Draft> {
    return this.forkOf(await this.request<Fork>("fork"), this);
  }
  protected accept(result: unknown): T {
    this.setSnapshot(result as Snapshot);
    return undefined as T;
  }
  /**
   * Apply this project's draft as one undoable change and release it on success. A
   * standalone project stays in memory until `save()`. An attached workbench applies
   * immediately and may auto-save earlier edits too. Check its `DesktopReceipt`
   * before continuing.
   */
  async apply(draft: Draft, { title = "修改电路" } = {}): Promise<T> {
    this.check();
    if (!(draft instanceof Draft) || draft.parent !== this)
      throw new SDKError("REFERENCE", "草稿不属于此工程");
    const result = await draft.request("apply", { title });
    draft.release();
    return this.accept(result);
  }
}

/**
 * A private branch from `edit()`. Test or render it before calling the parent
 * project's `apply()`. Close an unused draft to discard its edits.
 */
export class Draft extends Drawing {
  /** @internal */
  readonly parent: EditableProject<unknown>;
  /** @internal */
  constructor(parent: EditableProject<unknown>, pipe: Channel, result: Fork) {
    super(
      pipe,
      { ...result.view, dependencies: parent.dependencies },
      result.id,
    );
    this.parent = parent;
  }
  /**
   * Write a new PNG or SVG of one definition without Java. Defaults to the
   * main circuit at scale 2. Choose a scale from 1 to 4.
   */
  render(path: string, options: RenderOptions = {}): Promise<Rendered> {
    return renderDefinition(this, path, options);
  }
  /** Read this draft's circuit XML without applying or saving it. */
  async source() {
    return this.request<string>("draftSource");
  }
  /** Create an empty local definition with a new name and return it for editing. */
  async addCircuit(name: string) {
    if (!name || name.trim() !== name || /\p{C}/u.test(name))
      throw new SDKError("INVALID_REQUEST", "请输入有效电路名");
    if (
      this.circuits.some((c) =>
        c.components.some((p) => p.library === null && p.kind === name),
      )
    )
      throw new SDKError("REFERENCE", "此电路名称已有引用");
    await this.main.edit({ kind: "addCircuit", name });
    return this.circuit(name);
  }
  #definition(target: Circuit | string) {
    if (typeof target === "string") return this.circuit(target);
    if (target.owner !== this || target.instance.length)
      throw new SDKError("REFERENCE", "请选择同一草稿的定义");
    target.check();
    return target;
  }
  /**
   * Rename a definition and update local references. Continue with the returned
   * definition and reselect its components.
   */
  async renameCircuit(target: Circuit | string, name: string) {
    if (!name || name.trim() !== name || /\p{C}/u.test(name))
      throw new SDKError("INVALID_REQUEST", "请输入有效电路名");
    await this.#definition(target).edit({ kind: "renameCircuit", name });
    return this.circuit(name);
  }
  /** Remove an unused definition. At least one definition must remain. */
  async deleteCircuit(target: Circuit | string) {
    await this.#definition(target).edit({ kind: "deleteCircuit" });
  }
  /** Choose a local definition as the new simulation entry point. */
  async setMain(target: Circuit | string) {
    await this.#definition(target).edit({ kind: "setMain" });
  }
  /**
   * Add a built-in library by descriptor, such as `#Memory`. `Circuit.place()` also
   * adds required built-ins.
   */
  async addLibrary(descriptor: string) {
    await this.change("edit", {
      circuit: this.main.name,
      edit: { kind: "addLibrary", library: descriptor },
    });
    return descriptor;
  }
  /**
   * Load a trusted Logisim JAR in a saved standalone project. This can execute
   * Java code. Set className if the manifest lacks Library-Class. Pass the
   * returned descriptor to place().
   */
  async addJarLibrary(
    path: string,
    {
      className,
      trustLibrary = false,
    }: {
      className?: string;
      trustLibrary?: boolean;
    } = {},
  ) {
    const before = new Set(Object.values(this.libraries));
    await this.change("edit", {
      circuit: this.main.name,
      edit: { kind: "addJarLibrary", path, class: className, trustLibrary },
    });
    return Object.values(this.libraries).find((desc) => !before.has(desc))!;
  }
  /**
   * Link a trusted external `.circ` relative to a saved standalone project. Verify
   * the library and its dependencies before enabling `trustLibraries`. Pass the
   * returned descriptor to `place()`. For a copy, use `importCircuit()`.
   */
  async linkLibrary(path: string, { trustLibraries = false } = {}) {
    const before = new Set(Object.values(this.libraries));
    await this.change("edit", {
      circuit: this.main.name,
      edit: { kind: "addCircuitLibrary", path, trustLibraries },
    });
    return Object.values(this.libraries).find((desc) => !before.has(desc))!;
  }
  /**
   * Copy a saved definition and its dependencies into a standalone draft. Choose a
   * source by file path and circuit name, or provide a clean saved definition. Use
   * `name` and `rename` to resolve collisions. Returns the imported definition.
   */
  async importCircuit(
    path: string | Circuit,
    {
      circuit,
      name,
      rename,
    }: {
      circuit?: string;
      name?: string;
      rename?: Record<string, string>;
    } = {},
  ) {
    let sourceRevision: string | undefined;
    if (path instanceof Circuit) {
      path.check();
      const doc = path.owner;
      if (
        path.instance.length ||
        circuit !== undefined ||
        doc.draft ||
        doc.dirty ||
        !doc.path
      )
        throw new SDKError("REFERENCE", "请从已保存的源工程中选择电路定义");
      sourceRevision = doc.revision;
      circuit = path.name;
      path = doc.path;
    }
    const imported = await this.change("importCircuit", {
      circuit: this.main.name,
      path: resolve(path),
      definition: circuit,
      name,
      rename,
      sourceRevision,
    });
    if (!imported) throw new SDKError("PROTOCOL", "导入结果缺少目标电路");
    return this.circuit(imported);
  }
  /**
   * Release the draft without changing the parent and wait for cleanup. Safe after a
   * successful apply.
   */
  async discard() {
    if (this.closed) return;
    const result = this.request("discard");
    this.release();
    await result;
  }
  /** Start discarding this draft. Await `discard()` for confirmation. */
  override close() {
    void this.discard().catch(() => {});
  }
  async [Symbol.asyncDispose]() {
    await this.discard();
  }
}

/**
 * Standalone circuit project with its own edits and history. Start with
 * `Project.open()` or `Project.new()`. Use `Project.attach()` for unsaved work in an
 * authorized desktop window. Close the project when done.
 */
export class Project extends EditableProject {
  private constructor(pipe: Channel, view: Snapshot) {
    super(pipe, view);
  }
  static async #start(op: Operation, params: object = {}) {
    const pipe = new Pipe(false);
    try {
      return new Project(pipe, await pipe.request<Snapshot>(op, params));
    } catch (e) {
      pipe.close();
      throw e;
    }
  }
  /**
   * Write a new PNG or SVG of one definition without Java. Defaults to the
   * main circuit at scale 2. Choose a scale from 1 to 4.
   */
  render(path: string, options: RenderOptions = {}): Promise<Rendered> {
    return renderDefinition(this, path, options);
  }
  /** List authorized workbench windows without opening or attaching to a file. */
  static async windows(): Promise<WindowInfo[]> {
    const { Client } = await import("../node.ts");
    using client = new Client();
    return await client.windows();
  }
  /**
   * Resolve a copied selection or change reference. For `kind === "change"`
   * use `Client.change()`. Optionally save a selection's image to a new file.
   */
  static async reference(
    text: string,
    options?: { image?: string },
  ): Promise<Reference> {
    const { Client } = await import("../node.ts");
    using client = new Client();
    return await client.reference(text, options);
  }
  /**
   * Attach to one authorized open document, including unsaved edits. Use a persistent
   * `Client` for location links or immediate demonstrations.
   */
  static async attach(options?: AttachOptions): Promise<AttachedProject> {
    const { Client } = await import("../node.ts");
    // attach owns its own channel, including discovery. Closing the returned
    // project releases the only channel created by this one-shot client.
    return new Client().attach(options);
  }
  /**
   * Open a `.circ` from disk for simulation and editing. External libraries may
   * execute code. Verify their origin before setting `trustLibraries`. For structure
   * alone use `inspect()`.
   */
  static open(path: string, { trustLibraries = false } = {}) {
    return Project.#start("open", { path: resolve(path), trustLibraries });
  }
  /**
   * Create an unsaved blank project. Call `edit()` to populate it, then `apply()` and
   * `save(path)`.
   */
  static new() {
    return Project.#start("new");
  }
  /**
   * Create an independent unsaved project from a file's selected definition and its
   * dependencies. Use `Draft.importCircuit()` to add a copy to an existing project.
   */
  static newFromCircuit(
    path: string,
    {
      circuit,
      name,
      main,
      trustLibraries = false,
    }: {
      circuit?: string;
      name?: string;
      main?: string;
      trustLibraries?: boolean;
    } = {},
  ) {
    return Project.#start("newFromCircuit", {
      path: resolve(path),
      circuit,
      name,
      main,
      trustLibraries,
    });
  }
  /**
   * Read file structure without loading the circuit runtime. Component records and
   * wires remain accessible with missing libraries. Electrical queries, rendering and
   * simulation require `open()`.
   */
  static async inspect(path: string): Promise<Drawing> {
    const pipe = new Pipe(false);
    try {
      return new Inspection(
        pipe,
        await pipe.request<Snapshot>("inspect", { path: resolve(path) }),
      );
    } catch (e) {
      pipe.close();
      throw e;
    }
  }
  /**
   * Undo an applied change in memory. Reacquire components and ports on the resulting
   * revision.
   */
  async undo() {
    this.setSnapshot(await this.request<Snapshot>("undo"));
  }
  /** Redo an undone edit in memory, checking required dependencies. */
  async redo() {
    this.setSnapshot(await this.request<Snapshot>("redo"));
  }
  /**
   * Write the applied project and update `path` and `dirty`. Omit the path to save
   * back to the source. Save As needs a new file in the same directory for an
   * existing project. Reopen to verify the saved result.
   */
  async save(path?: string) {
    this.setSnapshot(
      await this.request<Snapshot>("save", {
        path: path === undefined ? null : resolve(path),
      }),
    );
  }
  /**
   * Write a new ZIP of the current design and its dependencies without switching the
   * project path. Returns the entry name, byte count, source revision and artifact
   * digest, unpacked file count and startup trial status. A completed startup trial
   * exercises only the editable main circuit, without external libraries.
   * The logisim field identifies a separate ITA 2.16 copy for supported
   * interactive components, describes why it was omitted, or is null when
   * those components are absent. Keep the entire folder with the copy.
   */
  async export(path: string) {
    return this.request<{
      entry: string;
      bytes: number;
      sourceRevision: string;
      artifactSha256: string;
      logisim:
        | { status: "included"; entry: string }
        | { status: "unavailable"; reason: string }
        | null;
      verification: {
        files: number;
        trial: "completed" | "externalLibraries" | "unavailable";
      };
    }>("export", { path: resolve(path) });
  }
}
class Inspection extends Drawing {
  constructor(pipe: Channel, view: Snapshot) {
    super(pipe, view);
    pipe.close();
  }
  override get closed() {
    return this.released;
  }
  private released = false;
  override close() {
    this.released = true;
  }
  override async raw<T>(_op: Operation, _args: object = {}): Promise<T> {
    throw new SDKError(
      "STRUCTURE_ONLY",
      "仅读取了图纸。要分析连接或仿真，请先核对依赖并用 Project.open 打开。",
    );
  }
}
