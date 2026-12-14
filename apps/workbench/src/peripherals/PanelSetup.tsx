import { isPicture } from "./picture";
import { useRef, useState } from "react";
import { Button, TextField } from "../design/ui";
import { Select } from "../shared/Select";
import { Checkbox } from "../shared/Checkbox";
import type { Component } from "../shared/types";
import { type Binding, caption } from "./binding";
import { canPress } from "./parts";
import { componentLabels } from "../editor/componentLabels";
import { parseProfile } from "./profile";

export function Setup({
  binding,
  devices,
  pins,
  connect,
  busy,
  current,
}: {
  binding: Binding;
  devices: Component[];
  pins: Component[];
  connect: (next: Binding) => void;
  busy: boolean;
  current: boolean;
}) {
  const [display, select] = useState(binding.display);
  const [checked, check] = useState(binding.pins);
  const [profile, setProfile] = useState(binding.profile);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("");
  const labels = new Map<string, number>();
  for (const {
    attributes: { label },
  } of pins)
    if (label) labels.set(label, (labels.get(label) ?? 0) + 1);
  const picture = binding.layout?.picture;
  const missingSignal =
    picture &&
    [picture.x, picture.y].some((a) => a.signal && !checked.includes(a.signal));
  const preset = profile ? parseProfile(profile) : null;
  const picked = devices.find((d) => d.id === display);
  const active = preset && picked?.name === preset.device ? preset : null;
  const file = useRef<HTMLInputElement>(null);
  async function importFile(f: File) {
    try {
      if (f.size > 1048576) throw Error("外设描述不能超过 1 MB。");
      const text = await f.text(),
        p = parseProfile(text);
      const found = devices.filter((d) => d.name === p.device);
      if (!found.length) throw Error("当前根电路没有 " + p.device + " 实例。");
      setProfile(text);
      setError("");
      select(found.length === 1 ? found[0].id : "");
    } catch (e) {
      setError(String(e));
    }
  }
  return (
    <div className="panel-setup">
      {devices.length > 0 && (
        <>
          <strong>显示器</strong>
          <Select
            label="选择显示器"
            value={display || "-"}
            options={[
              { value: "-", label: "仅使用元件" },
              ...devices.map((p) => ({
                value: p.id,
                label: p.attributes.label
                  ? p.name + " · " + caption(p)
                  : caption(p),
              })),
            ]}
            onChange={(v) => select(v === "-" ? "" : v)}
          />
          {active && <small>已识别 {active.device}，自动读取全部输出。</small>}
        </>
      )}
      {!pins.length && !devices.length && (
        <p>从「元件 → 外设」拖入按钮、指示灯或数字读数。</p>
      )}
      {pins.length > 0 && (
        <>
          {pins.length > 8 && (
            <TextField.Root
              aria-label="筛选元件"
              placeholder="按名称筛选元件"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
          )}
          {[false, true].map((output) => {
            const list = pins.filter(
              (p) =>
                canPress(p) !== output &&
                (caption(p) + (componentLabels[p.name] ?? ""))
                  .toLowerCase()
                  .includes(filter.trim().toLowerCase()),
            );
            return list.length ? (
              <fieldset key={String(output)}>
                <legend>{output ? "观察输出" : "允许操作的输入"}</legend>
                <div>
                  {list.map((p) => (
                    <label key={p.id}>
                      <Checkbox
                        checked={checked.includes(p.id)}
                        disabled={
                          checked.length >= 32 && !checked.includes(p.id)
                        }
                        onCheckedChange={(on) =>
                          check(
                            on
                              ? [...checked, p.id]
                              : checked.filter((id) => id !== p.id),
                          )
                        }
                      />
                      <span data-tip={caption(p)}>
                        {isPicture(p)
                          ? caption(p)
                          : p.attributes.label &&
                              labels.get(p.attributes.label) === 1
                            ? p.attributes.label
                            : (componentLabels[p.name] ?? p.name) +
                              " · (" +
                              p.location.x +
                              ", " +
                              p.location.y +
                              ")"}
                      </span>
                      <small>
                        {isPicture(p)
                          ? "X / Y"
                          : p.name === "Probe"
                            ? "自动"
                            : p.name === "Counter"
                              ? "Q"
                              : p.name === "Button"
                                ? "点按"
                                : (p.name === "Hex Digit Display"
                                    ? 4
                                    : p.attributes.width || 1) + " 位"}
                      </small>
                    </label>
                  ))}
                </div>
              </fieldset>
            ) : null;
          })}
        </>
      )}
      {missingSignal && (
        <p role="alert">
          旧版图片仍引用此信号。请保留该元件，避免丢失旧图来源。
        </p>
      )}
      <Button
        disabled={
          missingSignal || busy || (!display && !checked.length && !current)
        }
        onClick={() =>
          connect({
            display,
            pins: checked,
            layout: binding.layout,
            profile,
            commit: active?.commit ?? "",
          })
        }
      >
        {busy
          ? "正在连接…"
          : current
            ? display || checked.length
              ? "应用"
              : "断开外设"
            : "启动仿真"}
      </Button>
      {devices.length > 0 && (
        <div className="panel-row">
          <input
            ref={file}
            type="file"
            hidden
            accept=".json"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void importFile(f);
              e.target.value = "";
            }}
          />
          <Button
            variant="ghost"
            color="gray"
            onClick={() => file.current?.click()}
          >
            载入显示器描述…
          </Button>
          {profile && (
            <Button
              variant="ghost"
              color="gray"
              onClick={() => setProfile(null)}
            >
              仅看数值
            </Button>
          )}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
