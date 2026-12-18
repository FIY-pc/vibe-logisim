import { useRef, useState } from "react";
import { useSimulation, useView } from "../app/hooks";
import { Button } from "../design/ui";
import { live } from "../simulation/store";
import type { Edit } from "../shared/types";
import {
  axisBits,
  mouseAxes,
  mouseEdit,
  type MouseAxis,
  type MouseGroup,
} from "./mouse";
import "./mouse.css";

type Axes = [MouseAxis, MouseAxis];

function range(a: MouseAxis) {
  return [a.start, a.end, a.width].map(String);
}

function Readings({ group, axes }: { group: MouseGroup; axes: Axes }) {
  const view = useView();
  const values = useSimulation((s) => {
    if (!live(s, view) || view.instance.length) return;
    return [group.x, group.y, group.buttons, group.valid]
      .map(
        (p) =>
          s.components[p.id]?.input ?? s.peripheral?.pins[p.id]?.bits ?? "",
      )
      .join(",");
  });
  if (!values) return null;
  const [x, y, buttons, valid] = values.split(",");
  if (!buttons) return null;
  function read(bits: string, axis: MouseAxis) {
    if (!/^[01]+$/.test(bits)) return "—";
    const signed = (axis.start < 0 || axis.end < 0) && bits.startsWith("1");
    return parseInt(bits, 2) - (signed ? 2 ** bits.length : 0);
  }
  return (
    <div className="mouse-readings">
      <div>
        X{" "}
        <output aria-label="鼠标 X" title={x}>
          {read(x, axes[0])}
        </output>
      </div>
      <div>
        Y{" "}
        <output aria-label="鼠标 Y" title={y}>
          {read(y, axes[1])}
        </output>
      </div>
      <div>
        按键{" "}
        <output
          aria-label="鼠标按键"
          title="从低位到高位为左键、中键、右键、第四键、第五键"
        >
          {buttons}
        </output>
      </div>
      <div>
        有效 <output aria-label="鼠标有效">{valid}</output>
      </div>
    </div>
  );
}

function AxisFields({
  axes,
  apply,
}: {
  axes: Axes;
  apply: (axes: Axes) => void;
}) {
  const [draft, setDraft] = useState(() => axes.map(range));
  const [issue, setIssue] = useState<{
    message: string;
    index: number;
    fix?: Axes;
  }>();
  const cancelled = useRef(false);
  const commit = () => {
    if (cancelled.current) {
      cancelled.current = false;
      return;
    }
    const next: Axes = [{ ...axes[0] }, { ...axes[1] }];
    let repair = -1;
    for (let k = 0; k < 2; k++) {
      const name = "XY"[k];
      const [start, end, width] = draft[k].map(Number);
      const needed = axisBits(start, end);
      if (
        !draft[k].every((v) => /^-?\d+$/.test(v.trim())) ||
        !Number.isFinite(needed)
      ) {
        setIssue({
          index: k,
          message: name + " 的端点需要能用 32 位表示的整数。",
        });
        return;
      }
      if (width < 1 || width > 32) {
        setIssue({ index: k, message: name + " 的位宽应为 1 至 32。" });
        return;
      }
      next[k] = { start, end, width: Math.max(width, needed) };
      if (width < needed) repair = k;
    }
    if (repair >= 0) {
      setIssue({
        message: "XY"[repair] + " 至少需要 " + next[repair].width + " 位。",
        index: repair,
        fix: next,
      });
      return;
    }
    setIssue(undefined);
    setDraft(next.map(range));
    apply(next);
  };
  return (
    <>
      <div
        className="mouse-axes"
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) commit();
        }}
      >
        {draft.map((row, k) => (
          <div className="mouse-axis" key={k}>
            <span>{"XY"[k]}</span>
            {row.map((value, j) => {
              const caption = (k ? ["上", "下", "位"] : ["左", "右", "位"])[j];
              return (
                <label key={j} className={j === 2 ? "mouse-bits" : undefined}>
                  {j !== 2 && <span>{caption}</span>}
                  <input
                    aria-label={
                      "XY"[k] + (j === 2 ? " 位宽" : " " + caption + "端")
                    }
                    value={value}
                    aria-invalid={issue?.index === k || undefined}
                    onChange={(e) => {
                      const text = e.target.value;
                      setIssue(undefined);
                      setDraft((d) =>
                        d.map((a, i) =>
                          k !== i ? a : a.map((n, h) => (j === h ? text : n)),
                        ),
                      );
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        e.stopPropagation();
                        setDraft(axes.map(range));
                        setIssue(undefined);
                        cancelled.current = true;
                      }
                      if (e.key === "Enter" || e.key === "Escape")
                        e.currentTarget.blur();
                    }}
                  />
                  {j === 2 && <span>位</span>}
                </label>
              );
            })}
          </div>
        ))}
      </div>
      {issue && (
        <div role="alert" className="property-error">
          {issue.message}
          {issue.fix && (
            <Button
              variant="ghost"
              onClick={() => {
                const next = issue.fix!;
                setIssue(undefined);
                apply(next);
              }}
            >
              改用 {issue.fix[issue.index].width} 位
            </Button>
          )}
        </div>
      )}
    </>
  );
}

export function MouseInspector({
  group,
  edit,
}: {
  group: MouseGroup;
  edit: (e: Edit) => Promise<void>;
}) {
  const { data } = group;
  const [error, report] = useState("");
  const axes = mouseAxes(group);
  function update(change: Edit) {
    report("");
    void edit(change).catch((e) =>
      report(e instanceof Error ? e.message : String(e)),
    );
  }
  function apply(next: Axes) {
    if (
      next.every(
        (a, i) =>
          a.width === axes[i].width &&
          a.start === axes[i].start &&
          a.end === axes[i].end,
      )
    )
      return;
    const [x, y] = next;
    update(
      mouseEdit(
        group,
        { ...data, minX: x.start, maxX: x.end, minY: y.start, maxY: y.end },
        [x.width, y.width],
      ),
    );
  }
  return (
    <>
      <div className="panel-heading">
        <input
          className="mouse-title"
          key={data.label}
          aria-label="鼠标名称"
          maxLength={80}
          placeholder="鼠标输入"
          defaultValue={data.label ?? ""}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              e.currentTarget.value = data.label ?? "";
            }
            if (e.key === "Enter" || e.key === "Escape") e.currentTarget.blur();
          }}
          onBlur={(e) => {
            const label = e.target.value.trim();
            if (label !== (data.label ?? ""))
              update(mouseEdit(group, { ...data, label: label || undefined }));
          }}
        />
      </div>
      <div className="inspector-content mouse-properties">
        <AxisFields key={JSON.stringify(axes)} axes={axes} apply={apply} />
        {error && (
          <div className="property-error" role="alert">
            {error}
          </div>
        )}
        <Readings group={group} axes={axes} />
      </div>
    </>
  );
}
