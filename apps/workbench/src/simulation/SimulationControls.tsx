import { Popover } from "@radix-ui/themes";
import { Button, Heading, IconButton } from "../design/ui";
import {
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  ChevronDown,
  Info,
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
import type {
  CheckEngine,
  LiveEngine,
} from "../../../../sdk/typescript/index.ts";
import { CheckEngineChoice, CompatibilityProblem } from "./CheckEngineChoice";
import { EngineReason } from "./EngineReason";
import { originalRequired } from "./fallback";
import type { SimulationStatus } from "./store";
import { DialogFrame, DialogBody, DialogFooter } from "../shared/Dialog";
import { keepKeys } from "../shared/layer";
import { fullText, tip } from "../shared/Tooltips";

const engineName = (engine: LiveEngine) =>
  engine === "rust" ? "高速" : "原版";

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
  onSpeed: () => void;
  engineChoice: CheckEngine;
  onApply: (engine: CheckEngine) => void;
  capture: () => Promise<void>;
  onObservations: () => void;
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
  onCheck,
  prepareStart,
  onReturnToSimulation,
  onError,
  onSpeed,
  engineChoice,
  onApply,
}: MenuProps) {
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const active = status.current;
  const running = status.running;
  const automatic = status.automatic;
  const blocked = disabled || !!status.unavailable;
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
          {status.engine && ` · ${engineName(status.engine)}引擎`}
        </MenuLabel>
        {onReturnToSimulation && (
          <MenuItem onSelect={onReturnToSimulation}>返回运行电路</MenuItem>
        )}
        {!active && !status.refreshing && action("启动仿真", "start")}
        {action(
          running ? "暂停时钟" : "运行时钟",
          "toggle-clock",
          shortcuts.clock,
          disabled || (!!status.unavailable && !running),
        )}
        <MenuItem disabled={blocked || !!status.refreshing} onSelect={onSpeed}>
          时钟调速…
        </MenuItem>
        {action(
          "时钟一步",
          "tick",
          shortcuts.tick,
          blocked || !active || running,
        )}
        <MenuSeparator />
        <MenuCheckboxItem
          checked={automatic}
          shortcut={shortcuts.propagation}
          disabled={blocked || !active}
          onCheckedChange={() => run("toggle-propagation")}
        >
          自动传播
        </MenuCheckboxItem>
        {action("传播一步", "step", shortcuts.step, blocked || !active)}
        {action("复位仿真", "reset", shortcuts.reset, blocked || !active)}
        <MenuSeparator />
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
          仿真引擎…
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
          <SimulationEngine
            current={status.engine}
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

function SimulationEngine({
  current,
  engineChoice,
  onApply,
  onClose,
}: {
  current?: LiveEngine;
  engineChoice: CheckEngine;
  onApply: (engine: CheckEngine) => void;
  onClose: () => void;
}) {
  const issue = useContext(CompatibilityProblem);
  const [engine, setEngine] = useState(engineChoice);
  return (
    <DialogFrame
      title="仿真引擎"
      className="simulation-settings"
      maxWidth="380px"
      aria-label="仿真引擎"
      closeLabel="关闭仿真引擎"
      onClose={onClose}
    >
      <DialogBody>
        {!issue ? (
          <>
            {current && <p>本次仿真使用{engineName(current)}引擎。</p>}
            <div className="simulation-engine">
              引擎偏好
              <CheckEngineChoice
                value={engine}
                onChange={setEngine}
                autoLabel="高速"
              />
            </div>
            <p>
              高速引擎不支持当前电路时，会自动改用原版
              Logisim。偏好在下次启动仿真时生效。
            </p>
          </>
        ) : (
          <p>
            当前仅可使用高速引擎。
            {originalRequired(issue)}
          </p>
        )}
      </DialogBody>
      <DialogFooter>
        <Button variant="soft" color="gray" onClick={onClose}>
          {issue ? "关闭" : "取消"}
        </Button>
        {!issue && (
          <Button
            onClick={() => {
              onApply(engine);
              onClose();
            }}
          >
            应用
          </Button>
        )}
      </DialogFooter>
    </DialogFrame>
  );
}

function RunningEngine({
  engine,
  reason,
  target,
}: {
  engine: LiveEngine;
  reason?: string;
  target?: SimulationStatus["fallbackTarget"];
}) {
  const description = useId();
  const label = engineName(engine);
  return (
    <span
      className="run-engine"
      role="status"
      aria-label={`本次仿真使用${label}引擎`}
    >
      {reason ? (
        <Popover.Root>
          <Popover.Trigger>
            <Button
              variant="ghost"
              aria-label="原版引擎，查看切换原因"
              {...tip("为什么改用原版引擎？")}
            >
              {label}
              <Info aria-hidden />
            </Button>
          </Popover.Trigger>
          <Popover.Content
            className="engine-reason"
            width="320px"
            maxHeight="var(--radix-popover-content-available-height)"
            align="start"
            sideOffset={8}
            collisionPadding={12}
            aria-label="改用原版引擎的原因"
            aria-describedby={description}
            onKeyDown={keepKeys}
          >
            <Heading as="h2">本次仿真已改用原版引擎</Heading>
            <div id={description}>
              {target ? (
                <EngineReason target={target} reason={reason} />
              ) : (
                <p>{reason}</p>
              )}
            </div>
          </Popover.Content>
        </Popover.Root>
      ) : (
        <span {...tip(`本次仿真使用${label}引擎`)}>{label}</span>
      )}
    </span>
  );
}

export function SimulationTransport({
  status,
  disabled,
  shortcuts,
  run,
  speed,
}: SimulationProps & { speed: ReactNode }) {
  const active = status.current;
  if (!active && !status.refreshing)
    return (
      <>
        <Button
          variant="soft"
          className="static-state"
          disabled={disabled}
          onClick={() => run("start")}
        >
          <Play aria-hidden />
          启动仿真
        </Button>
        {speed}
      </>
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
      {status.engine && (
        <RunningEngine
          engine={status.engine}
          reason={status.fallbackReason}
          target={status.fallbackTarget}
        />
      )}
      <output role="status" aria-live="polite">
        {text}
      </output>
      {active && status.ticks !== undefined && (
        <span className="clock-ticks" {...fullText(`T${status.ticks}`)}>
          T{status.ticks}
        </span>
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
            {...tip(running ? "暂停时钟" : "运行时钟", shortcuts.clock)}
            disabled={disabled || (status.unavailable && !running)}
            onClick={() => dispatch("toggle-clock")}
          >
            {running ? <Pause size={16} /> : <Play size={16} />}
          </IconButton>
          <IconButton
            aria-label="时钟一步"
            {...(running
              ? tip("先暂停时钟，再逐步推进")
              : tip("时钟一步", shortcuts.tick))}
            disabled={disabled || status.unavailable || running || !active}
            onClick={() => dispatch("tick")}
          >
            <StepForward size={16} />
          </IconButton>
          <IconButton
            aria-label="复位仿真"
            {...tip("复位仿真", shortcuts.reset)}
            disabled={disabled || status.unavailable || !active}
            onClick={() => dispatch("reset")}
          >
            <RotateCcw size={16} />
          </IconButton>
          {speed}
        </>
      )}
    </div>
  );
}
