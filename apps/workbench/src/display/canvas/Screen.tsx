import { DefinitionButton } from "./DefinitionDialog";
import { Resolution } from "./Resolution";
import { MouseControl } from "./MouseControl";
import { mouseGroups } from "../../peripherals/mouse";
import { useContext, useMemo } from "react";
import { Maximize2, Pencil } from "lucide-react";
import { useSimulation, useView } from "../../app/hooks";
import { useWorkbench } from "../../app/provider";
import { Button } from "../../design/ui";
import { PictureView } from "../../peripherals/Display";
import { live, mirrored } from "../../simulation/store";
import type { Component, Document, Point } from "../../shared/types";
import {
  blankDisplay,
  displayDefinition,
  displaySymbol,
  displayValues,
} from "../device";
import {
  DisplaySurface,
  displayFrame,
  parseDisplay,
  type DisplayDefinition,
} from "../studio";
import { useDisplayResources } from "./resources";
import { drawn } from "../studio/designFrame";

// The device understands the electrical interface. Only the studio can
// validate every layer and expression. Never replace a bad drawing on read.
export function useScreen(part?: Component, preview = false) {
  const current = useView();
  const view = useContext(PictureView) ?? current;
  const component = useSimulation((s) => {
    if (
      !part ||
      preview ||
      s.frame?.clock.pending ||
      s.frame?.clock.oscillating ||
      s.frame?.clock.failure
    )
      return;
    return (live(s, view) ? s.components : mirrored(s, view)?.components)?.[
      part.id
    ];
  });
  const parsed = useMemo(() => {
    const device = part ? displayDefinition(part) : blankDisplay();
    try {
      const definition = parseDisplay(JSON.stringify(device));
      return { definition, device };
    } catch (error) {
      return {
        definition: null,
        device,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }, [part]);
  const values = useMemo(
    () =>
      parsed.definition ? displayValues(parsed.definition, component) : {},
    [parsed, component],
  );
  return { ...parsed, values };
}

export function screenArea(definition: DisplayDefinition) {
  const { bounds: b } = displaySymbol(definition);
  const w = b.width - 42,
    h = b.height - 12;
  const scale = Math.min(w / definition.size[0], h / definition.size[1]);
  const width = scale * definition.size[0],
    height = scale * definition.size[1];
  return {
    x: b.x + 36 + (w - width) / 2,
    y: b.y + 6 + (h - height) / 2,
    width,
    height,
  };
}

export function Screen({
  doc,
  part,
  at,
  preview,
}: {
  doc: Document;
  part?: Component;
  at: Point;
  preview?: boolean;
}) {
  const { definition, values, device } = useScreen(part, preview);
  const { images } = useDisplayResources(doc, definition);
  const { bounds: b, ports } = displaySymbol(device ?? undefined);
  const area = definition && screenArea(definition);
  const waiting =
    definition &&
    definition.layers.length > 0 &&
    definition.inputs.length > 0 &&
    Object.values(values).every((v) => v == null) &&
    !displayFrame(definition, values).some(drawn);
  return (
    <g
      transform={`translate(${at.x},${at.y})`}
      pointerEvents="none"
      data-display={part?.id}
      opacity={part ? 1 : 0.65}
    >
      <rect
        x={b.x + 5}
        y={b.y + 1}
        width={b.width - 6}
        height={b.height - 2}
        rx={5}
        fill="#26364b"
        stroke="#10243a"
        strokeWidth={1.5}
      />
      {definition && area && (
        <>
          <rect {...area} fill="#fff" />
          <DisplaySurface
            {...area}
            definition={definition}
            values={values}
            images={images}
          />
        </>
      )}
      {!definition || !definition.layers.length || waiting ? (
        <text
          x={b.x + b.width / 2 + 14}
          y={b.y + b.height / 2 + 4}
          textAnchor="middle"
          fill={definition ? "#415975" : "white"}
          fontSize={12}
        >
          {!definition
            ? "画面定义无效"
            : waiting
              ? definition.layers.length + " 个图层 · 双击编辑"
              : part
                ? "双击编辑画面"
                : "显示器"}
        </text>
      ) : null}
      {ports.map(({ x, y }, i) => {
        const name = device?.inputs[i]?.name;
        if (!name) return null;
        const text = name.length > 3 ? name.slice(0, 2) + "…" : name;
        return (
          <g key={i} transform={`translate(${x},${y})`}>
            <path d="M0 0H7" stroke="#162539" strokeWidth={2} />
            <circle
              r="2.5"
              fill={values[name] != null ? "#168350" : "#172338"}
            />
            <text
              x="9"
              y="3.5"
              fontSize="10"
              fill="white"
              textLength={text.length > 2 ? 23 : undefined}
              lengthAdjust="spacingAndGlyphs"
            >
              {text}
            </text>
          </g>
        );
      })}
    </g>
  );
}

export function ScreenMouse({
  part,
  definition,
  enlarged = false,
}: {
  part: Component;
  definition: DisplayDefinition;
  enlarged?: boolean;
}) {
  const { doc, circuit } = useView();
  if (!doc || !circuit) return null;
  const area = screenArea(definition);
  return mouseGroups(doc, circuit.components).map((group, i, groups) => (
    <MouseControl
      key={group.x.id}
      group={group}
      label={
        groups.length > 1
          ? "启用 " + (group.data.label || "鼠标 " + (i + 1))
          : "启用鼠标"
      }
      area={
        enlarged
          ? "zoom"
          : {
              ...area,
              x: part.location.x + area.x,
              y: part.location.y + area.y,
            }
      }
    />
  ));
}

function received(bits: string | null) {
  if (!bits) return "—";
  if (bits.length <= 8 || !/^[01]+$/.test(bits)) return bits;
  return (
    "0x" +
    parseInt(bits, 2)
      .toString(16)
      .toUpperCase()
      .padStart(Math.ceil(bits.length / 4), "0")
  );
}

export function DisplayInspector({ part }: { part: Component }) {
  const view = useView();
  const { actions } = useWorkbench();
  const { definition, values, error } = useScreen(part);
  return (
    <>
      <div className="panel-heading">显示器</div>
      <div className="inspector-content display-properties">
        {definition ? (
          <>
            <div className="display-buttons">
              <Button
                onClick={() =>
                  actions.editor.openDisplay(view, part.id, "edit")
                }
              >
                <Pencil size={14} />
                编辑画面
              </Button>
              <Button
                variant="soft"
                color="gray"
                onClick={() =>
                  actions.editor.openDisplay(view, part.id, "inspect")
                }
              >
                <Maximize2 size={14} />
                放大查看
              </Button>
            </div>
            {definition.layers.length > 0 &&
              !displayFrame(definition, values).some(drawn) && (
                <small>
                  {definition.layers.length} 个图层 ·{" "}
                  {Object.values(values).every((v) => v == null)
                    ? "等待输入"
                    : "当前无可见内容"}
                </small>
              )}
            <Resolution
              key={definition.size.join(",")}
              definition={definition}
              part={part}
            />
            <ScreenMouse part={part} definition={definition} />
            {!!definition.inputs.length && (
              <table className="pin-table">
                <thead>
                  <tr>
                    <th>输入</th>
                    <th>位宽</th>
                    <th>已接收</th>
                  </tr>
                </thead>
                <tbody>
                  {definition.inputs.map(({ name, width }) => (
                    <tr key={name}>
                      <td>{name}</td>
                      <td>{width}</td>
                      <td>
                        <code title={values[name] ?? undefined}>
                          {received(values[name])}
                        </code>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {definition.update !== "live" && (
              <p className="muted">{definition.update.onChange} 变化时接收</p>
            )}
          </>
        ) : (
          <p className="property-error" role="alert">
            {error}
          </p>
        )}
        <DefinitionButton part={part} definition={definition} />
      </div>
    </>
  );
}
