import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { Popover } from "@radix-ui/themes";
import { ChevronDown, RotateCcw } from "lucide-react";
import { Button } from "../design/ui";
import { keepKeys } from "../shared/layer";
import { MIN_CLOCK_FREQUENCY } from "../../../../sdk/typescript/index.ts";
import type { ClockSpeed } from "./clockSpeed";
import "./speed.css";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  disabled: boolean;
  active: boolean;
  running: boolean;
  speed: ClockSpeed;
  actual?: number;
  change: (limit: number, full: boolean) => Promise<boolean>;
}

const digits = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });
const format = (n: number) =>
  n >= 1e6 ? n.toExponential(2) : digits.format(n);

// Keep fractional digits beside a fractional cap (e.g. 132.76 / 132.8 never rounds up to 133).
const compact = (n: number, speed: ClockSpeed) =>
  n >= 100 && n < 1e6 && (speed.full || Number.isInteger(speed.limit))
    ? digits.format(Math.round(n))
    : format(n);

const shortMark = (n: number) =>
  n >= 1024 ? Math.round(n / 1024) + "k" : String(n);

const MAX_FINITE_STEP = 18; // 0.25 * 2^18 = 65,536
const FINITE_START = 2.5; // keeps thumb unclipped and shows a live sliver at 0.25
const FINITE_END = 82.5;
const FINITE_SPAN = FINITE_END - FINITE_START;
const DETENT_EDGE = 87.5; // divider before MAX bay
const MAX_CENTER = 93.75; // center of MAX bay

const anchors = Array.from({ length: 7 }, (_, i) => ({
  step: i * 3,
  value: MIN_CLOCK_FREQUENCY * 2 ** (i * 3),
}));

const stepOf = (n: number) => Math.log2(n / MIN_CLOCK_FREQUENCY);
const pctOfStep = (s: number) =>
  FINITE_START +
  (Math.max(0, Math.min(MAX_FINITE_STEP, s)) / MAX_FINITE_STEP) * FINITE_SPAN;

export function SpeedControl(props: Props) {
  const { speed, actual, running, disabled, open, onOpenChange } = props;

  const live = running && actual != null && actual > 0 ? actual : undefined;
  const ratio = live && !speed.full ? live / speed.limit : undefined;
  const bottlenecked = ratio !== undefined && ratio < 0.92;
  const meterPct =
    ratio !== undefined ? Math.max(4, Math.min(100, ratio * 100)) : undefined;

  const limitText = speed.full
    ? "不限速"
    : "上限 " + format(speed.limit) + " tick/s";
  const description = [limitText, live && "实测 " + format(live) + " tick/s"]
    .filter(Boolean)
    .join(" · ");

  const tone = !running
    ? "idle"
    : speed.full
      ? "max"
      : !live
        ? "measuring"
        : bottlenecked
          ? "lag"
          : "ok";

  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger>
        <Button
          variant="ghost"
          className="clock-speed"
          disabled={disabled}
          aria-label="时钟调速"
          aria-description={description}
          data-tip={"时钟调速 · " + description}
          data-tone={tone}
        >
          {running && <span className="speed-dot" aria-hidden />}
          <span className="speed-trigger-text">
            {speed.full ? (
              live ? (
                <>
                  <span className="speed-live">{compact(live, speed)}</span>
                  <span className="speed-unit">tick/s</span>
                  <span className="speed-max-tag">不限</span>
                </>
              ) : (
                <span className="speed-live">不限速</span>
              )
            ) : live && bottlenecked ? (
              <>
                <span className="speed-live">{compact(live, speed)}</span>
                <span className="speed-cap">/ {format(speed.limit)}</span>
                <span className="speed-unit">tick/s</span>
              </>
            ) : (
              <>
                <span className="speed-live">
                  {live ? compact(live, speed) : format(speed.limit)}
                </span>
                <span className="speed-unit">tick/s</span>
              </>
            )}
          </span>
          <ChevronDown size={14} className="speed-chevron" aria-hidden />
          {meterPct !== undefined && bottlenecked && (
            <span
              className="speed-trigger-meter"
              aria-hidden
              style={{ width: meterPct + "%" }}
            />
          )}
        </Button>
      </Popover.Trigger>
      <Popover.Content
        aria-label="时钟调速"
        width="344px"
        align="end"
        className="speed-popover"
        sideOffset={8}
        collisionPadding={12}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          (e.currentTarget as HTMLElement | null)
            ?.querySelector<HTMLElement>(".speed-track")
            ?.focus({
              preventScroll: true,
            });
        }}
        onKeyDown={keepKeys}
      >
        <SpeedPanel {...props} />
      </Popover.Content>
    </Popover.Root>
  );
}

/** Unified logarithmic speed fader (0.25 .. 65,536 tick/s + right-end MAX bay).
 * The track interior directly visualizes live measured speed against the cap. */
export function SpeedPanel({
  speed,
  running,
  actual,
  active,
  change,
  disabled,
}: Omit<Props, "open" | "onOpenChange">) {
  const [preview, setPreview] = useState<ClockSpeed>();
  const [draft, setDraft] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const trackRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const dragging = useRef(false);
  const previewRef = useRef<ClockSpeed | undefined>(undefined);

  const shown = preview ?? speed;
  const live = running && actual != null && actual > 0 ? actual : undefined;

  const apply = async (limit: number, full: boolean) => {
    if (busy || disabled) return;
    setBusy(true);
    setError("");
    try {
      const ok = await change(limit, full);
      if (ok) {
        setPreview(undefined);
        previewRef.current = undefined;
        setDraft(undefined);
      } else {
        setError("未能调速，请检查当前仿真状态。");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const commitDraft = () => {
    if (draft === undefined) return;
    const trimmed = draft.trim();
    if (!trimmed) {
      setDraft(undefined);
      setError("");
      return;
    }
    const n = Number(trimmed.replace(/,/g, ""));
    if (!Number.isFinite(n) || n < MIN_CLOCK_FREQUENCY) {
      setError(`请输入不小于 ${MIN_CLOCK_FREQUENCY} 的数值。`);
      return;
    }
    if (!speed.full && n === speed.limit) {
      setDraft(undefined);
      setError("");
      return;
    }
    void apply(n, false);
  };

  // Convert pointer X on the track into a stop (0..18) or MAX detent.
  const targetFromClientX = (clientX: number): ClockSpeed => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return speed;
    const pct = ((clientX - rect.left) / rect.width) * 100;
    if (pct >= DETENT_EDGE) {
      return { limit: speed.limit, full: true };
    }
    const raw =
      (Math.max(0, Math.min(FINITE_SPAN, pct - FINITE_START)) / FINITE_SPAN) *
      MAX_FINITE_STEP;
    const stop = Math.round(raw);
    return { limit: MIN_CLOCK_FREQUENCY * 2 ** stop, full: false };
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (disabled || busy || e.button !== 0) return;
    e.preventDefault();
    dragging.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.focus({ preventScroll: true });
    const next = targetFromClientX(e.clientX);
    previewRef.current = next;
    setPreview(next);
    setDraft(undefined);
    setError("");
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return;
    const next = targetFromClientX(e.clientX);
    previewRef.current = next;
    setPreview(next);
  };

  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return;
    dragging.current = false;
    const next = previewRef.current ?? targetFromClientX(e.clientX);
    if (next.full === speed.full && next.limit === speed.limit) {
      setPreview(undefined);
      previewRef.current = undefined;
      return;
    }
    void apply(next.limit, next.full);
  };

  const onPointerCancel = () => {
    dragging.current = false;
    setPreview(undefined);
    previewRef.current = undefined;
  };

  const onSliderKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (disabled || busy) return;
    if (e.key === "Home") {
      e.preventDefault();
      void apply(MIN_CLOCK_FREQUENCY, false);
      return;
    }
    if (e.key === "End") {
      e.preventDefault();
      void apply(speed.limit, true);
      return;
    }
    const up = e.key === "ArrowRight" || e.key === "ArrowUp";
    const down = e.key === "ArrowLeft" || e.key === "ArrowDown";
    if (!up && !down) return;
    e.preventDefault();
    if (speed.full) {
      if (down) void apply(MIN_CLOCK_FREQUENCY * 2 ** MAX_FINITE_STEP, false);
      return;
    }
    const cur = stepOf(speed.limit);
    if (up) {
      if (cur >= MAX_FINITE_STEP) {
        void apply(speed.limit, true);
      } else {
        const next = Math.floor(cur) + 1;
        void apply(MIN_CLOCK_FREQUENCY * 2 ** next, false);
      }
    } else {
      const next = cur > MAX_FINITE_STEP ? MAX_FINITE_STEP : Math.ceil(cur) - 1;
      if (next >= 0) void apply(MIN_CLOCK_FREQUENCY * 2 ** next, false);
    }
  };

  // Track geometry & live telemetry fill math
  const capStep = stepOf(shown.limit);
  const aboveScale = !shown.full && capStep > MAX_FINITE_STEP;
  const thumbPct = shown.full ? MAX_CENTER : pctOfStep(capStep);

  let fillPct = 0;
  if (live) {
    const s = stepOf(live);
    if (s <= MAX_FINITE_STEP) {
      fillPct = pctOfStep(s);
    } else {
      fillPct = Math.min(
        shown.full ? MAX_CENTER : FINITE_END,
        FINITE_END +
          Math.min(MAX_CENTER - FINITE_END, (s - MAX_FINITE_STEP) * 2.5),
      );
    }
    if (!shown.full && !aboveScale) {
      fillPct = Math.min(fillPct, thumbPct);
    }
  }

  const ratio = live && !shown.full ? live / shown.limit : undefined;
  const bottlenecked = ratio !== undefined && ratio < 0.92;
  const trackTone = !live
    ? "idle"
    : shown.full
      ? "max"
      : bottlenecked
        ? "lag"
        : "ok";
  const flowDuration = live
    ? Math.max(
        0.85,
        Math.min(2.4, 2.4 - (Math.max(0, stepOf(live)) / 18) * 1.55),
      ).toFixed(2) + "s"
    : "2s";

  const fieldValue = draft ?? (shown.full ? "" : String(shown.limit));

  return (
    <div className="speed-panel">
      {/* Row 1: Live telemetry reading + seamless always-mounted cap input */}
      <div className="speed-head">
        <div className="speed-telemetry" data-tone={trackTone}>
          {running && <span className="speed-dot" aria-hidden />}
          {live ? (
            <>
              <strong className="speed-actual">{format(live)}</strong>
              <span className="speed-unit">tick/s</span>
            </>
          ) : (
            <span className="speed-state">
              {running ? "测量中…" : active ? "已暂停" : "未启动"}
            </span>
          )}
        </div>

        <div className="speed-cap-wrap">
          {shown.full && (
            <button
              type="button"
              className="speed-restore"
              disabled={disabled || busy}
              onClick={() => void apply(speed.limit, false)}
              aria-label={`恢复上限 ${format(speed.limit)} tick/s`}
              data-tip={`恢复上限 ${format(speed.limit)} tick/s`}
            >
              <RotateCcw size={12} aria-hidden />
              <span>{format(speed.limit)}</span>
            </button>
          )}
          <label className="speed-cap-box" data-max={shown.full || undefined}>
            <span className="speed-cap-label">上限</span>
            <input
              ref={inputRef}
              type="text"
              inputMode="decimal"
              className="speed-cap-input"
              aria-label="时钟上限"
              placeholder={shown.full ? "不限速" : undefined}
              value={fieldValue}
              disabled={disabled || busy}
              onChange={(e) => {
                setDraft(e.target.value);
                setError("");
              }}
              onBlur={commitDraft}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  commitDraft();
                  e.currentTarget.blur();
                } else if (e.key === "Escape") {
                  if (draft !== undefined || error) {
                    e.stopPropagation();
                    setDraft(undefined);
                    setError("");
                    e.currentTarget.blur();
                  }
                }
              }}
            />
          </label>
        </div>
      </div>

      {/* Row 2: Unified Telemetry Speed Track (0.25 .. 65,536 + MAX bay) */}
      <div className="speed-fader">
        <div
          ref={trackRef}
          className="speed-track"
          role="slider"
          tabIndex={disabled ? -1 : 0}
          aria-label="时钟调速"
          aria-valuemin={0}
          aria-valuemax={MAX_FINITE_STEP + 1}
          aria-valuenow={
            shown.full
              ? MAX_FINITE_STEP + 1
              : Math.min(MAX_FINITE_STEP, Math.round(capStep))
          }
          aria-valuetext={
            shown.full ? "不限速" : format(shown.limit) + " tick/s"
          }
          aria-disabled={disabled || busy}
          data-tone={trackTone}
          data-full={shown.full}
          data-dragging={dragging.current || Boolean(preview)}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
          onKeyDown={onSliderKeyDown}
        >
          <div
            className="speed-envelope"
            style={{ width: (shown.full ? 100 : thumbPct) + "%" }}
          />
          {live && bottlenecked && !shown.full && thumbPct > fillPct + 0.5 && (
            <div
              className="speed-headroom"
              style={{
                left: fillPct + "%",
                width: Math.max(0, thumbPct - fillPct) + "%",
              }}
            />
          )}
          {live && (
            <div
              className="speed-fill"
              style={{
                width: fillPct + "%",
                ["--flow-duration" as string]: flowDuration,
              }}
            />
          )}
          <div className="speed-ticks" aria-hidden>
            {Array.from({ length: MAX_FINITE_STEP + 1 }, (_, i) => (
              <i
                key={i}
                className={i % 3 === 0 ? "is-major" : undefined}
                style={{ left: pctOfStep(i) + "%" }}
              />
            ))}
          </div>
          <div
            className="speed-detent-divider"
            style={{ left: DETENT_EDGE + "%" }}
            aria-hidden
          />
          <span
            className="speed-bay-label"
            style={{ left: MAX_CENTER + "%" }}
            aria-hidden
          >
            ∞
          </span>
          <div
            className="speed-thumb"
            data-above={aboveScale || undefined}
            style={{ left: thumbPct + "%" }}
            aria-hidden
          />
        </div>

        <div className="speed-marks">
          {anchors.map((m, idx) => {
            const activeMark = !shown.full && shown.limit === m.value;
            return (
              <button
                key={m.value}
                type="button"
                className="speed-mark"
                data-align={idx === 0 ? "start" : undefined}
                aria-pressed={activeMark}
                aria-label={`上限 ${format(m.value)} tick/s`}
                disabled={disabled || busy}
                style={{ left: idx === 0 ? 0 : pctOfStep(m.step) + "%" }}
                onClick={() => void apply(m.value, false)}
              >
                {shortMark(m.value)}
              </button>
            );
          })}
          <button
            type="button"
            className="speed-mark is-max"
            aria-pressed={shown.full}
            aria-label="不限速"
            disabled={disabled || busy}
            style={{ left: MAX_CENTER + "%" }}
            onClick={() => void apply(speed.limit, true)}
          >
            不限
          </button>
        </div>
      </div>

      {error && (
        <div className="speed-error" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}
