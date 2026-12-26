import { readFile, writeFile, rename, mkdtemp, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Circuit } from "./drawing.ts";
import type { Drawing } from "./documents.ts";
import { SDKError } from "./pipe.ts";

/**
 * Unsigned input or expected values by alias or pin label. Each value must fit the
 * corresponding width.
 */
export type Values = Readonly<Record<string, number>>;
// A union of object literals such as {D:1} and {} infers optional keys.
// Missing keys are legal. An explicit undefined value is still rejected.
/**
 * A partial batch of unsigned values. Omit unchanged names. Explicit `undefined` is
 * invalid.
 */
export type Assignments = Readonly<Partial<Record<string, number>>>;
/** Actual simulation engine reported by a run. */
export type Engine = "rust" | "compatibility";
/** Select a specific engine or allow automatic selection (default). */
export type RunOptions = { engine?: Engine | "auto" };
/** Case files use exclusive creation unless `overwrite` is true. */
export type SaveOptions = { overwrite?: boolean };
export function uint(x: number, max = 0xffffffff) {
  if (!Number.isSafeInteger(x) || x < 0 || x > max)
    throw new RangeError("数值应是范围内的无符号整数");
  return x;
}
export function label(v: string) {
  if (typeof v !== "string" || !v.trim()) throw new TypeError("请指定非空名称");
  return v;
}
export function fields(
  obj: object,
  required?: string[],
  optional: string[] = [],
) {
  if (
    !obj ||
    typeof obj !== "object" ||
    ![null, Object.prototype].includes(Object.getPrototypeOf(obj)) ||
    (required &&
      (required.some((k) => !Object.hasOwn(obj, k)) ||
        Object.keys(obj).some(
          (k) => !required.includes(k) && !optional.includes(k),
        )))
  )
    throw new TypeError("请检查数据格式和字段");
}
export function values(map: Assignments) {
  fields(map);
  return Object.freeze(
    Object.fromEntries(
      Object.entries(map).map(([k, v]) => [label(k), uint(v!)]),
    ),
  ) as Values;
}
export function key(map: Values) {
  return JSON.stringify(
    Object.keys(map)
      .sort()
      .map((k) => [k, map[k]]),
  );
}
export function fits(v: number, width: number) {
  return 32 - Math.clz32(v) <= width;
}
export function tickBudget(owner: Drawing) {
  const maximum = "maxTicks" in owner ? owner.maxTicks : undefined;
  return typeof maximum === "number" ? maximum : 0xffffffff;
}
export function identity(c: Circuit) {
  const { document, revision, dependencies, origin, dirty } = c.owner;
  return Object.freeze({
    document,
    revision,
    dependencies,
    origin,
    dirty,
    circuit: c.name,
  });
}
export type Identity = ReturnType<typeof identity>;
export function sameRevision(c: Circuit, id: Identity) {
  if (
    id.document !== c.owner.document ||
    id.revision !== c.owner.revision ||
    id.dependencies !== c.owner.dependencies
  )
    throw new SDKError(
      "STALE_REVISION",
      "电路在绑定端口和启动仿真之间发生变化",
    );
}

// JSON.parse validates the grammar, but drops duplicate keys. Walk only
// strings, integer spellings and object boundaries before using the data.
export function parseData(text: string) {
  text = text.replace(/^\uFEFF/, "");
  const data = JSON.parse(text);
  const stack: Set<string>[] = [];
  for (const m of text.matchAll(
    /"(?:[^"\\]|\\.)*"|[{}]|-?\d+(?:\.\d+)?(?:[Ee][+-]?\d+)?/g,
  )) {
    if (m[0] === "{") stack.push(new Set());
    else if (m[0][0] !== '"' && m[0] !== "}") {
      if (/[.Ee]/.test(m[0])) throw new TypeError("请使用整数");
    } else if (m[0] === "}") stack.pop();
    else {
      let pos = m.index + m[0].length;
      while (/[ \r\n\t]/.test(text[pos] ?? "")) pos++;
      if (text[pos] !== ":") continue;
      const name = JSON.parse(m[0]),
        keys = stack.at(-1)!;
      if (keys.has(name)) throw new TypeError("记录中有重复字段");
      keys.add(name);
    }
  }
  return data;
}
export async function loadData(path: string) {
  return parseData(
    new TextDecoder("utf-8", { fatal: true }).decode(await readFile(path)),
  );
}
export async function saveData(
  path: string,
  data: unknown,
  { overwrite = false }: SaveOptions = {},
) {
  if (typeof overwrite !== "boolean")
    throw new TypeError("overwrite 应为布尔值");
  const content = JSON.stringify(data) + "\n";
  if (!overwrite) return writeFile(path, content, { flag: "wx" });
  const tmp = await mkdtemp(join(dirname(path), ".case-"));
  try {
    const dest = join(tmp, "case.json");
    await writeFile(dest, content, { flag: "wx" });
    await rename(dest, path);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

/**
 * A matched pair of measured rows, with null on the missing side and a reason when
 * comparison is unsafe.
 */
export interface Change<T> {
  before: T | null;
  after: T | null;
  reason: string | null;
}
/**
 * Results of `before.compare(after)`. Check `incomparable` before interpreting fixes
 * or regressions.
 */
export class Comparison<T> {
  /** Previously failing checks that now pass. */
  readonly fixed: T[] = [];
  /** Previously passing checks that now fail. */
  readonly regressed: T[] = [];
  /** Checks that passed in both reports. */
  readonly kept: T[] = [];
  /** Checks that failed in both reports. */
  readonly stillFailed: T[] = [];
  /**
   * Rows with missing evidence, changes in expectations or incompatible measurement
   * conditions.
   */
  readonly incomparable: T[] = [];
  /**
   * Group changes for JSON serialization, using `still_failed` for persistent
   * failures.
   */
  toJSON() {
    const { fixed, regressed, kept, stillFailed, incomparable } = this;
    return { fixed, regressed, kept, still_failed: stillFailed, incomparable };
  }
  /** Return a detached JSON copy of the grouped changes. */
  toDict() {
    return JSON.parse(JSON.stringify(this));
  }
}
export function compare<
  T extends { error: string | null; status: string },
  C extends Change<T>,
>(
  left: readonly T[],
  right: readonly T[],
  index: (row: T) => string,
  expectation: (row: T) => number | string,
  mismatch: (a: T, b: T) => string | null,
  change: (raw: Change<T>) => C,
) {
  const groups = new Comparison<C>();
  const older = new Map(left.map((r) => [index(r), r])),
    newer = new Map(right.map((r) => [index(r), r]));
  for (const id of new Set([...older.keys(), ...newer.keys()])) {
    const before = older.get(id) ?? null,
      after = newer.get(id) ?? null;
    const reason = !before
      ? "ADDED"
      : !after
        ? "REMOVED"
        : expectation(before) !== expectation(after)
          ? "EXPECTATION"
          : before.error || after.error
            ? "UNAVAILABLE"
            : mismatch(before, after);
    const group = reason
      ? "incomparable"
      : before!.status === "passed"
        ? after!.status === "passed"
          ? "kept"
          : "regressed"
        : after!.status === "passed"
          ? "fixed"
          : "stillFailed";
    groups[group].push(Object.freeze(change({ before, after, reason })));
  }
  for (const group of Object.values(groups)) Object.freeze(group);
  return Object.freeze(groups);
}
