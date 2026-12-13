import { useEffect, useRef, useState } from "react";
import {
  Focus,
  Maximize,
  MousePointerClick,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { IconButton } from "../design/ui";
import type { LogicArea } from "../generated/LogicArea";
import type { LogicPreview } from "../generated/LogicPreview";
import { tip } from "../shared/Tooltips";
import { command } from "../shared/transport";
import type { LogicTarget } from "./store";

function areaStyle(r: LogicArea) {
  return {
    left: r.x * 100 + "%",
    top: r.y * 100 + "%",
    width: r.width * 100 + "%",
    height: r.height * 100 + "%",
  };
}

// Aim for a 24px target on a fitted diagram. For each pair of pins,
// split the free space on their separating axis. Expansion can never
// steal a neighbouring pin, even after the window is resized.
function switchStyle(r: LogicArea, pins: LogicArea[]) {
  const x = r.x + r.width / 2,
    y = r.y + r.height / 2;
  let width = 2 * Math.min(x, 1 - x),
    height = 2 * Math.min(y, 1 - y);
  for (const p of pins) {
    if (p === r) continue;
    const dx = Math.abs(x - p.x - p.width / 2) - (r.width + p.width) / 2;
    const dy = Math.abs(y - p.y - p.height / 2) - (r.height + p.height) / 2;
    if (dx >= dy) width = Math.min(width, r.width + dx);
    else height = Math.min(height, r.height + dy);
  }
  const size = (actual: number, free: number) =>
    "clamp(" + actual * 100 + "%, 24px, " + Math.max(free, actual) * 100 + "%)";
  return {
    left: x * 100 + "%",
    top: y * 100 + "%",
    width: size(r.width, width),
    height: size(r.height, height),
    transform: "translate(-50%, -50%)",
  };
}

const maxZoom = 20;
export function LogicPicture({
  image,
  alt,
  focusLabel = "定位新增元件",
  areas = [],
  switches,
  pending,
}: {
  image: string;
  alt?: string;
  focusLabel?: string;
  areas?: LogicPreview["highlights"];
  switches?: {
    names: string[];
    bounds: LogicPreview["inputAreas"];
    row: number;
    disabled: boolean;
    toggle: (mask: number) => void;
  };
  pending?: boolean;
}) {
  const [zoom, setZoom] = useState(1);
  const [ratio, setRatio] = useState(1);
  const frame = useRef<HTMLDivElement>(null);
  const paper = useRef<HTMLDivElement>(null);
  function zoomBy(factor: number) {
    const box = frame.current,
      page = paper.current;
    if (!box || !page) return;
    const view = box.getBoundingClientRect(),
      size = page.getBoundingClientRect();
    const x = (view.left + box.clientWidth / 2 - size.left) / size.width;
    const y = (view.top + box.clientHeight / 2 - size.top) / size.height;
    center(zoom * factor, x, y);
  }
  function focusAreas(targets: LogicArea[]) {
    const box = frame.current,
      page = paper.current;
    if (!box || !page || !targets.length) return;
    const x = Math.min(...targets.map((r) => r.x));
    const y = Math.min(...targets.map((r) => r.y));
    const right = Math.max(...targets.map((r) => r.x + r.width));
    const bottom = Math.max(...targets.map((r) => r.y + r.height));
    const size = page.getBoundingClientRect();
    const level =
      zoom *
      Math.min(
        (box.clientWidth - 32) / (size.width * (right - x)),
        (box.clientHeight - 32) / (size.height * (bottom - y)),
      );
    center(level, (x + right) / 2, (y + bottom) / 2);
  }
  function center(level: number, x: number, y: number) {
    setZoom(Math.max(1, Math.min(maxZoom, level)));
    requestAnimationFrame(() => {
      const box = frame.current,
        page = paper.current;
      if (!box || !page) return;
      const current = page.getBoundingClientRect(),
        view = box.getBoundingClientRect();
      box.scrollBy(
        current.left - view.left + current.width * x - box.clientWidth / 2,
        current.top - view.top + current.height * y - box.clientHeight / 2,
      );
    });
  }
  return (
    <div className="logic-picture-frame">
      <div className="logic-picture" ref={frame} aria-busy={pending}>
        <div
          className="logic-paper"
          ref={paper}
          style={{ width: `min(${100 * zoom}cqw, ${100 * ratio * zoom}cqh)` }}
        >
          <img
            src={image}
            alt={
              alt ??
              (switches
                ? areas.length
                  ? "生成后的电路，已框出新增元件"
                  : "相同输入下的原电路"
                : "原电路的静态图")
            }
            onLoad={({ currentTarget: img }) =>
              setRatio(img.naturalWidth / img.naturalHeight)
            }
          />
          {areas.map((r, index) => (
            <span key={index} aria-hidden style={areaStyle(r)} />
          ))}
          {switches?.bounds.map((bounds, i) => {
            const name = switches.names[i];
            const mask = 1 << (switches.names.length - 1 - i);
            const high = Boolean(switches.row & mask);
            return (
              <button
                type="button"
                key={name}
                className="logic-switch"
                style={switchStyle(bounds, switches.bounds)}
                aria-label={"切换图中输入 " + name}
                aria-pressed={high}
                disabled={switches.disabled}
                {...tip(name + " = " + Number(high) + " · 点击切换")}
                onClick={() => switches.toggle(mask)}
              />
            );
          })}
        </div>
      </div>
      <div className="logic-zoom" role="group" aria-label="视图">
        {switches && switches.bounds.length > 0 && (
          <IconButton
            aria-label="定位输入引脚"
            {...tip("放大输入引脚")}
            onClick={() => focusAreas(switches.bounds)}
          >
            <MousePointerClick />
          </IconButton>
        )}
        {!!areas.length && (
          <IconButton
            aria-label={focusLabel}
            {...tip(focusLabel)}
            onClick={() => focusAreas(areas)}
          >
            <Focus />
          </IconButton>
        )}
        <IconButton
          aria-label="缩小预览"
          {...tip("缩小")}
          disabled={zoom <= 1}
          onClick={() => zoomBy(1 / 1.5)}
        >
          <ZoomOut />
        </IconButton>
        <IconButton
          aria-label="预览适合窗口"
          {...tip("适合窗口")}
          onClick={() => setZoom(1)}
        >
          <Maximize />
        </IconButton>
        <IconButton
          aria-label="放大预览"
          {...tip("放大")}
          disabled={zoom >= maxZoom}
          onClick={() => zoomBy(1.5)}
        >
          <ZoomIn />
        </IconButton>
      </div>
    </div>
  );
}

/** Clicking a pin requests a picture, never a change to the live run.
 * Keep the current image and switch values together while a newer frame
 * is loading. A late reply cannot replace a more recent selection. */
export function TrialPicture({
  target,
  preview,
  before,
  row,
  choose,
  disabled,
}: {
  target: LogicTarget;
  preview: LogicPreview;
  before: boolean;
  row: number;
  choose: (row: number) => void;
  disabled: boolean;
}) {
  const { id, revision, circuit } = target;
  const [painted, setPainted] = useState<{
    row: number;
    before: boolean;
    image: string;
  }>();
  const [failure, setFailure] = useState<{
    row: number;
    before: boolean;
    message: string;
  }>();
  const frame =
    row !== 0 && painted?.before === before
      ? painted
      : {
          row: 0,
          image: (before && preview.previousImage) || preview.image,
        };
  const error =
    failure?.before === before && failure?.row === row ? failure.message : "";
  const pending = row !== frame.row && !error;
  useEffect(() => {
    if (!pending) return;
    let disposed = false;
    const scheduled = requestAnimationFrame(() => {
      void command<string>({
        op: "logicRender",
        id,
        revision,
        circuit,
        preview_id: preview.previewId,
        row,
        before,
      })
        .then(async (image) => {
          if (disposed) return;
          const next = new Image();
          next.src = image;
          await next.decode();
          if (!disposed) {
            setFailure(undefined);
            setPainted({ row, before, image });
          }
        })
        .catch((e) => {
          if (!disposed)
            setFailure({
              row,
              before,
              message: e instanceof Error ? e.message : String(e),
            });
        });
    });
    return () => {
      disposed = true;
      cancelAnimationFrame(scheduled);
    };
  }, [pending, id, revision, circuit, preview.previewId, row, before]);
  return (
    <>
      {error && <div role="alert">未能切换图中的输入。{error}</div>}
      <LogicPicture
        image={frame.image}
        areas={!before && preview.previousImage ? preview.highlights : []}
        pending={pending}
        switches={{
          names: preview.check.inputPins,
          bounds: preview.inputAreas,
          row: frame.row,
          disabled,
          toggle: (mask) => {
            setFailure(undefined);
            choose((error ? frame.row : row) ^ mask);
          },
        }}
      />
    </>
  );
}
