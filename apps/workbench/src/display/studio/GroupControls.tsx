import { useState } from "react";
import { Button, ActionRow, TextField } from "../../design/ui";
import { Select } from "../../shared/Select";
import { planFollow } from "./arrange";
import {
  layerName,
  reason,
  type DisplayLayer,
  type DisplayObject,
  type GroupLayer,
  type Input,
} from "./definition";
import { remap, sourceFields, sources } from "./remap";
import type { FieldContext } from "./Fields";

export function SwapSource({
  layer,
  inputs,
  update,
  copy,
}: {
  layer: DisplayLayer;
  inputs: Input[];
  update: (next: DisplayLayer) => void;
  copy: (next: DisplayLayer) => void;
}) {
  const [field, scope] = useState("");
  const [from, setFrom] = useState<string>();
  const [to, setTo] = useState("");
  const [error, report] = useState("");
  const fields = sourceFields(layer, inputs);
  if (!fields.length) return null;
  const available = sources(layer, inputs, field);
  const source = from ?? available[0] ?? "";
  function apply(save: (l: DisplayLayer) => void) {
    try {
      save(remap(layer, inputs, source, to, field));
      report("");
      setFrom(undefined);
      setTo("");
    } catch (e) {
      report(reason(e));
    }
  }
  return (
    <details>
      <summary>换输入来源</summary>
      <div className="ds-stack">
        <Select
          label="替换范围"
          value={field || "all"}
          options={[{ value: "all", label: "所有公式" }, ...fields]}
          onChange={(v) => {
            scope(v === "all" ? "" : v);
            setFrom(undefined);
          }}
        />
        <TextField.Root
          aria-label="原来源"
          value={source}
          onChange={(e) => setFrom(e.target.value)}
        >
          <TextField.Slot>从</TextField.Slot>
        </TextField.Root>
        {available.length > 1 && (
          <div className="ds-wrap">
            {available.map((name) => (
              <Button
                key={name}
                variant="soft"
                color="gray"
                onClick={() => setFrom(name)}
              >
                {name}
              </Button>
            ))}
          </div>
        )}
        <TextField.Root
          aria-label="新来源"
          value={to}
          placeholder="输入名或等宽位段"
          onChange={(e) => setTo(e.target.value)}
        >
          <TextField.Slot>换成</TextField.Slot>
        </TextField.Root>
        {inputs.length > 1 && (
          <div className="ds-wrap">
            {inputs.map(({ name }) => (
              <Button
                key={name}
                variant="soft"
                color="gray"
                onClick={() => setTo(name)}
              >
                {name}
              </Button>
            ))}
          </div>
        )}
        {error && <small role="alert">{error}</small>}
        <div className="ds-wrap">
          <Button variant="soft" onClick={() => apply(update)}>
            替换
          </Button>
          <Button variant="soft" onClick={() => apply(copy)}>
            复制并替换
          </Button>
        </div>
      </div>
    </details>
  );
}

export function GroupControls({
  group,
  select,
  split,
}: {
  group: GroupLayer;
  select: (id: string) => void;
  split: () => void;
}) {
  const names = group.children.map(layerName);
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return (
    <>
      <strong>组内对象</strong>
      {group.children.map((child, i) => (
        <ActionRow key={child.id} onClick={() => select(child.id)}>
          <span>{names[i]}</span>
          {counts.get(names[i])! > 1 && (
            <small className="ds-coordinates">
              {child.x}, {child.y}
            </small>
          )}
        </ActionRow>
      ))}
      <Button variant="soft" color="gray" onClick={split}>
        解组
      </Button>
    </>
  );
}

const anchors = {
  center: "中心",
  left: "左端",
  right: "右端",
  top: "顶部",
  bottom: "底部",
};
interface Conflict {
  original: string;
  leader: DisplayObject;
  plan: ReturnType<typeof planFollow>;
  distances: string[];
}

// The group picks a member's full position. Inside a member the author
// can also transfer just one axis and leave the other independent.
export function MemberControls({
  group,
  member,
  update,
  definition,
  values,
}: FieldContext & {
  group: GroupLayer;
  member?: DisplayObject;
  update: (next: GroupLayer) => void;
}) {
  const [pending, set] = useState<Conflict>();
  const inputs = definition.inputs;
  const snapshot = () => JSON.stringify([inputs, group]);
  const conflict =
    pending && pending.original === snapshot() ? pending : undefined;
  function adopt(leader: DisplayObject, axes: "x" | "y" | "xy" = "xy") {
    const plan = planFollow(group, leader.id, axes, inputs, values);
    if (!plan.issues.length) update(plan.apply());
    else
      set({
        leader,
        original: snapshot(),
        plan,
        distances: plan.issues.map((issue) => String(issue.distance ?? "")),
      });
  }
  const prompt = conflict && (
    <div className="ds-stack">
      <small>
        跟随「{layerName(conflict.leader)}」后，以下坐标将改用固定间距。
      </small>
      {conflict.plan.issues.map(({ member: m, axis }, i) => (
        <label key={axis + m.id}>
          {layerName(m)} · {axis.toUpperCase()} = {m[axis]}
          <TextField.Root
            aria-label={layerName(m) + " 的相对位置 " + axis.toUpperCase()}
            value={conflict.distances[i]}
            onChange={(e) =>
              set({
                ...conflict,
                distances: conflict.distances.map((v, j) =>
                  j === i ? e.target.value : v,
                ),
              })
            }
          >
            <TextField.Slot>相对 {axis.toUpperCase()}</TextField.Slot>
          </TextField.Root>
        </label>
      ))}
      <div className="ds-row">
        <Button
          variant="soft"
          disabled={conflict.distances.some(
            (value) =>
              !value.trim() ||
              !(Math.abs(Number(value)) <= Number.MAX_SAFE_INTEGER),
          )}
          onClick={() => {
            update(conflict.plan.apply(conflict.distances.map(Number)));
            set(undefined);
          }}
        >
          确认跟随
        </Button>
        <Button variant="ghost" color="gray" onClick={() => set(undefined)}>
          取消
        </Button>
      </div>
    </div>
  );
  if (!member) {
    return (
      prompt || (
        <Select
          label="用成员定位整组"
          value=""
          placeholder="用成员定位整组…"
          options={group.children.map((child, i) => ({
            value: String(i),
            label: `${i + 1} · ${layerName(child)} · ${anchors[child.anchor ?? "center"]}`,
          }))}
          onChange={(index) => adopt(group.children[Number(index)])}
        />
      )
    );
  }
  return (
    <details>
      <summary>以此对象定位整组</summary>
      {prompt || (
        <div className="ds-stack">
          <Button variant="soft" onClick={() => adopt(member)}>
            以{anchors[member.anchor ?? "center"]}定位整组
          </Button>
          <div className="ds-row">
            <Button
              variant="soft"
              color="gray"
              onClick={() => adopt(member, "x")}
            >
              整组用此 X
            </Button>
            <Button
              variant="soft"
              color="gray"
              onClick={() => adopt(member, "y")}
            >
              整组用此 Y
            </Button>
          </div>
        </div>
      )}
    </details>
  );
}
