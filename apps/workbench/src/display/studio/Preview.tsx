import {
  Circle,
  Folder,
  Images,
  ImageOff,
  Minus,
  Square,
  Type,
} from "lucide-react";
import type { DisplayLayer } from "./definition";
import { imageURL, type DisplayProps } from "./DisplaySurface";
import { pictures } from "./designFrame";

export function Thumbnail({
  layer,
  asset,
  images,
}: {
  layer: DisplayLayer;
  asset?: string;
  images: DisplayProps["images"];
}) {
  const Icon =
    layer.kind === "group"
      ? Folder
      : layer.kind === "image"
        ? ImageOff
        : layer.kind === "text"
          ? Type
          : layer.kind === "ellipse"
            ? Circle
            : layer.kind === "line"
              ? Minus
              : Square;
  const keys = layer.kind === "image" ? pictures(layer) : [];
  const url =
    layer.kind === "image"
      ? imageURL(asset ?? (keys.length === 1 ? keys[0] : undefined), images)
      : "";
  return (
    <span aria-hidden="true" className="ds-thumb">
      {url ? <img src={url} alt="" /> : keys.length > 1 ? <Images /> : <Icon />}
    </span>
  );
}
