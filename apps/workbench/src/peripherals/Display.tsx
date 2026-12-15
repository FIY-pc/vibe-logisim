import { createContext, useContext } from "react";
import type { View } from "../app/view";
import { useView, useSimulation } from "../app/hooks";
import { live, mirrored } from "../simulation/store";
import type { Component, Point } from "../shared/types";
import {
  type PictureDevice,
  type Axes,
  coordinates,
  pictureData,
  pictureTitle,
  initialPicture,
} from "./picture";

export const PictureView = createContext<View | null>(null);
export function usePictureInputs(id: string) {
  const active = useView();
  const view = useContext(PictureView) ?? active;
  return useSimulation((s) =>
    !s.frame?.clock.pending &&
    !s.frame?.clock.oscillating &&
    !s.frame?.clock.failure
      ? (live(s, view) ? s.components : mirrored(s, view)?.components)?.[id]
          ?.axes
      : undefined,
  );
}

// Both views share the same logical raster. The caller supplies only its
// viewport and the native sample from the correct circuit instance.
export function Display({
  data,
  axes,
  canvas = false,
}: {
  data: PictureDevice | null;
  axes?: Axes;
  canvas?: boolean;
}) {
  const [x, y] = data ? coordinates(data, axes) : [null, null];
  const message = !data
    ? "图片属性无效"
    : !data.image
      ? "在属性中选图"
      : x === null || y === null
        ? "坐标未知"
        : x < 0 || y < 0 || x > 320 || y > 180
          ? "超出画面"
          : "";
  return (
    <svg
      role="img"
      className="device-display"
      aria-label={message || "图片坐标 (" + x + ", " + y + ")"}
      x={canvas ? 22 : 0}
      y={canvas ? -40 : 0}
      width={canvas ? 160 : "100%"}
      height={canvas ? 90 : "100%"}
      viewBox="0 0 320 180"
      overflow="hidden"
    >
      <rect width="320" height="180" fill="#f0f4fa" rx="5" />
      {data?.background && (
        <image
          href={data.background}
          width="320"
          height="180"
          preserveAspectRatio="xMidYMid slice"
        />
      )}
      {data?.image && x !== null && y !== null && (
        <image
          data-sprite=""
          href={data.image}
          x={x - data.size / 2}
          y={y - data.size / 2}
          width={data.size}
          height={data.size}
          preserveAspectRatio="xMidYMid meet"
        />
      )}
      {message && (
        <text textAnchor="middle" x="160" y="96" fontSize="18" fill="#495873">
          {message}
        </text>
      )}
    </svg>
  );
}

export function CanvasDisplay({ part, at }: { part?: Component; at: Point }) {
  const axes = usePictureInputs(part?.id ?? "");
  const title = part ? pictureTitle(part)! : "图片显示器";
  const data = part ? pictureData(part) : initialPicture;
  return (
    <g
      transform={`translate(${at.x},${at.y})`}
      pointerEvents="none"
      opacity={part ? 1 : 0.65}
      data-picture-device={part?.id}
    >
      <rect
        x="2"
        y="-44"
        width="184"
        height="98"
        rx="5"
        fill="white"
        stroke="#222d41"
        strokeWidth="1.6"
      />
      <text x="94" y="-48" fill="#1f2937" fontSize="11" textAnchor="middle">
        {title.length > 16 ? title.slice(0, 15) + "…" : title}
      </text>
      <Display data={data} axes={axes} canvas />
      {["X", "Y"].map((label, i) => (
        <g key={label} transform={"translate(0," + i * 10 + ")"}>
          <path d="M0 0H7" stroke="#182338" strokeWidth="1.5" />
          <circle r="2.1" fill={axes?.[i] != null ? "#147d43" : "#182338"} />
          <text x="10" y="3.2" fontSize="9.5" fontWeight="600" fill="#24324a">
            {label}
          </text>
        </g>
      ))}
    </g>
  );
}
