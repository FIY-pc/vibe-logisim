import { useRef, useState, type PointerEvent } from "react";
import { Infinity as InfinityIcon } from "lucide-react";
import { IconButton } from "../design/ui";
import type { ReasoningControl } from "../../../../packages/agent-runtime/src/models/parameters.mts";
import "./ReasoningScale.css";

const labels = new Map(
  Object.entries({
    none: "无",
    minimal: "最低",
    low: "低",
    medium: "中",
    high: "高",
    xhigh: "极高",
    max: "最高",
    ultra: "超高",
    persistent: "持续",
  }),
);
export const effortLabel = (v: string) => labels.get(v) ?? v;

export type Reasoning = {
  control?: ReasoningControl;
  unavailable?: boolean;
  current: string | null;
  options: { value: string; label: string }[];
  select: (effort: string) => Promise<void>;
  reset?: { label: string; run: () => void } | { label: string; value: string };
};

// Persistent is a separate mode. Dragging past the last stop cannot enable it.
export function ReasoningScale({
  reasoning,
  choose,
  disabled,
  idleLabel,
}: {
  reasoning: Reasoning;
  choose: (value: string) => void;
  disabled: boolean;
  idleLabel?: string;
}) {
  const { current, options } = reasoning;
  const stops = options.filter((o) => o.value !== "persistent");
  const persistent = options.length > stops.length;
  const track = useRef<HTMLDivElement>(null);
  const [preview, setPreview] = useState<number | null>(null);
  const pos = preview ?? stops.findIndex((o) => o.value === current);
  const active = stops[pos];
  const at = (event: PointerEvent) => {
    const rect = track.current!.getBoundingClientRect();
    return Math.min(
      stops.length - 1,
      Math.max(
        0,
        Math.round(
          ((event.clientX - rect.left) / rect.width) * (stops.length - 1),
        ),
      ),
    );
  };
  const left = (i: number) =>
    stops.length < 2
      ? "50%"
      : (Math.max(0, i) / (stops.length - 1)) * 100 + "%";
  return (
    <div className="ai-reasoning">
      {!!stops.length && (
        <div
          role="slider"
          aria-label="思考深度"
          tabIndex={disabled ? -1 : 0}
          aria-disabled={disabled}
          aria-valuemin={1}
          aria-valuemax={stops.length}
          aria-valuenow={Math.max(1, pos + 1)}
          aria-valuetext={
            active?.label ??
            idleLabel ??
            (current ? effortLabel(current) : "默认")
          }
          className="ai-effort-scale"
          onPointerDown={(e) => {
            if (disabled || e.button !== 0 || !e.isPrimary) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            setPreview(at(e));
          }}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId))
              setPreview(at(e));
          }}
          onPointerUp={(e) => {
            if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
            e.currentTarget.releasePointerCapture(e.pointerId);
            setPreview(null);
            if (!disabled) choose(stops[at(e)].value);
          }}
          onLostPointerCapture={() => setPreview(null)}
          onBlur={() => setPreview(null)}
          onKeyDown={(e) => {
            if (disabled) return;
            let next = pos;
            switch (e.key) {
              case "ArrowLeft":
              case "ArrowDown":
                next--;
                break;
              case "ArrowRight":
              case "ArrowUp":
                next++;
                break;
              case "Home":
                next = 0;
                break;
              case "End":
                next = stops.length - 1;
                break;
              case "Enter":
              case " ":
                if (active) choose(active.value);
                break;
              default:
                return;
            }
            e.preventDefault();
            e.stopPropagation();
            setPreview(Math.max(0, Math.min(stops.length - 1, next)));
          }}
        >
          <div className="ai-effort-track" ref={track} aria-hidden>
            <div className="ai-effort-fill" style={{ width: left(pos) }} />
            {stops.map(({ value, label }, i) => (
              <span
                key={value}
                className="ai-effort-stop"
                data-reached={i <= pos || undefined}
                data-active={i === pos || undefined}
                style={{ left: left(i) }}
              >
                {label}
              </span>
            ))}
            {active && (
              <div className="ai-effort-thumb" style={{ left: left(pos) }} />
            )}
          </div>
        </div>
      )}
      {persistent && (
        <IconButton
          variant={current === "persistent" ? "solid" : "soft"}
          color={current === "persistent" ? undefined : "gray"}
          radius="full"
          type="button"
          aria-label="持续"
          data-tip="持续处理长任务"
          aria-pressed={current === "persistent"}
          disabled={disabled}
          onClick={() => choose("persistent")}
        >
          <InfinityIcon size={18} />
        </IconButton>
      )}
    </div>
  );
}
