import {
  check,
  layerName,
  type DisplayObject,
  type DisplayValues,
  type GroupLayer,
  type Input,
  type Scalar,
} from "./definition.ts";
import { compile, type InputRef } from "./formula.ts";
import { offset } from "./move.ts";

type Axis = "x" | "y";

function fixed(value: Scalar, inputs: Input[]) {
  const formula = compile(value, inputs);
  if (formula.refs.length) return;
  try {
    return formula.evaluate({});
  } catch {
    return; // A constant expression such as 1/0 cannot locate a layer.
  }
}

// The origin is a one-time layout decision. Dynamic positions contribute
// nothing on that axis; dynamic and automatic sizes contribute only the anchor.
function origin(layers: DisplayObject[], axis: Axis, inputs: Input[]) {
  let low = Infinity,
    high = -Infinity;
  for (const layer of layers) {
    const at = fixed(layer[axis], inputs);
    if (at === undefined) continue;
    const horizontal = axis === "x";
    const length =
      layer.kind === "text"
        ? 0
        : (fixed(horizontal ? layer.width : layer.height, inputs) ?? 0);
    const first = layer.anchor === (horizontal ? "left" : "top");
    const last = layer.anchor === (horizontal ? "right" : "bottom");
    const start = at - length * (first ? 0 : last ? 1 : 0.5);
    // A line's vector can point in either direction.
    low = Math.min(low, start, start + length);
    high = Math.max(high, start, start + length);
  }
  return low === Infinity ? 0 : Math.round((low + high) / 2);
}

export function groupLayers(
  layers: DisplayObject[],
  id: string,
  inputs: Input[],
): GroupLayer {
  check(layers.length > 1, "请至少选中两个对象");
  const x = origin(layers, "x", inputs);
  const y = origin(layers, "y", inputs);
  return {
    kind: "group",
    id,
    x,
    y,
    children: layers.map((layer) => ({
      ...layer,
      x: offset(layer.x, -x),
      y: offset(layer.y, -y),
    })),
  };
}

function sum(parent: Scalar, local: Scalar) {
  if (typeof parent === "number") return offset(local, parent);
  if (typeof local === "number") return offset(parent, local);
  return `(${parent}) + (${local})`;
}

export function ungroup(group: GroupLayer): DisplayObject[] {
  return group.children.map((layer) => {
    const child = {
      ...layer,
      x: sum(group.x, layer.x),
      y: sum(group.y, layer.y),
    };
    if (group.visible !== undefined)
      child.visible =
        layer.visible === undefined
          ? group.visible
          : `(${group.visible}) && (${layer.visible})`;
    return child;
  });
}

type Term = { ref: InputRef; factor: number; source: string };

// Recognise only sums of exact integer multiples of input slices. We can
// cancel a common route without seeing a frame, including before wiring.
// Products of signals, branches and inexact divisions remain independent.
function terms(value: Scalar, inputs: Input[]) {
  const source = String(value);
  const { refs } = compile(value, inputs);
  let text = source;
  for (let i = refs.length - 1; i >= 0; i--) {
    const { start, end } = refs[i];
    text = text.slice(0, start) + "@" + i + text.slice(end);
  }
  const tokens = text.match(/@\d+|\d+|\S/g) ?? [];
  const terms = new Map<string, Term>();
  let shift = 0,
    bound = 0,
    i = 0;
  function take(op: string) {
    if (tokens[i] !== op) return false;
    i++;
    return true;
  }
  function add(sign: number): boolean {
    if (take("-")) sign = -sign;
    if (take("(")) return sumTerms(sign) && take(")");
    let ref: InputRef | undefined;
    let factor = sign,
      max = 1,
      peak = 0;
    let divide = false;
    do {
      const token = tokens[i++];
      if (token?.startsWith("@") && !ref && !divide) {
        ref = refs[Number(token.slice(1))];
        max = 2 ** (ref.high - ref.low + 1) - 1;
      } else if (/^\d+$/.test(token)) {
        factor = divide ? factor / Number(token) : factor * Number(token);
      } else return false;
      if (!Number.isSafeInteger(factor)) return false;
      peak = Math.max(peak, Math.abs(factor) * max);
      divide = take("/");
    } while (divide || take("*"));
    bound += peak;
    if (!Number.isSafeInteger(bound)) return false;
    if (ref) {
      const key = `${ref.name}[${ref.high}:${ref.low}]`;
      if (!factor || terms.has(key)) return false;
      terms.set(key, { ref, factor, source: source.slice(ref.start, ref.end) });
    } else shift += factor;
    return true;
  }
  function sumTerms(sign: number): boolean {
    if (!add(sign)) return false;
    while (tokens[i] === "+" || tokens[i] === "-") {
      if (!add(tokens[i++] === "+" ? sign : -sign)) return false;
    }
    return true;
  }
  if (sumTerms(1) && i === tokens.length) return { terms, shift };
}

function relative(
  member: Scalar,
  leader: Scalar,
  inputs: Input[],
): Scalar | undefined {
  if (member === leader) return 0;
  const base = fixed(leader, inputs);
  if (base !== undefined) return offset(member, -base);
  const a = terms(member, inputs),
    b = terms(leader, inputs);
  if (!a || !b || !b.terms.size) return;
  for (const [key, term] of b.terms) {
    if (a.terms.get(key)?.factor !== term.factor) return;
    a.terms.delete(key);
  }
  const delta = a.shift - b.shift;
  if (!Number.isSafeInteger(delta)) return;
  if (!a.terms.size) return delta;
  // Keep one independent adjustment such as the half-width of a bar.
  if (a.terms.size !== 1) return;
  const [{ ref, factor, source }] = a.terms.values();
  for (const { ref: other } of b.terms.values())
    if (
      ref.name === other.name &&
      ref.low <= other.high &&
      other.low <= ref.high
    )
      return;
  const max = 2 ** (ref.high - ref.low + 1) - 1;
  if (Number.isSafeInteger(Math.abs(factor) * max + Math.abs(delta)))
    return offset(factor === 1 ? source : source + " * " + factor, delta);
}

// Compute every axis against the same batch once. Pending offsets exist
// only for independent expressions and positions we could not evaluate.
// No partial update is available, even when just one axis needs input.
export function planFollow(
  group: GroupLayer,
  id: string,
  axes: "x" | "y" | "xy",
  inputs: Input[],
  values: DisplayValues,
) {
  const leader = group.children.find((member) => member.id === id);
  check(leader, "组内找不到该对象");
  const issues: {
    member: DisplayObject;
    axis: Axis;
    index: number;
    distance: number | undefined;
  }[] = [];
  const next = {
    ...group,
    children: group.children.map((child) => ({ ...child })),
  };
  for (const axis of ["x", "y"] as const) {
    if (axes !== "xy" && axes !== axis) continue;
    const source = leader[axis];
    next[axis] = sum(group[axis], source);
    group.children.forEach((member, index) => {
      const distance = relative(member[axis], source, inputs);
      if (distance !== undefined) {
        next.children[index][axis] = distance;
        return;
      }
      let current: number | undefined;
      try {
        current =
          compile(member[axis], inputs).evaluate(values) -
          compile(source, inputs).evaluate(values);
      } catch {
        /* Leave the distance for the author. */
      }
      if (current === undefined || typeof member[axis] === "string") {
        issues.push({ member, axis, index, distance: current });
      } else next.children[index][axis] = current;
    });
  }
  return {
    issues,
    apply(distances: readonly number[] = []): GroupLayer {
      if (!issues.length) return next;
      const children = next.children.slice();
      issues.forEach(({ member, index, axis }, i) => {
        const distance = distances[i];
        check(
          Math.abs(distance) <= Number.MAX_SAFE_INTEGER,
          `请先指定「${layerName(member)}」的 ${axis.toUpperCase()} 相对位置`,
        );
        children[index] = { ...children[index], [axis]: distance };
      });
      return { ...next, children };
    },
  };
}
