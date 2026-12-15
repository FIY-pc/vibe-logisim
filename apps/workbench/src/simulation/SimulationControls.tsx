import { MIN_CLOCK_FREQUENCY } from "../generated/clock";
import { Button, IconButton, TextField } from "../design/ui";
import { useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ChevronDown,
  Pause,
  Play,
  RotateCcw,
  Square,
  StepForward,
} from "lucide-react";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuLabel,
  MenuSeparator,
} from "../shared/Menu";
import type { RunAction } from "./actions";
import type { CheckEngine } from "../generated/CheckEngine";
import type { LiveEngine } from "../generated/LiveEngine";
import { CheckEngineChoice, CompatibilityProblem } from "./CheckEngineChoice";
import type { SimulationStatus } from "./store";
import { DialogFrame, DialogBody, DialogFooter } from "../shared/Dialog";
import { tip } from "../shared/Tooltips";

interface SimulationProps {
  /** What the controls show for the shown circuit, and whether each can act. */
  status: SimulationStatus;
  disabled: boolean;
  shortcuts: Record<string, string>;
  run: (action: RunAction) => void;
}
interface MenuProps extends SimulationProps {
  contextKey: string;
  circuitName: string | null;
  frequency: number;
  engineChoice: CheckEngine;
  activeEngine?: LiveEngine;
  onApply: (frequency: number, engine: CheckEngine) => Promise<void>;
  capture: () => Promise<void>;
  onObservations: () => void;
  onPanel?: () => void;
  prepareStart?: () => (() => void) | undefined;
  onCheck?: () => void;
  onReturnToSimulation?: () => void;
  onError: (error: unknown) => void;
}
export function SimulationMenu({
  contextKey,
  circuitName,
  status,
  disabled,
  shortcuts,
  run,
  capture,
  onObservations,
  onPanel,
  onCheck,
  prepareStart,
  onReturnToSimulation,
  onError,
  frequency,
  engineChoice,
  activeEngine,
  onApply,
}: MenuProps) {
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const active = status.current;
  const running = status.running;
  const automatic = status.automatic;
  useEffect(() => {
    setOpen(false);
    setSettings(false);
  }, [contextKey]);
  useEffect(() => {
    if (open) return prepareStart?.();
  }, [open, prepareStart]);
  const action = (
    label: string,
    target: RunAction,
    shortcut?: string,
    unavailable = disabled,
  ) => (
    <MenuItem
      shortcut={shortcut}
      disabled={unavailable || (target === "stop" && !status.exists)}
      onSelect={() => run(target)}
    >
      {label}
    </MenuItem>
  );
  const state = !active
    ? status.refreshing
      ? "正在更新仿真…"
      : "尚未开始"
    : `${running ? "时钟运行" : "时钟暂停"}${automatic ? "" : " · 自动传播已暂停"} · ${status.ticks || 0} tick`;
  return (
    <>
      <Menu
        label="仿真"
        className={
          running
            ? "simulation-menu-trigger running"
            : "simulation-menu-trigger"
        }
        align="start"
        triggerRef={trigger}
        open={open}
        onOpenChange={setOpen}
        trigger={
          <>
            仿真 <ChevronDown size={16} aria-hidden="true" />
          </>
        }
      >
        <MenuLabel>
          {circuitName ? state : "尚未打开电路"}
          {active && (activeEngine === "rust" ? " · Rust" : " · 原版")}
        </MenuLabel>
        {onReturnToSimulation && (
          <MenuItem onSelect={onReturnToSimulation}>返回运行电路</MenuItem>
        )}
        {!active && !status.refreshing && action("启动仿真", "start")}
        {action(
          running ? "暂停时钟" : "运行时钟",
          "toggle-clock",
          shortcuts.clock,
        )}
        {action(
          "时钟一步",
          "tick",
          shortcuts.tick,
          disabled || !active || running,
        )}
        <MenuSeparator />
        <MenuCheckboxItem
          checked={automatic}
          shortcut={shortcuts.propagation}
          disabled={disabled || !active}
          onCheckedChange={() => run("toggle-propagation")}
        >
          自动传播
        </MenuCheckboxItem>
        {action("传播一步", "step", shortcuts.step, disabled || !active)}
        {action("复位仿真", "reset", shortcuts.reset, disabled || !active)}
        <MenuSeparator />
        {onPanel && (
          <MenuItem disabled={disabled} onSelect={onPanel}>
            作品视图 · 外设面板
          </MenuItem>
        )}
        {onCheck && (
          <MenuItem disabled={disabled} onSelect={onCheck}>
            真值表与时序测试…
          </MenuItem>
        )}
        <MenuItem
          shortcut={shortcuts.capture}
          disabled={!status.live || disabled}
          onSelect={() => void capture().catch(onError)}
        >
          留存此刻
        </MenuItem>
        <MenuItem disabled={!circuitName} onSelect={onObservations}>
          留存观察…
        </MenuItem>
        <MenuSeparator />
        <MenuItem
          disabled={!circuitName || disabled}
          onSelect={() => setSettings(true)}
        >
          仿真设置…
        </MenuItem>
        <MenuItem
          disabled={
            !status.refreshing && (!active || disabled || !status.exists)
          }
          title="清除本次运行的输入和状态，电路设计与留存观察会保留"
          onSelect={() => run("stop")}
        >
          结束本次仿真
        </MenuItem>
      </Menu>
      {settings &&
        createPortal(
          <SimulationSettings
            frequency={status.frequency || frequency}
            engineChoice={engineChoice}
            onApply={onApply}
            onClose={() => {
              setSettings(false);
              trigger.current?.focus();
            }}
          />,
          document.body,
        )}
    </>
  );
}

function SimulationSettings({
  frequency,
  engineChoice,
  onApply,
  onClose,
}: {
  frequency: number;
  engineChoice: CheckEngine;
  onApply: (frequency: number, engine: CheckEngine) => Promise<void>;
  onClose: () => void;
}) {
  const alive = useRef(true);
  const [value, setValue] = useState(String(frequency));
  const issue = useContext(CompatibilityProblem);
  const [engine, setEngine] = useState(engineChoice);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  return (
    <DialogFrame
      title="仿真设置"
      className="simulation-settings"
      maxWidth="380px"
      aria-label="仿真设置"
      closeLabel="关闭仿真设置"
      closeDisabled={pending}
      onClose={onClose}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (pending) return;
          setPending(true);
          setError("");
          void onApply(Number(value), engine)
            .then(() => {
              if (alive.current) onClose();
            })
            .catch((reason: unknown) => {
              if (alive.current)
                setError(
                  reason instanceof Error ? reason.message : String(reason),
                );
            })
            .finally(() => {
              if (alive.current) setPending(false);
            });
        }}
      >
        <DialogBody>
          <label className="simulation-frequency">
            时钟频率{" "}
            <span>
              <TextField.Root
                data-autofocus
                type="number"
                min={MIN_CLOCK_FREQUENCY}
                step="any"
                required
                disabled={pending}
                value={value}
                onChange={(event) => setValue(event.target.value)}
              />
              tick/s
            </span>
          </label>
          <p>
            高、低电平各 1 tick 时，2 tick/s 为每秒一个完整周期。
            实际频率取决于电路复杂度和设备性能。
          </p>
          {!issue ? (
            <>
              <div className="simulation-engine">
                交互仿真
                <CheckEngineChoice
                  value={engine}
                  onChange={setEngine}
                  disabled={pending}
                />
              </div>
              <p>
                自动模式优先使用内置引擎，遇到不支持的电路时用原版
                Logisim。下次启动仿真或改图后生效。
              </p>
            </>
          ) : (
            <p>
              当前使用内置引擎。
              {issue === "incomplete"
                ? "兼容包不完整或版本不匹配，请重新安装后重启。"
                : issue === "missing"
                  ? "如需原版 Logisim，便携版可加装同版本兼容包，也可直接使用完整版。"
                  : "需要原版 Logisim 的电路，请使用完整版打开。"}
            </p>
          )}
          {error && (
            <p className="dialog-error" role="alert">
              {error}
            </p>
          )}
        </DialogBody>
        <DialogFooter>
          <Button
            variant="soft"
            color="gray"
            type="button"
            disabled={pending}
            onClick={onClose}
          >
            取消
          </Button>
          <Button type="submit" disabled={pending}>
            {pending ? "应用中…" : "应用"}
          </Button>
        </DialogFooter>
      </form>
    </DialogFrame>
  );
}

export function SimulationTransport({
  status,
  disabled,
  shortcuts,
  run,
  startFrequency,
}: SimulationProps & { startFrequency?: number }) {
  const active = status.current;
  if (!active && !status.refreshing)
    return (
      <Button
        variant="soft"
        className="static-state"
        disabled={disabled}
        onClick={() => run("start")}
      >
        <Play aria-hidden />
        启动仿真
      </Button>
    );
  const running = status.running;
  const automatic = status.automatic;
  const text = status.refreshing
    ? "正在更新仿真…"
    : !automatic
      ? "传播已暂停"
      : running
        ? "时钟运行"
        : "时钟暂停";
  const dispatch = (action: RunAction) => run(action);
  return (
    <div
      className="runtime-transport"
      role="toolbar"
      aria-label="仿真控制"
      data-running={running}
    >
      <output role="status" aria-live="polite">
        {text}
      </output>
      {active && status.ticks !== undefined && (
        <span className="clock-ticks">T{status.ticks}</span>
      )}
      {status.refreshing ? (
        <IconButton
          aria-label="结束本次仿真"
          {...tip("结束本次仿真")}
          onClick={() => dispatch("stop")}
        >
          <Square size={15} />
        </IconButton>
      ) : (
        <>
          <IconButton
            aria-label={running ? "暂停时钟" : "运行时钟"}
            {...tip(
              running
                ? "暂停时钟"
                : startFrequency
                  ? "运行时钟 · " + startFrequency + " tick/s"
                  : "运行时钟",
              shortcuts.clock,
            )}
            disabled={disabled}
            onClick={() => dispatch("toggle-clock")}
          >
            {running ? <Pause size={16} /> : <Play size={16} />}
          </IconButton>
          <IconButton
            aria-label="时钟一步"
            {...(running
              ? tip("先暂停时钟，再逐步推进")
              : tip("时钟一步", shortcuts.tick))}
            disabled={disabled || running || !active}
            onClick={() => dispatch("tick")}
          >
            <StepForward size={16} />
          </IconButton>
          <IconButton
            aria-label="复位仿真"
            {...tip("复位仿真", shortcuts.reset)}
            disabled={disabled || !active}
            onClick={() => dispatch("reset")}
          >
            <RotateCcw size={16} />
          </IconButton>
        </>
      )}
    </div>
  );
}
