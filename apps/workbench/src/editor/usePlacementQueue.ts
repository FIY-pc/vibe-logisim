import { useEffect, useRef, useState, useMemo } from "react";
import type {
  CatalogTool,
  Circuit,
  Document,
  Edit,
  Point,
} from "../shared/types";
import type { PlacementState, PlacementTemplate } from "./usePlacement";

export interface PlacementPreview {
  key: number;
  name: string;
  point: Point;
  template: PlacementTemplate;
  /** The revision the placement made, once committed. */
  committed: string | null;
}

interface WirePreview {
  key: number;
  points: Point[];
}

export type PlaceDrawing = (
  revision: string,
  edit: Edit,
  beforeApply: (revision: string) => void,
) => Promise<{ revision: string }>;

/** Commit placements and wire paths in order. The next drag can start at
 * an unacknowledged loose end. A failed edit invalidates subsequent edits,
 * which must never be applied to a different base or circuit. */
export function usePlacementQueue({
  doc,
  circuit,
  place,
  placement,
  onPlace,
  onCancelPlace,
  onError,
}: {
  doc: Document;
  circuit: Circuit;
  place: CatalogTool | null;
  placement: PlacementState;
  onPlace: PlaceDrawing;
  onCancelPlace: () => void;
  onError: (e: unknown) => void;
}) {
  const queue = useRef<{ key: number; revision: string; edit: Edit }[]>([]);
  const placing = useRef(false);
  const queueRevision = useRef<string | null>(null);
  const alive = useRef(true);
  const placeCommand = useRef(onPlace);
  placeCommand.current = onPlace;
  const sequence = useRef(0);
  const ownRevision = useRef<string | null>(null);
  const [wires, setWires] = useState<WirePreview[]>([]);
  const pendingLines = useMemo(
    () =>
      wires.flatMap(({ points }) =>
        points.slice(1).map((to, i) => ({ from: points[i], to })),
      ),
    [wires],
  );
  const [previews, setPreviews] = useState<PlacementPreview[]>([]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      queue.current = [];
    };
  }, []);
  // A committed ghost leaves once the document shows its placement.
  useEffect(() => {
    const shown = (p: PlacementPreview) =>
      p.committed !== null &&
      (p.committed === doc.revision ||
        circuit.components.some(
          (c) =>
            c.name === p.name &&
            c.location.x === p.point.x &&
            c.location.y === p.point.y,
        ));
    if (previews.some(shown))
      setPreviews((previous) => previous.filter((p) => !shown(p)));
  }, [doc.revision, circuit, previews]);
  const drain = async () => {
    if (placing.current) return;
    placing.current = true;
    try {
      while (alive.current && queue.current.length) {
        const item = queue.current[0];
        const next = await placeCommand.current(
          queueRevision.current || item.revision,
          item.edit,
          (revision) => {
            ownRevision.current = revision;
          },
        );
        queueRevision.current = next.revision;
        if (alive.current && item.edit.kind === "wire")
          setWires((previous) =>
            previous.filter(({ key }) => key !== item.key),
          );
        if (alive.current)
          setPreviews((previous) =>
            previous.map((preview) =>
              preview.key === item.key
                ? { ...preview, committed: next.revision }
                : preview.committed
                  ? { ...preview, committed: next.revision }
                  : preview,
            ),
          );
        if (queue.current[0] === item) queue.current.shift();
      }
    } catch (e) {
      const following = queue.current.slice(1);
      const wires = following.filter(({ edit }) => edit.kind === "wire").length;
      const parts = following.length - wires;
      queue.current = [];
      if (alive.current) {
        setPreviews((previous) =>
          previous.filter((preview) => preview.committed),
        );
        setWires([]);
        const message = e instanceof Error ? e.message : String(e);
        onError(
          [
            message,
            ...(parts ? [`后续 ${parts} 个元件未放置`] : []),
            ...(wires ? [`后续 ${wires} 次连线未提交`] : []),
          ].join(" · "),
        );
      }
    } finally {
      placing.current = false;
      queueRevision.current = null;
    }
  };
  const enqueue = (point: Point) => {
    const template = placement.template;
    if (!place || !template || placement.error) return;
    if (
      circuit.components.some(
        (c) =>
          c.name === place.name &&
          c.location.x === point.x &&
          c.location.y === point.y,
      ) ||
      queue.current.some(
        (item) =>
          (item.edit.kind === "place" || item.edit.kind === "placeBuiltin") &&
          item.edit.name === place.name &&
          item.edit.location.x === point.x &&
          item.edit.location.y === point.y,
      )
    ) {
      onError("此位置已有相同元件");
      return;
    }
    const bounds = template.children.find((n) => n.tag === "bounds");
    if (
      bounds &&
      (point.x + Number(bounds.attributes.x) < 0 ||
        point.y + Number(bounds.attributes.y) < 0)
    ) {
      onError("请把整个元件放在坐标原点的右下方");
      return;
    }
    const key = ++sequence.current;
    if (!placing.current && !queue.current.length)
      queueRevision.current = doc.revision;
    queue.current.push({
      key,
      revision: doc.revision,
      edit: {
        ...(template.preview
          ? { kind: "placeBuiltin" as const, library: template.preview.library }
          : { kind: "place" as const, library: place.library || null }),
        name: place.name,
        location: point,
        attributes: { ...placement.attributes },
      },
    });
    setPreviews((previous) => [
      ...previous,
      { key, name: place.name, point, template, committed: null },
    ]);
    if (!placement.repeat) onCancelPlace();
    void drain();
  };
  const commitWire = (points: Point[]) => {
    const key = ++sequence.current;
    queue.current.push({
      key,
      revision: doc.revision,
      edit: { kind: "wire", points },
    });
    setWires((previous) => [...previous, { key, points }]);
    void drain();
  };
  return { previews, enqueue, pendingLines, commitWire, ownRevision };
}
