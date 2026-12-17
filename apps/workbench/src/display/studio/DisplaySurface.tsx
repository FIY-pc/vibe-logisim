import { useState, type ComponentProps, type ReactNode } from "react";
import type { DisplayDefinition, DisplayValues } from "./definition";
import { displayFrame, type DisplayItem } from "./frame";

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
  if (layer.kind === "text")
    return (
      <text
        textAnchor={a === "left" ? "start" : a === "right" ? "end" : "middle"}
        y={y + h / 2}
        dominantBaseline="central"
        fill={paint}
        fontFamily="sans-serif"
        fontSize={h}
        fontWeight={layer.bold === false ? 400 : 600}
        xmlSpace="preserve"
      >
        {text}
      </text>
    );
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
  if (layer.kind === "line")
    return (
      <line
        x1={x}
        y1={y}
        x2={x + w}
        y2={y + h}
        stroke={paint}
        strokeWidth={thickness}
      />
    );
  const style = {
    fill: paint,
    stroke: layer.stroke ?? "none",
    strokeWidth: thickness,
  };
  if (layer.kind === "ellipse")
    return (
      <ellipse cx={x + w / 2} cy={y + h / 2} rx={w / 2} ry={h / 2} {...style} />
    );
  return <rect x={x} y={y} width={w} height={h} rx={radius} {...style} />;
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
