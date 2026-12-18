import { blankButton, buttonAttributes } from "../peripherals/button";
import { initialPad } from "./mouseLayout";
import { placeDisplay } from "../display/device";
import { mousePlacement, mousePitch, mousePorts } from "../peripherals/mouse";
import { useEffect, useLayoutEffect, useRef, useState, useMemo } from "react";
import type {
  Bounds,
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
  template: PlacementTemplate | null;
  pad?: Bounds;
  /** The revision the placement made, once committed. */
  committed: string | null;
}

interface WaitingPart {
  kind: "waiting";
  name: string;
  location: Point;
  resolve: (
    revision: string,
  ) => Promise<{ template: PlacementTemplate; edit: Edit }>;
}

const withinOrigin = (template: PlacementTemplate, point: Point) => {
  const bounds = template.children.find((n) => n.tag === "bounds");
  return (
    !bounds ||
    (point.x + Number(bounds.attributes.x) >= 0 &&
      point.y + Number(bounds.attributes.y) >= 0)
  );
};
const outside = "请把整个元件放在坐标原点的右下方";

interface WirePreview {
  key: number;
  points: Point[];
}

export type PlaceDrawing = (
  revision: string,
  edit: Edit,
  beforeApply: (revision: string) => void,
  single?: boolean,
) => Promise<{ revision: string }>;

/** Commit placements and wire paths in order. The next drag can start at
 * an unacknowledged loose end. A failed edit invalidates subsequent edits,
 * which must never be applied to a different base or circuit. */
export function usePlacementQueue({
  doc,
  circuit,
  visible,
  place,
  placement,
  onPlace,
  onCancelPlace,
  onError,
}: {
  doc: Document;
  visible: Bounds;
  circuit: Circuit;
  place: CatalogTool | null;
  placement: PlacementState;
  onPlace: PlaceDrawing;
  onCancelPlace: () => void;
  onError: (e: unknown) => void;
}) {
  const queue = useRef<
    {
      key: number;
      revision: string;
      edit: Edit | WaitingPart;
      single?: boolean;
      occupied?: { name: string; points: Point[] };
    }[]
  >([]);
  const placing = useRef(false);
  const queueRevision = useRef<string | null>(null);
  const alive = useRef(true);
  const shownRevision = useRef(doc.revision);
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
  useLayoutEffect(() => {
    shownRevision.current = doc.revision;
  }, [doc.revision]);
  useLayoutEffect(() => {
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
        const base = queueRevision.current || item.revision;
        if (item.edit.kind === "waiting") {
          const { template, edit } = await item.edit.resolve(base);
          if (!alive.current || queue.current[0] !== item) return;
          // A template response can arrive after an unrelated edit. Only
          // accept it on the revision from which we requested the shape.
          if ((ownRevision.current ?? shownRevision.current) !== base)
            throw new Error("电路已更改，请重新放置元件");
          if (!withinOrigin(template, item.edit.location))
            throw new Error(outside);
          item.edit = edit;
          setPreviews((previous) =>
            previous.map((p) => (p.key === item.key ? { ...p, template } : p)),
          );
        }
        const next = await placeCommand.current(
          base,
          item.edit,
          (revision) => {
            ownRevision.current = revision;
          },
          item.single,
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
  const enqueue = (point: Point, drop = false) => {
    const { template, readTemplate } = placement;
    if (!place || (!template && !readTemplate)) return;
    const pad = place.mouse ? initialPad(point, visible) : undefined;
    const display = place.display && placeDisplay(point);
    const name =
      display && display.kind === "place" ? display.name : place.name;
    const points = place.mouse
      ? mousePorts.map((_, i) => ({ x: point.x, y: point.y + i * mousePitch }))
      : [point];
    const taken = (p: Point) =>
      points.some((at) => at.x === p.x && at.y === p.y);
    if (
      circuit.components.some((c) => c.name === name && taken(c.location)) ||
      queue.current.some(
        ({ occupied }) =>
          occupied?.name === name && occupied.points.some(taken),
      )
    ) {
      onError("此位置已有相同元件");
      return;
    }
    if (template && !withinOrigin(template, point)) {
      onError(outside);
      return;
    }
    const key = ++sequence.current;
    // React may not have rendered the answer to the previous pointer-up
    // yet. Only our own acknowledged edit can advance the base in that gap.
    if (!placing.current && !queue.current.length)
      queueRevision.current = ownRevision.current ?? doc.revision;
    const change = (shape: PlacementTemplate): Edit =>
      place.button
        ? {
            kind: "placeBuiltin",
            library: "I/O",
            name: place.name,
            location: point,
            attributes: buttonAttributes(blankButton),
          }
        : display
          ? display
          : place.mouse
            ? mousePlacement(place.library, point, pad)
            : {
                ...(shape.preview
                  ? {
                      kind: "placeBuiltin" as const,
                      library: shape.preview.library,
                    }
                  : { kind: "place" as const, library: place.library || null }),
                name: place.name,
                location: point,
                attributes: placement.attributes,
              };
    queue.current.push({
      key,
      revision: doc.revision,
      single: drop || !placement.repeat,
      occupied: { name, points },
      edit: template
        ? change(template)
        : {
            kind: "waiting",
            name: place.name,
            location: point,
            resolve: async (revision) => {
              const shape = await readTemplate!(revision);
              return { template: shape, edit: change(shape) };
            },
          },
    });
    setPreviews((previous) => [
      ...previous,
      { key, name, point, template, pad, committed: null },
    ]);
    if (!drop && !placement.repeat) onCancelPlace();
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
