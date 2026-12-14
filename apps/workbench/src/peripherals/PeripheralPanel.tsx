import { mouseIndex, type MouseGroup } from "./mouse";
import { isPictureDevice, pictureData } from "./picture";
import type { MouseControl } from "./MouseSurface";
import { useEffect, useRef, useState, useMemo } from "react";
import {
  LocateFixed,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowDown,
  Pause,
  Play,
  StepForward,
  RotateCcw,
  Settings2,
} from "lucide-react";
import { useView, useSimulation, useShell, useSelection } from "../app/hooks";
import { useWorkbench } from "../app/provider";
import { currentView } from "../app/view";
import { ReviewClose } from "../shell/ReviewClose";
import { uniqueParts, isInstrument, suggestedParts, canPress } from "./parts";
import { desktop } from "../shared/transport";
import { Artwork } from "./Artwork";
import { Button, IconButton } from "../design/ui";
import { Setup } from "./PanelSetup";
import { Switches, Screen, Readouts } from "./Instruments";
import { ofView } from "../simulation/store";
import type { Document } from "../shared/types";
import type { Peripheral } from "../generated/Peripheral";
import {
  type Binding,
  saveArtwork,
  type Source,
  isDevice,
  caption,
  recover,
  remember,
  sourceFor,
} from "./binding";
import { parseProfile, matches, type Profile } from "./profile";
import "./peripherals.css";

export function PeripheralPanel() {
  const { doc, root } = useView();
  return (
    <>
      <div className="trace-heading">
        作品视图
        <ReviewClose />
      </div>
      {doc && root ? (
        <Board
          key={JSON.stringify([
            doc.id,
            doc.path,
            doc.revision,
            doc.dirty,
            root,
          ])}
          doc={doc}
          root={root}
        />
      ) : (
        <div className="quiet-empty">
          打开电路后，在这里操作输入和查看输出。
        </div>
      )}
    </>
  );
}

function samePanel(panel: Peripheral | null, b: Binding) {
  return (
    !!panel &&
    panel.display === b.display &&
    panel.commit === b.commit &&
    Object.keys(panel.pins).length === b.pins.length &&
    b.pins.every((id) => Object.hasOwn(panel.pins, id))
  );
}

const handled = new WeakSet<object>();
const none: Binding = { display: "", commit: "", pins: [], profile: null };
function Board({ doc, root }: { doc: Document; root: string }) {
  const {
    stores,
    actions: { simulation: sim, navigation, workspace },
  } = useWorkbench();
  const view = useView();
  const selection = useSelection();
  const run = useSimulation((s) => s.run);
  const frame = useSimulation((s) => s.frame);
  const current = ofView({ run }, view);
  const live = useSimulation((s) => s.peripheral);
  const panel = current ? live : null;
  const request = useShell((s) => s.panelRequest);
  const parts = doc.circuits.find((c) => c.name === root)!.components;
  const eligible = useMemo(() => uniqueParts(parts), [parts]);
  const devices = useMemo(
    () => eligible.filter((c) => isDevice(doc, c)),
    [doc, eligible],
  );
  const mice = useMemo(() => mouseIndex(doc, parts), [doc, parts]);
  const forHost = (b: Binding) => ({ ...b, pins: mice.expand(b.pins) });
  const pins = useMemo(
    () =>
      eligible.filter(
        (c) =>
          isInstrument(doc, c) &&
          (!mice.byId.has(c.id) || mice.byId.get(c.id)?.x === c),
      ),
    [doc, eligible, mice],
  );
  const [permission, grant] = useState<{
    runId: string;
    generation: number;
    keyboard?: string;
    pointer?: string;
  }>();
  const [source, setSource] = useState<Source>();
  const [binding, setBinding] = useState<Binding>(none);
  const [profile, setProfile] = useState<Profile>();
  const [busy, setBusy] = useState(false);
  const [savedView, markSaved] = useState(false);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState("");
  const [invalid, setInvalid] = useState(false);
  const [retry, setRetry] = useState(0);
  const controls = useRef<HTMLDivElement>(null);
  const [focused, setFocused] = useState(false);
  const ticket = useRef(0);
  const device = devices.find((d) => d.id === binding.display);
  const active =
    profile && device?.name === profile.device ? profile : undefined;
  const connected = !!(
    panel &&
    (binding.display || binding.pins.length) &&
    samePanel(panel, forHost(binding))
  );
  const verified =
    connected && panel && active && matches(active, panel) ? active : undefined;
  const k = verified?.keyboard;
  const inputs = pins.filter(
    (p) => p.name === "Pin" && canPress(p) && !p.attributes.vibeMouse,
  );
  const keyboardPins = k
    ? inputs.filter(
        (p) =>
          p.attributes.label === k.pin &&
          k.keys.every(
            (x) => x.bits.length === Number(p.attributes.width || 1),
          ),
      )
    : [];
  const keyboard = keyboardPins.length === 1 ? keyboardPins[0] : undefined;
  const mouse = verified?.pointer;
  const targets = mouse
    ? parts.filter((p) => p.name === "Pin" && p.attributes.label === mouse.pin)
    : [];
  const legacyPointer =
    targets.length === 1 &&
    inputs.includes(targets[0]) &&
    Number(targets[0].attributes.width) === 32
      ? targets[0]
      : undefined;
  const granted =
    permission &&
    permission.runId === run?.runId &&
    permission.generation === panel?.generation
      ? permission
      : undefined;
  const controlsOn =
    keyboard &&
    panel?.pins[keyboard.id]?.input &&
    granted?.keyboard === keyboard.id;
  const pads = mice.groups.filter((g) => binding.pins.includes(g.x.id));
  const linkedScreens = pads.filter((g) => g.data.target === "screen");
  const pointer =
    legacyPointer ??
    (verified?.screen && !mouse && linkedScreens.length === 1
      ? linkedScreens[0].x
      : undefined);
  const pointId = granted?.pointer;
  const activeMouse = pads.find((g) => g.x.id === pointId);
  const pointing =
    !!pointer && pointId === pointer.id && !!panel?.pins[pointer.id]?.input;
  const running = !!frame?.clock.running;
  const ready =
    !!frame?.clock.automatic &&
    !frame.clock.oscillating &&
    !frame.clock.pending &&
    !frame.clock.failure;
  const opening = stores.documents.getState().opening(doc.id);
  function here() {
    const now = currentView(stores);
    return (
      now.doc === doc &&
      now.root === root &&
      stores.documents.getState().opening(doc.id) === opening
    );
  }
  function problem(err: unknown) {
    setError(err instanceof Error ? err.message : String(err));
  }
  async function connect(
    b: Binding,
    from = source,
    enable?: { kind: "pointer" | "keyboard"; id: string },
    observedRun = enable ? run?.runId : undefined,
  ) {
    if (!from || !here()) return;
    const full = forHost(b);
    if (full.pins.length > 32) {
      setError("所选端口过多，请减少同时使用的外设。");
      return;
    }
    setBusy(true);
    setError("");
    const token = ++ticket.current;
    try {
      const fresh = await sourceFor(doc, true);
      if (!here() || ticket.current !== token) return;
      if (
        fresh.libraries !== from.libraries ||
        fresh.profileKey !== from.profileKey ||
        fresh.stamp !== from.stamp
      ) {
        setRetry((n) => n + 1);
        throw Error("文件或元件库已变化，请重新选择。");
      }
      // A background reattachment may only observe the run that caused it.
      // Never recreate a run that ended while looking up the source.
      if (
        observedRun &&
        stores.simulation.getState().run?.runId !== observedRun
      )
        return;
      if (
        !ofView(stores.simulation.getState(), currentView(stores)) &&
        !(await sim.run(currentView(stores), "start"))
      )
        return;
      const { run, peripheral } = stores.simulation.getState();
      if (!run || !peripheral || !here() || ticket.current !== token) return;
      if (
        enable &&
        (run.runId !== observedRun ||
          peripheral.generation !== panel?.generation)
      )
        return;
      if (!samePanel(peripheral, full)) {
        const sequence = await sim.panelCommand(run, {
          kind: "peripheral",
          generation: peripheral.generation,
          display: b.display,
          pins: full.pins,
          commit: b.commit,
        });
        if (sequence === null)
          throw Error(
            stores.simulation.getState().error || "连接已取消，请重新选择。",
          );
      }
      if (
        !here() ||
        ticket.current !== token ||
        stores.simulation.getState().run?.runId !== run.runId ||
        !samePanel(stores.simulation.getState().peripheral, full)
      )
        return;
      const attached = stores.simulation.getState().peripheral!;
      if (enable) {
        grant({
          ...granted,
          runId: run.runId,
          generation: attached.generation,
          [enable.kind]: enable.id,
        });
      } else grant(undefined);
      if (!remember(doc, root, from, b))
        setError("已连接。本机存储空间不足，重开后需要重新选择。");
      setProfile(b.profile ? parseProfile(b.profile) : undefined);
      setBinding(b);
      setInvalid(false);
      setEditing(!b.display && !b.pins.length);
    } catch (e) {
      if (ticket.current === token) problem(e);
    } finally {
      if (ticket.current === token) setBusy(false);
    }
  }
  useEffect(() => {
    let disposed = false;
    const explicit =
      request?.documentId === doc.id &&
      !handled.has(request) &&
      request.revision === doc.revision &&
      request.root === root
        ? request
        : undefined;
    void sourceFor(doc)
      .then((src) => {
        if (disposed || !here()) return;
        setSource(src);
        if (explicit) handled.add(explicit);
        const saved = recover(doc, root, src);
        if (src.artwork)
          for (const sheet of doc.circuits)
            if (sheet.name !== root) recover(doc, sheet.name, src);
        const stale = saved === null;
        setInvalid(stale);
        setError("");
        if (src.artworkError) problem(Error(src.artworkError));
        const raw = saved ? saved.profile : src.profile;
        let preset: Profile | undefined;
        if (raw)
          try {
            preset = parseProfile(raw);
          } catch (e) {
            problem(e);
          }
        setProfile(preset);
        const candidates = devices.filter((d) => d.name === preset?.device);
        const display =
          explicit?.display ??
          saved?.display ??
          (!stale && candidates.length === 1 ? candidates[0].id : "");
        const device = devices.find((d) => d.id === display);
        const auto =
          !stale && !display && !raw && !saved?.layout && !explicit?.add;
        const initial = explicit?.add
          ? [
              ...new Set([
                ...(saved?.pins ??
                  (!raw && !display && !stale ? suggestedParts(pins) : [])),
                ...explicit.add,
              ]),
            ]
          : auto
            ? suggestedParts(pins)
            : (saved?.pins ?? []);
        const chosen = mice.compact(initial);
        if (!stale && !saved?.layout && !explicit?.add) {
          for (const g of mice.groups) {
            if (!chosen.includes(g.x.id) && mice.expand(chosen).length <= 28)
              chosen.push(g.x.id);
          }
        }
        // Project the display together with its pointing device, including when
        // the user adds only the input from the circuit's context menu.
        for (const g of mice.groups) {
          if (
            !chosen.includes(g.x.id) ||
            !g.data.target ||
            g.data.target === "pad" ||
            g.data.target === "screen"
          )
            continue;
          const pictures = parts.filter(
            (p) =>
              isPictureDevice(doc, p) &&
              pictureData(p)?.screenId === g.data.target,
          );
          if (pictures.length === 1 && !chosen.includes(pictures[0].id))
            chosen.push(pictures[0].id);
        }
        if (mice.expand(chosen).length > 32) {
          setEditing(true);
          problem(Error("所选端口过多，请减少同时使用的外设。"));
          return;
        }
        const next: Binding = {
          layout:
            saved?.layout ?? (explicit?.add ? { positions: {} } : undefined),
          display,
          commit: device && device.name === preset?.device ? preset.commit : "",
          pins: chosen,
          profile: preset ? raw : null,
        };
        setBinding(next);
        setBusy(false);
        const selected = !!(next.display || next.pins.length);
        setEditing(!selected);
        if (selected && explicit) void connect(next, src);
      })
      .catch((e) => {
        if (!disposed) problem(e);
      });
    return () => {
      disposed = true;
      ticket.current++;
    };
  }, [doc, request, retry]);

  // After an edit, the updated document and the refreshed run can arrive
  // in either order. Rebind the selection once, without driving any inputs.
  const observed = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (
      !source ||
      busy ||
      invalid ||
      editing ||
      error ||
      !current ||
      !run ||
      !panel ||
      (!binding.display && !binding.pins.length) ||
      observed.current === run.runId
    )
      return;
    observed.current = run.runId;
    if (!connected) void connect(binding, source, undefined, run.runId);
  }, [
    source,
    busy,
    invalid,
    editing,
    error,
    current,
    run?.runId,
    !!panel,
    connected,
    binding,
  ]);

  // Recheck external libraries even during a long continuous run with no input.
  useEffect(() => {
    if (
      !connected ||
      !source ||
      (!doc.path && !doc.libraries.some((l) => !l.descriptor.startsWith("#")))
    )
      return;
    let cancelled = false,
      reading = false;
    const check = async () => {
      if (reading) return;
      reading = true;
      try {
        const fresh = await sourceFor(doc, true);
        if (
          fresh.libraries !== source.libraries ||
          fresh.profileKey !== source.profileKey ||
          fresh.stamp !== source.stamp
        )
          throw Error("工程或元件库已变化，请结束仿真并重新选择。");
      } catch (e) {
        if (!cancelled) {
          setSource(undefined);
          setBinding(none);
          setInvalid(true);
          problem(e);
        }
      } finally {
        reading = false;
      }
    };
    const timer = window.setInterval(() => void check(), 2500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [connected, source, doc]);
  const drive = (values: Record<string, string>) => {
    if (!panel || !run || !connected || !ready || !here() || busy) return;
    void sim.panelCommand(run, {
      kind: "drive",
      generation: panel.generation,
      values,
    });
  };
  const bound = pins.filter((p) => binding.pins.includes(p.id));
  const outlets = panel?.ports.filter((p) => !p.input) ?? [];
  const hot = keyboard && k && controlsOn;
  const manual = bound.filter(
    (p) =>
      (!hot || p !== keyboard) && p !== legacyPointer && !mice.byId.has(p.id),
  );
  const focusKeys = useRef(false);
  const generation = panel?.generation;
  const pointerControl = useMemo(() => {
    if (
      !pointId ||
      (!activeMouse && !pointing) ||
      !run ||
      generation === undefined ||
      !ready ||
      busy
    )
      return;
    return {
      write: (word: number) =>
        sim.panelCommand(run, {
          kind: "pointer",
          generation,
          id: pointId,
          ports: activeMouse
            ? {
                y: activeMouse.y.id,
                buttons: activeMouse.buttons.id,
                valid: activeMouse.valid.id,
                maxX: activeMouse.data.maxX ?? 255,
                maxY: activeMouse.data.maxY ?? 255,
              }
            : undefined,
          word,
        }),
      focusKeys: () => controls.current?.focus({ preventScroll: true }),
    };
  }, [pointing, pointId, activeMouse, run, generation, ready, busy, sim]);
  function enableInput(kind: "pointer" | "keyboard", id: string) {
    if (!binding.pins.includes(id) && binding.pins.length >= 32) {
      setError("最多同时选择 32 个元件，请先在「选择外设」中移除一个。");
      return;
    }
    focusKeys.current = kind === "keyboard" || !!hot;
    void connect(
      {
        ...binding,
        pins: [...new Set([...binding.pins, id])],
      },
      source,
      { kind, id },
    );
  }
  const projected = manual.filter(
    (p) =>
      !(p.name === "Pin" && canPress(p) && Number(p.attributes.width || 1) > 1),
  );
  const textInputs = manual.filter((p) => !projected.includes(p));
  function toggleMouse(id: string) {
    if (pointId === id) {
      grant(granted && { ...granted, pointer: undefined });
      controls.current?.focus({ preventScroll: true });
    } else enableInput("pointer", id);
  }
  const mouseViews = new Map<string, MouseControl>();
  const unresolved: MouseGroup[] = [];
  for (const g of pads) {
    const target = g.data.target ?? "pad";
    if (target === "screen" && pointer === g.x) continue;
    const pictures =
      target === "pad"
        ? []
        : parts.filter(
            (p) =>
              isPictureDevice(doc, p) && pictureData(p)?.screenId === target,
          );
    const surface =
      target === "pad"
        ? g.x
        : pictures.length === 1 &&
            projected.includes(pictures[0]) &&
            pads.filter((p) => p.data.target === target).length === 1
          ? pictures[0]
          : undefined;
    if (!surface) {
      unresolved.push(g);
      continue;
    }
    if (surface === g.x) projected.push(g.x);
    mouseViews.set(surface.id, {
      group: g,
      toggle: () => toggleMouse(g.x.id),
      active: pointId === g.x.id,
      disabled: busy || (!ready && pointId !== g.x.id),
      input: pointId === g.x.id ? pointerControl : undefined,
    });
  }
  const pulse = (componentId: string) => {
    if (here() && run && panel && ready && !busy)
      void sim.panelCommand(run, {
        kind: "pin-pulse",
        generation: panel.generation,
        componentId,
      });
  };
  useEffect(() => {
    if (hot && focusKeys.current && !busy) {
      focusKeys.current = false;
      controls.current?.focus({ preventScroll: true });
    }
  }, [hot, busy, running, pointing]);
  const trace = useSimulation((s) => s.trace);
  const watched =
    verified?.watch?.flatMap((label) => {
      const found = pins.filter(
        (p) => p.name === "Pin" && p.attributes.label === label,
      );
      if (found.length === 1) return [found[0].id + ":0"];
      const index =
        panel?.ports.findIndex((p) => p.name === label && !p.input) ?? -1;
      return index >= 0 ? [binding.display + ":" + index] : [];
    }) ?? bound.slice(0, 12).map((p) => p.id + ":0");
  const summary = verified?.summary && Object.entries(verified.summary);
  const onKey = (bits: string) => {
    if (keyboard && controlsOn) drive({ [keyboard.id]: bits });
  };
  const canStepFrame = !!verified?.commit;
  const nextFrame = async () => {
    if (!panel || !run || running || !here()) return;
    if (
      (await sim.panelCommand(run, {
        kind: "next-frame",
        generation: panel.generation,
      })) !== null &&
      hot
    )
      controls.current?.focus({ preventScroll: true });
  };
  const toggleClock = async () => {
    if (
      !running &&
      verified?.frequency &&
      frame?.clock.frequency === 2 &&
      !(await sim.changeFrequency(view, verified.frequency))
    )
      return;
    if ((await sim.run(view, "toggle-clock")) && !running && hot)
      controls.current?.focus({ preventScroll: true });
  };
  return (
    <section className="peripherals" aria-label="外设">
      <div className="panel-row panel-root">
        <span data-tip={root}>{root}</span>
        {source && connected && projected.length > 0 && !editing && (
          <Button
            variant="ghost"
            color="gray"
            disabled={busy}
            data-tip="把排版保存到电路旁的 .view.json"
            onClick={async () => {
              if (!here()) return;
              setBusy(true);
              setError("");
              try {
                remember(doc, root, source, {
                  ...binding,
                  layout: binding.layout ?? { positions: {} },
                });
                if (doc.dirty || !doc.path) {
                  const saved = await workspace.saveDocument(doc);
                  if (!saved && here() && !doc.path && !desktop())
                    setError("请在桌面端保存，或从「文件 → 导出工程」打包。");
                } else {
                  const key = await saveArtwork(doc);
                  if (here() && key) {
                    setSource({ ...source, artworkKey: key });
                    markSaved(true);
                  }
                }
              } catch (e) {
                problem(e);
              } finally {
                setBusy(false);
              }
            }}
          >
            {savedView ? "已保存" : "保存作品"}
          </Button>
        )}
        {source && (!editing || connected) && (
          <Button
            variant="ghost"
            color="gray"
            onClick={() => setEditing(!editing)}
          >
            <Settings2 size={15} />
            {editing ? "收起设置" : "选择外设"}
          </Button>
        )}
      </div>
      {parts.length !== eligible.length && (
        <p role="status">同名元件重叠，请先在电路中将它们分开。</p>
      )}
      {invalid && <p role="status">原外设已失效，请重新选择元件。</p>}
      {error && (
        <p role="alert">
          {error}{" "}
          <Button variant="ghost" onClick={() => setRetry((n) => n + 1)}>
            重试
          </Button>
        </p>
      )}
      {source && editing && (
        <Setup
          key={JSON.stringify([binding.display, binding.pins])}
          binding={binding}
          pins={pins}
          mice={mice.byId}
          devices={devices}
          connect={(b) => {
            markSaved(false);
            void connect({ ...b, layout: b.layout ?? { positions: {} } });
          }}
          busy={busy}
          current={current}
        />
      )}
      {!source && !error && <p>正在读取电路…</p>}
      {source && !editing && !connected && (
        <>
          <strong>
            {device
              ? caption(device)
              : bound
                  .map((p) =>
                    mice.byId.has(p.id)
                      ? mice.byId.get(p.id)?.data.label || "鼠标输入"
                      : p.attributes.label || caption(p),
                  )
                  .join("、")}
          </strong>
          <Button disabled={busy} onClick={() => void connect(binding)}>
            {busy ? "正在连接…" : current ? "连接外设" : "启动仿真"}
          </Button>
        </>
      )}
      {connected && panel && frame && !editing && (
        <>
          {device && (
            <div className="panel-row panel-device">
              <strong data-tip={device ? caption(device) : root}>
                {device?.attributes.label || device?.name || "引脚"}
              </strong>
              {device && !canStepFrame && (
                <small>
                  ({device.location.x}, {device.location.y})
                </small>
              )}
              {binding.commit && panel.committed && panel.captured != null && (
                <small>提交 T{panel.captured}</small>
              )}
              {canStepFrame && (
                <small>
                  {running ? "运行" : "暂停"} T{frame.clock.ticks}
                </small>
              )}
              {pointer && (
                <Button
                  variant="soft"
                  disabled={busy || (!ready && !pointing)}
                  data-tip={
                    pointer === legacyPointer
                      ? "控制 " + pointer.attributes.label
                      : "控制作品屏幕"
                  }
                  onClick={() => toggleMouse(pointer.id)}
                >
                  {pointing ? "停用鼠标" : "启用鼠标"}
                </Button>
              )}
              <IconButton
                aria-label="定位显示器"
                data-tip="在电路中定位显示器"
                onClick={() => navigation.focusObject(view, root, device.id)}
              >
                <LocateFixed size={15} />
              </IconButton>
            </div>
          )}
          {active && !verified && (
            <p role="alert">
              显示器的接口与描述不符，已停用按键和图像。请核对端口名称、方向和位宽。
            </p>
          )}
          {mouse && !legacyPointer && (
            <p role="status">
              请在顶层放置一个名为 {mouse.pin} 的 32
              位输入引脚，且名称不能重复。
            </p>
          )}
          {verified?.screen && (
            <Screen
              screen={verified.screen}
              panel={panel}
              paused={!running}
              pointer={pointing ? pointerControl : undefined}
            />
          )}
          {summary && (
            <div className="panel-summary">
              {summary.map(([name, title]) => {
                const bits = outlets.find((p) => p.name === name)?.bits;
                return (
                  <span key={name}>
                    {title}{" "}
                    <b>
                      {bits && /^[01]+$/.test(bits)
                        ? BigInt("0b" + bits).toString()
                        : "—"}
                    </b>
                  </span>
                );
              })}
            </div>
          )}
          {(device ||
            running ||
            parts.some((c) => c.name === "Clock" || isDevice(doc, c))) && (
            <div className="panel-row panel-clock">
              <Button
                variant={running ? "soft" : "solid"}
                disabled={busy}
                onClick={() => void toggleClock()}
              >
                {running ? <Pause size={14} /> : <Play size={14} />}{" "}
                {running ? "暂停" : "运行时钟"}
                {!running && verified?.frequency && frame.clock.frequency === 2
                  ? " · " + verified.frequency + " tick/s"
                  : ""}
              </Button>
              {canStepFrame ? (
                <Button
                  variant="soft"
                  color="gray"
                  disabled={busy || running || !ready}
                  data-tip="快进到下一次画面更新并暂停，最多 1024 tick"
                  onClick={() => void nextFrame()}
                >
                  <StepForward size={16} /> 下一帧
                </Button>
              ) : (
                <IconButton
                  aria-label="时钟一步"
                  data-tip="时钟一步"
                  disabled={running}
                  onClick={() => void sim.run(view, "tick")}
                >
                  <StepForward size={16} />
                </IconButton>
              )}
              <IconButton
                aria-label="复位仿真"
                data-tip="复位仿真"
                onClick={() => void sim.run(view, "reset")}
              >
                <RotateCcw size={16} />
              </IconButton>
              {!canStepFrame && (
                <small>
                  {running ? "运行" : "暂停"} T{frame.clock.ticks}
                </small>
              )}
            </div>
          )}
          {panel.limitReached && (
            <p role="status">
              已前进 1024 tick，画面还没有更新。可检查输入或继续运行。
            </p>
          )}
          {!ready && <p role="status">请开启自动传播并等待电路稳定。</p>}
          {k && !keyboard && <p>请检查顶层是否有唯一匹配的输入 {k.pin}。</p>}
          {keyboard && k && !hot && (
            <Button
              variant="soft"
              disabled={busy}
              onClick={() => enableInput("keyboard", keyboard.id)}
            >
              启用键盘和按钮 · 写入 {keyboard.attributes.label}
            </Button>
          )}
          {hot && (
            <div
              className="panel-keys"
              ref={controls}
              tabIndex={0}
              role="group"
              aria-label="按键控制"
              onFocus={() => setFocused(true)}
              onBlur={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget))
                  setFocused(false);
              }}
              onKeyDown={(e) => {
                if (
                  e.altKey ||
                  e.metaKey ||
                  e.ctrlKey ||
                  e.shiftKey ||
                  e.nativeEvent.isComposing
                )
                  return;
                const key = k.keys.find((item) => item.code === e.code);
                if (!key) return;
                e.preventDefault();
                e.stopPropagation();
                if (!e.repeat) onKey(key.bits);
              }}
            >
              <div className="panel-row">
                {k.keys.map((item) => {
                  const Arrow = (
                    { ArrowLeft, ArrowRight, ArrowUp, ArrowDown } as Record<
                      string,
                      typeof ArrowLeft
                    >
                  )[item.code];
                  return (
                    <Button
                      key={item.code}
                      aria-label={item.label}
                      variant="soft"
                      disabled={!ready || busy}
                      onClick={() => {
                        controls.current?.focus({ preventScroll: true });
                        onKey(item.bits);
                      }}
                    >
                      {Arrow ? <Arrow size={17} /> : item.label}
                    </Button>
                  );
                })}
              </div>
              <small>
                {focused ? "键盘已连接" : "点击按键区后可用键盘"} · {k.pin}{" "}
                {panel.pins[keyboard.id].bits}
              </small>
              {!running && (
                <small>
                  {canStepFrame
                    ? "已暂停。按键后点「下一帧」看结果。"
                    : "时钟已暂停，按键只改变输入。"}
                </small>
              )}
            </div>
          )}
          {unresolved.map((g) => (
            <div className="panel-row" key={g.x.id}>
              <span>{g.data.label || "鼠标输入"} 找不到唯一的操作区域</span>
              <Button
                variant="soft"
                onClick={() => navigation.focusObject(view, root, g.x.id)}
              >
                重新选择
              </Button>
            </div>
          ))}
          {projected.length > 0 && (
            <Artwork
              key={JSON.stringify(binding.pins)}
              doc={doc}
              parts={projected}
              mouseViews={mouseViews}
              selected={view.circuit?.name === root ? selection : []}
              panel={panel}
              value={binding.layout}
              change={(layout) => {
                if (!source || !here()) return;
                markSaved(false);
                const next = { ...binding, layout };
                setBinding(next);
                if (!remember(doc, root, source, next))
                  setError("本机存储空间不足，请导出工程。");
              }}
              pulse={pulse}
              toggle={(id) => drive({ [id]: "!" })}
              locate={(id) => {
                navigation.focusObject(view, root, id);
                const shell = stores.shell.getState();
                if (shell.narrow) shell.revealInspector();
              }}
              disabled={!ready || busy}
            />
          )}
          {textInputs.length > 0 && (
            <Switches
              key={panel.generation}
              pins={textInputs}
              panel={panel}
              drive={drive}
              pulse={pulse}
              disabled={!ready || busy}
            />
          )}
          {!view.instance.length &&
            watched.length > 0 &&
            !trace?.signals.length && (
              <Button
                variant="soft"
                color="gray"
                onClick={() => void sim.watchPanel(view, watched)}
              >
                观察外设波形
              </Button>
            )}
          {outlets.length > 0 && (
            <details open={!verified?.screen}>
              <summary>显示器输出 · {outlets.length}</summary>
              <Readouts entries={outlets.map((p) => [p.name, p.bits])} />
            </details>
          )}
        </>
      )}
    </section>
  );
}
