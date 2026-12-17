import { useState, type ComponentProps, type ReactNode } from "react";
import type { DisplayDefinition, DisplayValues } from "./definition";
import { displayFrame, shapeTextColor, type DisplayItem } from "./frame";

export interface DisplayProps {
  definition: DisplayDefinition;
  values?: DisplayValues;
  images?: Readonly<Record<string, string | undefined>>;
}
type SurfaceProps = DisplayProps &
  Pick<ComponentProps<"svg">, "x" | "y" | "width" | "height" | "className">;
function Bitmap({
  url,
  w,
  h,
  preserveAspectRatio,
}: { url: string; w: number; h: number } & Pick<
  ComponentProps<"image">,
  "preserveAspectRatio"
>) {
  const [failed, fail] = useState("");
  if (!url || failed === url)
    return (
      <g>
        <rect
          width={w}
          height={h}
          fill="#f7f2e7"
          stroke="#ae7434"
          vectorEffect="non-scaling-stroke"
        />
        <path
          d={"M0 0L" + w + " " + h + "M" + w + " 0L0 " + h}
          stroke="#ae7434"
          vectorEffect="non-scaling-stroke"
        />
      </g>
    );
  return (
    <image
      href={url}
      width={w}
      height={h}
      onError={() => fail(url)}
      preserveAspectRatio={preserveAspectRatio}
    />
  );
}
export function imageURL(
  asset: string | undefined,
  images: DisplayProps["images"],
) {
  return asset && images && Object.hasOwn(images, asset)
    ? (images[asset] ?? "")
    : "";
}
function artwork(
  {
    layer,
    width: w,
    height: h,
    text,
    textSize,
    textColor,
    paint,
    asset,
    thickness,
    radius,
  }: DisplayItem,
  images?: DisplayProps["images"],
) {
  const a = layer.anchor;
  const x = a === "left" ? 0 : a === "right" ? -w : -w / 2;
  const y = a === "top" ? 0 : a === "bottom" ? -h : -h / 2;
  if (layer.kind === "image") {
    const url = imageURL(asset, images);
    const tx = x + (layer.flipX ? w : 0),
      ty = y + (layer.flipY ? h : 0);
    return (
      <g
        transform={
          "translate(" +
          tx +
          " " +
          ty +
          ") scale(" +
          (layer.flipX ? -1 : 1) +
          " " +
          (layer.flipY ? -1 : 1) +
          ")"
        }
        style={{ imageRendering: layer.pixelated ? "pixelated" : "auto" }}
      >
        {!url && (
          <title>{asset ? "缺少图片 · " + asset : "没有对应图片"}</title>
        )}
        <Bitmap
          url={url}
          w={w}
          h={h}
          preserveAspectRatio={
            layer.fit === "stretch"
              ? "none"
              : layer.fit === "cover"
                ? "xMidYMid slice"
                : "xMidYMid meet"
          }
        />
      </g>
    );
  }
  const cx = x + w / 2,
    cy = y + h / 2;
  const anchor = layer.kind === "text" ? a : "center";
  const size = textSize ?? h;
  const halo = layer.kind === "line" && textColor?.startsWith("#");
  const label = text && (
    <text
      textAnchor={
        anchor === "left" ? "start" : anchor === "right" ? "end" : "middle"
      }
      x={cx}
      y={cy}
      dominantBaseline="central"
      fill={textColor ?? paint}
      stroke={halo ? shapeTextColor(textColor) : undefined}
      strokeWidth={halo ? size / 6 : undefined}
      strokeLinejoin={halo ? "round" : undefined}
      paintOrder={halo ? "stroke" : undefined}
      fontFamily="sans-serif"
      fontSize={size}
      fontWeight={layer.bold === false ? 400 : 600}
      xmlSpace="preserve"
    >
      {text}
    </text>
  );
  if (layer.kind === "text") return label;
  const style = {
    fill: paint,
    stroke: layer.stroke ?? "none",
    strokeWidth: thickness,
  };
  return (
    <>
      {layer.kind === "line" ? (
        <line
          x1={x}
          y1={y}
          x2={x + w}
          y2={y + h}
          stroke={paint}
          strokeWidth={thickness}
        />
      ) : layer.kind === "ellipse" ? (
        <ellipse cx={cx} cy={cy} rx={w / 2} ry={h / 2} {...style} />
      ) : (
        <rect x={x} y={y} width={w} height={h} rx={radius} {...style} />
      )}
      {label}
    </>
  );
}

export function drawItem(item: DisplayItem, images?: DisplayProps["images"]) {
  if (item.hidden || item.x === undefined || item.y === undefined) return null;
  return (
    <g
      transform={
        "translate(" + item.x + " " + item.y + ") rotate(" + item.angle + ")"
      }
      opacity={item.opacity}
    >
      {artwork(item, images)}
    </g>
  );
}
export function Screen({
  definition,
  children,
  ...props
}: Omit<SurfaceProps, "values" | "images"> & { children: ReactNode }) {
  const [w, h] = definition.size;
  return (
    <svg
      width="100%"
      height="100%"
      {...props}
      viewBox={"0 0 " + w + " " + h}
      overflow="hidden"
    >
      <svg width={w} height={h} overflow="hidden">
        <rect width={w} height={h} fill="#fff" />
        {children}
      </svg>
    </svg>
  );
}
export function DisplaySurface({
  definition,
  values,
  images,
  ...props
}: SurfaceProps) {
  return (
    <Screen definition={definition} {...props}>
      {displayFrame(definition, values).map((item) => (
        <g key={item.layer.id} data-layer={item.layer.id}>
          {item.issue && <title>{item.issue}</title>}
          {drawItem(item, images)}
        </g>
      ))}
    </Screen>
  );
}
