import type { Component, Document } from "../shared/types";
import { libraryDescriptor } from "./componentLabels";

type Part =
  (Pick<Component, "library" | "name"> & { builtin?: "TTL" | "I/O" }) | null;
export const pinoutWarning =
  "7402 的输出脚在 2.15 和 2.16 中位置不同。请用交付版本接线和验证。需要跨版本时，可改用普通或非门。";
/** An external library can also offer a part named 7402. */
export const differentPinout = (doc: Document | null | undefined, part: Part) =>
  !!doc &&
  part?.name === "7402" &&
  (part.builtin === "TTL" || libraryDescriptor(doc, part.library) === "#TTL");

export function PartWarning({
  doc,
  part,
}: {
  doc?: Document | null;
  part: Part;
}) {
  if (!differentPinout(doc, part)) return null;
  return (
    <p className="part-warning" role="status">
      {pinoutWarning}
    </p>
  );
}
