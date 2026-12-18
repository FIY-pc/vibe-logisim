import { Image as ImagePlaceholder } from "lucide-react";
import { useId, useLayoutEffect, useRef } from "react";
import { useDisplayImage } from "../display/canvas/resources";
import { isComposing } from "../shared/shortcuts";
import type { Document } from "../shared/types";
import type { ButtonDefinition } from "./button";
import { buttonKeyName } from "./buttonKeys";
import "./button.css";

function ink(color: string) {
  const linear = (at: number) => {
    const v = parseInt(color.slice(at, at + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const light = 0.2126 * linear(1) + 0.7152 * linear(3) + 0.0722 * linear(5);
  // White and #192d45 give equal contrast at this relative luminance.
  return light > 0.231 ? "#192d45" : "#fff";
}

function caption(text: string, room: number, maxSize: number) {
  const chars = Array.from(text);
  const em = (c: string) =>
    /[\x00-\x7f]/.test(c) && !/[MW@]/.test(c) ? 0.64 : 1;
  let units = chars.reduce((n, c) => n + em(c), 0);
  const size = Math.max(9, Math.min(maxSize, room / (units || 1)));
  if (units * 9 > room) {
    while (chars.length && (units + 1) * size > room) units -= em(chars.pop()!);
    chars.push("…");
    units++;
  }
  return { text: chars.join(""), size, width: units * size };
}

function ButtonIcon({
  doc,
  path,
  x,
  y,
  size,
  color,
}: {
  doc: Document;
  path: string;
  x: number;
  y: number;
  size: number;
  color: string;
}) {
  const url = useDisplayImage(doc, path);
  if (!url)
    return (
      <ImagePlaceholder x={x} y={y} size={size} color={color} opacity={0.55} />
    );
  return (
    <image
      data-button-icon=""
      href={url}
      x={x}
      y={y}
      width={size}
      height={size}
      preserveAspectRatio="xMidYMid meet"
      style={{ mixBlendMode: "normal" }}
    />
  );
}

export function ButtonFace({
  doc,
  definition,
  pressed,
}: {
  doc: Document;
  definition: ButtonDefinition;
  pressed: boolean;
}) {
  const clip = useId();
  const { width, height, radius, color, label, icon, key } = definition;
  const r = (radius * Math.min(width, height)) / 2;
  // Keep the face and its legend in one fixed frame, including during a press.
  const innerHeight = height - 5;
  const center = height / 2;
  const foreground = ink(color);
  // Keep the shadow off dark lettering. Even a black key needs a light edge.
  const shadow = foreground === "#fff" ? 0.2 : 0.085;
  const title = label || (!icon ? buttonKeyName(key) : "");
  const hint = (label || icon) && buttonKeyName(key);
  const hintSize = Math.min(12, innerHeight * 0.29);
  const y = center - (hint ? Math.min(9, innerHeight * 0.16) : 0);
  const size = icon
    ? Math.min(
        height - (hint ? 29 : 17),
        innerHeight * (hint ? 0.5 : 0.65),
        width * (title ? 0.32 : 0.65),
        64,
      )
    : 0;
  const hintY = Math.max(
    center + Math.min(12, innerHeight * 0.22),
    y + (size + hintSize) / 2 + 2,
  );
  const offset = size && title ? size + 5 : 0;
  const maxSize = Math.min(20, (height - (hint ? 18 : 0)) * 0.48);
  // Keep the top corners of the icon and label inside a round keycap.
  const rise = Math.max(0, r - y + Math.max(size, maxSize) / 2);
  const inset = Math.max(7, r - Math.sqrt(r * r - rise * rise) + 2);
  const main = caption(title, width - 2 * inset - offset, maxSize);
  const outline = { width, height, rx: r };
  return (
    <g data-button-face="" data-pressed={pressed}>
      <clipPath id={clip}>
        <rect {...outline} />
      </clipPath>
      <rect
        {...outline}
        fill={color}
        data-tip={main.text !== title ? title : undefined}
      />
      <g clipPath={`url(#${clip})`} pointerEvents="none">
        <linearGradient id={`${clip}-cap`} x2="0" y2="1">
          <stop stopColor="white" stopOpacity={0.14} />
          <stop offset=".55" stopColor="white" stopOpacity={0.025} />
          <stop offset="1" stopColor="#102240" stopOpacity={0.1} />
        </linearGradient>
        <linearGradient id={`${clip}-rim`} x2="0" y2="1">
          <stop stopColor="white" stopOpacity={0.6} />
          <stop offset=".47" stopColor="white" stopOpacity={0.05} />
          <stop offset=".78" stopColor="#0a1833" stopOpacity={0.12} />
          <stop offset="1" stopColor="#0a1833" stopOpacity={0.32} />
        </linearGradient>
        <rect
          {...outline}
          fill={`url(#${clip}-cap)`}
          stroke={`url(#${clip}-rim)`}
          strokeWidth={4}
        />
        <g className="button-pressed-shading" opacity={pressed ? 1 : 0}>
          <linearGradient id={`${clip}-well`} x2="0" y2="1">
            <stop stopColor="#061127" stopOpacity={0.42} />
            <stop offset=".27" stopColor="#061127" stopOpacity={shadow} />
            <stop offset=".86" stopColor="#061127" stopOpacity={shadow / 2} />
            <stop offset="1" stopColor="white" stopOpacity={0.22} />
          </linearGradient>
          <rect {...outline} fill={color} />
          <rect
            {...outline}
            fill={`url(#${clip}-well)`}
            stroke={`url(#${clip}-well)`}
            strokeWidth={5}
          />
        </g>
        <rect
          {...outline}
          fill="none"
          stroke="#102240"
          strokeOpacity={0.34}
          strokeWidth={1.5}
        />
        {icon && (
          <ButtonIcon
            doc={doc}
            path={icon}
            x={title ? (width - offset - main.width) / 2 : (width - size) / 2}
            y={y - size / 2}
            size={size}
            color={foreground}
          />
        )}
        {title && (
          <text
            x={(width + offset) / 2}
            y={y}
            fill={foreground}
            fontSize={main.size}
            fontWeight={600}
            dominantBaseline="central"
            textAnchor="middle"
          >
            {main.text}
          </text>
        )}
        {hint && (
          <text
            x={width / 2}
            y={hintY}
            fill={foreground}
            opacity={0.87}
            fontSize={hintSize}
            dominantBaseline="central"
            textAnchor="middle"
          >
            {hint}
          </text>
        )}
      </g>
    </g>
  );
}

export function ButtonLabelEditor({
  definition: { width, height, label },
  scale = 1,
  onFinish,
}: {
  definition: ButtonDefinition;
  scale?: number;
  onFinish: (label?: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const span = Math.max(90, width * scale - 6);
  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true });
    input.current?.select();
  }, []);
  return (
    <foreignObject
      transform={`translate(${width / 2} ${height / 2}) scale(${1 / scale})`}
      x={-span / 2}
      y={-19}
      width={span}
      height={38}
      pointerEvents="all"
      onPointerDown={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
      onCopy={(e) => e.stopPropagation()}
      onCut={(e) => e.stopPropagation()}
      onPaste={(e) => e.stopPropagation()}
    >
      <input
        ref={input}
        className="button-label-editor"
        aria-label="按钮文字"
        maxLength={18}
        defaultValue={label}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (isComposing(e.nativeEvent)) return;
          if (e.key !== "Escape" && e.key !== "Enter") return;
          e.preventDefault();
          if (e.key === "Escape") e.currentTarget.value = label;
          const canvas = e.currentTarget.closest<HTMLElement>(".canvas");
          e.currentTarget.blur();
          canvas?.focus({ preventScroll: true });
        }}
        onKeyUp={(e) => e.stopPropagation()}
        onBlur={(e) => {
          const next = e.currentTarget.value;
          onFinish(next === label ? undefined : next);
        }}
      />
    </foreignObject>
  );
}
