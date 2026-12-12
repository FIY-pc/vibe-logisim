import type { Component, Document } from "../shared/types";
import { libraryDescriptor } from "./componentLabels";

/** Show the same compatibility risk while placing a tool or inspecting it.
 * An external library can also offer a part named 7402. */
export function PartWarning({
  doc,
  part,
}: {
  doc?: Document | null;
  part: Pick<Component, "library" | "name"> | null;
}) {
  if (
    !doc ||
    part?.name !== "7402" ||
    libraryDescriptor(doc, part.library) !== "#TTL"
  )
    return null;
  return (
    <p className="part-warning" role="status">
      7402 的输出脚在 2.15 和 2.16
      中位置不同。请用交付版本接线和验证。需要跨版本时，可改用普通或非门。
    </p>
  );
}
