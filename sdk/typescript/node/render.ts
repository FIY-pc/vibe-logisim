import { extname } from "node:path";
import type { Drawing } from "./documents.ts";
import type { Circuit } from "./drawing.ts";
import { saveImage, SDKError } from "./pipe.ts";

export type RenderOptions = { circuit?: string | Circuit; scale?: number };

/** File dimensions in pixels and the exact circuit revision used to draw it. */
export type Rendered = {
  circuit: string;
  revision: string;
  format: "png" | "svg";
  width: number;
  height: number;
  notes: string[];
};

export type RenderedFrame = Rendered & {
  run: string;
  engine: "rust";
  ticks: number;
  instance: readonly string[];
};

type Definition = Pick<Rendered, "circuit" | "revision">;
type Frame = Definition &
  Pick<RenderedFrame, "run" | "engine" | "ticks" | "instance">;
type Image = Rendered & Partial<Frame> & { data: string };

export async function renderDefinition(
  owner: Drawing,
  path: string,
  { circuit = owner.main, scale }: RenderOptions,
) {
  const page = typeof circuit === "string" ? owner.circuit(circuit) : circuit;
  owner.check();
  if (!page || !owner.containsDefinition(page))
    throw new SDKError("REFERENCE", "Select a definition from this drawing.");
  return renderImage(owner, path, scale, {
    circuit: page.name,
    revision: owner.revision,
  });
}

export async function renderImage<T extends Definition | Frame>(
  owner: Drawing,
  path: string,
  scale = 2,
  at: T,
): Promise<T & Omit<Rendered, keyof Definition>> {
  const suffix = extname(path).toLowerCase();
  if (suffix !== ".svg" && suffix !== ".png")
    throw new TypeError("Choose a file ending in .png or .svg.");
  if (!Number.isInteger(scale) || scale < 1 || scale > 4)
    throw new RangeError("Scale must be an integer from 1 to 4.");
  const format = suffix === ".svg" ? "svg" : "png";
  const args = { circuit: at.circuit, format, scale };
  const image =
    "run" in at
      ? await owner.raw<Image>("renderRun", {
          ...args,
          run: at.run,
          instance: at.instance,
        })
      : await owner.request<Image>("render", args);
  if (
    image.format !== format ||
    image.circuit !== at.circuit ||
    image.revision !== at.revision ||
    "run" in at !== "run" in image ||
    !Number.isSafeInteger(image.width) ||
    image.width < 1 ||
    !Number.isSafeInteger(image.height) ||
    image.height < 1 ||
    !Array.isArray(image.notes) ||
    !image.notes.every((n) => typeof n === "string") ||
    ("run" in at &&
      (image.run !== at.run ||
        image.engine !== at.engine ||
        image.ticks !== at.ticks ||
        JSON.stringify(image.instance) !== JSON.stringify(at.instance)))
  )
    throw new SDKError("PROTOCOL", "Invalid or stale render response.");
  if (!("run" in at) && owner.revision !== at.revision)
    throw new SDKError(
      "STALE_REVISION",
      "The drawing changed during rendering.",
    );
  await saveImage(path, image.data, format);
  return {
    ...at,
    format,
    width: image.width,
    height: image.height,
    notes: image.notes,
  };
}
