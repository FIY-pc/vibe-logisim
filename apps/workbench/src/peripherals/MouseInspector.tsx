import { useEffect, useState } from "react";
import { PanelsTopLeft } from "lucide-react";
import { useWorkbench } from "../app/provider";
import { panelRoot } from "../simulation/store";
import { useSimulation, useView } from "../app/hooks";
import { Button, TextField } from "../design/ui";
import { Select } from "../shared/Select";
import type { Component, Edit } from "../shared/types";
import type { MouseData, MouseGroup } from "./mouse";
import { pictureData, pictureTitle, isPictureDevice } from "./picture";
import { recover, sourceFor } from "./binding";
import { parseProfile } from "./profile";
import "./mouse.css";

export function MouseInspector({
  group,
  edit,
}: {
  group: MouseGroup;
  edit: (e: Edit) => Promise<void>;
}) {
  const view = useView();
  const { doc, circuit } = view;
  const panel = useSimulation((state) => panelRoot(state, view));
  const { actions } = useWorkbench();
  const [screen, setScreen] = useState("");
  const [error, setError] = useState("");
  const { data, x } = group;
  useEffect(() => {
    if (!doc || !circuit) return;
    let mounted = true;
    setScreen("");
    void sourceFor(doc)
      .then((source) => {
        if (!mounted) return;
        const raw =
          recover(doc, circuit.name, source)?.profile ?? source.profile;
        if (!raw) return;
        const profile = parseProfile(raw);
        if (
          profile.screen &&
          !profile.pointer &&
          circuit.components.some((p) => p.name === profile.device)
        )
          setScreen(profile.device);
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, [doc, circuit]);
  if (!doc || !circuit) return null;
  const pictures = circuit.components.filter(
    (p) => isPictureDevice(doc, p) && pictureData(p),
  );
  const target = data.target ?? "pad";
  const matches = pictures.filter((p) => pictureData(p)?.screenId === target);
  const chosen = matches.length === 1 ? matches[0] : undefined;
  const options = [
    { label: "独立鼠标区", value: "pad" },
    ...pictures.map((p) => {
      const label = pictureTitle(p)!;
      const same = pictures.filter((q) => pictureTitle(q) === label);
      return {
        label:
          same.length === 1 ? label : label + " · " + (same.indexOf(p) + 1),
        value: p.id,
      };
    }),
    ...(screen ? [{ label: screen + " · 作品屏幕", value: "screen" }] : []),
  ];
  const selected = chosen?.id ?? target;
  const missing = !options.some((o) => o.value === selected);
  function update(change: Partial<MouseData>, picture?: Component) {
    setError("");
    const next = { ...data, ...change };
    const edits: Edit[] = [];
    if (picture) {
      const a = pictureData(picture)!;
      const shared = pictures.filter(
        (p) => pictureData(p)?.screenId === a.screenId,
      );
      if (!a.screenId || shared.length !== 1) {
        next.target = crypto.randomUUID();
        edits.push({
          kind: "attributes",
          id: picture.id,
          values: {
            vibePicture: JSON.stringify({ ...a, screenId: next.target }),
          },
        });
      } else next.target = a.screenId;
    }
    const raw = JSON.stringify(next);
    if (!edits.length && raw === JSON.stringify(data)) return;
    edits.push({ kind: "attributes", id: x.id, values: { vibeMouse: raw } });
    void edit(edits.length > 1 ? { kind: "batch", edits } : edits[0]).catch(
      (e) => setError(String(e)),
    );
  }
  return (
    <>
      <div className="panel-heading">鼠标输入</div>
      <div className="inspector-content picture-properties mouse-properties">
        <label>
          标签
          <TextField.Root
            key={data.label}
            aria-label="标签"
            placeholder="鼠标输入"
            maxLength={80}
            defaultValue={data.label ?? ""}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                e.currentTarget.value = data.label ?? "";
              }
              if (e.key === "Enter" || e.key === "Escape")
                e.currentTarget.blur();
            }}
            onBlur={(e) => {
              const label = e.currentTarget.value.trim();
              if (label !== (data.label ?? "")) update({ label });
            }}
          />
        </label>
        {(missing || options.length > 1) && (
          <label>
            操作区域
            <Select
              label="操作区域"
              value={selected}
              options={
                missing
                  ? [
                      { label: "请重新选择", value: selected, disabled: true },
                      ...options,
                    ]
                  : options
              }
              onChange={(v) =>
                update(
                  { target: v },
                  pictures.find((p) => p.id === v),
                )
              }
            />
          </label>
        )}
        {(["X", "Y"] as const).map((axis) => {
          const key = axis === "X" ? "maxX" : "maxY";
          const max = data[key] ?? 255;
          return (
            <label key={axis}>
              {axis} 范围
              <span className="mouse-range">
                0 –{" "}
                <TextField.Root
                  aria-label={axis + " 最大值"}
                  key={max}
                  type="number"
                  min={1}
                  max={255}
                  defaultValue={max}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.stopPropagation();
                      e.currentTarget.value = String(max);
                    }
                    if (e.key === "Enter" || e.key === "Escape")
                      e.currentTarget.blur();
                  }}
                  onBlur={(e) => {
                    const n = e.currentTarget.valueAsNumber;
                    if (!Number.isInteger(n) || n < 1 || n > 255) {
                      e.currentTarget.value = String(max);
                      setError("最大值应为 1 至 255 的整数。");
                    } else if (n !== max) update({ [key]: n });
                  }}
                />
              </span>
            </label>
          );
        })}
        {error && (
          <p className="property-error" role="alert">
            {error}
          </p>
        )}
        {circuit.name === panel && !view.instance.length && (
          <Button
            variant="soft"
            disabled={missing}
            onClick={() =>
              actions.simulation.openPanel(view, undefined, [
                x.id,
                ...(chosen ? [chosen.id] : []),
              ])
            }
          >
            <PanelsTopLeft size={15} />
            在作品中操作
          </Button>
        )}
        <details>
          <summary>输出端口</summary>
          <p>X、Y 各 8 位，从左上角向右、向下增加。</p>
          <p>按键可同时按下，按下时对应位为 1。</p>
          <div className="mouse-map">
            {["左键", "中键", "右键", "第四键", "第五键"].map((label, i) => (
              <span key={i}>
                {label}
                <b>{i}</b>
              </span>
            ))}
          </div>
          <p>正常松开时有效为 1。失焦或停用时，所有输出归零。</p>
        </details>
      </div>
    </>
  );
}
