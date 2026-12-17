import { DefinitionButton, InputsButton } from "./DefinitionDialog";
import { Resolution } from "./Resolution";
import { MouseControl } from "./MouseControl";
import { mouseGroups } from "../../peripherals/mouse";
import { useContext, useMemo } from "react";
import { ChevronRight, Maximize2, Pencil } from "lucide-react";
import { useEditor, useSimulation, useView } from "../../app/hooks";
import { useWorkbench } from "../../app/provider";
import { Button, IconButton } from "../../design/ui";
import { tip } from "../../shared/Tooltips";
import "./inspector.css";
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
  const {
    bounds: b,
    ports,
    labels,
    screen: area,
  } = useMemo(() => displaySymbol(device ?? undefined), [device]);
  const select = useEditor((s) => s.tool === "select");
  const running = useSimulation((s) => s.frame?.clock.running);
  let hint;
  if (!definition) hint = "画面定义无效";
  else if (!part) hint = "显示器";
  else if (!definition.layers.length)
    hint = select && !preview ? "双击编辑画面" : "空白显示器";
  else if (!running && !displayFrame(definition, values).some(drawn)) {
    const waiting =
      definition.inputs.length && Object.values(values).every((v) => v == null);
    hint = waiting ? "等待输入" : "本帧无可见图层";
  }
  // Prefer the free strip below the picture while leaving the last pin clear.
  const footer = b.y + b.height - area.y - area.height >= 20 && b.width >= 162;
  return (
    <g
      transform={`translate(${at.x},${at.y})`}
      pointerEvents="none"
      data-display={part?.id}
      opacity={part ? 1 : 0.65}
    >
      <rect
        x={b.x + 4}
        y={b.y + 1}
        width={b.width - 5}
        height={b.height - 2}
        rx={3}
        fill="#f3f6fa"
        stroke="#26384c"
        strokeWidth={1.4}
      />
      {definition && (
        <>
          <rect
            x={area.x - 0.5}
            y={area.y - 0.5}
            width={area.width + 1}
            height={area.height + 1}
            fill="white"
            stroke="#98a8bb"
            strokeWidth={1}
          />
          <DisplaySurface
            {...area}
            definition={definition}
            values={values}
            images={images}
          />
        </>
      )}
      {hint && (
        <text
          x={footer ? b.width - 9 : area.x + area.width / 2}
          y={footer ? b.y + b.height - 11 : area.y + area.height / 2}
          dominantBaseline="central"
          textAnchor={footer ? "end" : "middle"}
          fill={definition ? "#53647a" : "#ae342c"}
          fontSize={11}
        >
          {hint}
        </text>
      )}
      {ports.map(({ x, y }, i) => {
        const name = device?.inputs[i]?.name;
        if (!name) return null;
        const { text, width } = labels[i];
        return (
          <g key={i} transform={`translate(${x},${y})`}>
            <path d="M0 0H5" stroke="#162539" strokeWidth={1.6} />
            <circle
              r="2.3"
              fill={values[name] != null ? "#168350" : "#172338"}
            />
            <text
              x="9"
              y="3.5"
              fontSize="10"
              pointerEvents={text !== name ? "visiblePainted" : undefined}
              fill="#23354c"
              textLength={width}
              lengthAdjust="spacingAndGlyphs"
            >
              {text !== name && <title>{name}</title>}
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
  const area = displaySymbol(definition).screen;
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
      <div className="panel-heading">
        显示器
        <div>
          <DefinitionButton part={part} definition={definition} />
          {definition && (
            <IconButton
              aria-label="放大查看"
              {...tip("放大查看")}
              onClick={() =>
                actions.editor.openDisplay(view, part.id, "inspect")
              }
            >
              <Maximize2 />
            </IconButton>
          )}
        </div>
      </div>
      <div className="inspector-content display-properties">
        {definition ? (
          <>
            <Button
              className="display-edit"
              variant="soft"
              aria-label="编辑画面"
              onClick={() => actions.editor.openDisplay(view, part.id, "edit")}
            >
              <Pencil />
              编辑画面
              <ChevronRight />
            </Button>
            <Resolution
              key={definition.size.join(",")}
              definition={definition}
              part={part}
            />
            <InputsButton part={part} definition={definition} />
            <ScreenMouse part={part} definition={definition} />
            {!!definition.inputs.length && (
              <details
                className="display-readings"
                onToggle={({ currentTarget }) => {
                  if (currentTarget.open)
                    currentTarget.scrollIntoView({ block: "nearest" });
                }}
              >
                <summary>输入读数</summary>
                <table className="pin-table" aria-label="显示器接收的输入值">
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
                          <code {...tip(values[name])}>
                            {received(values[name])}
                          </code>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </details>
            )}
          </>
        ) : (
          <p className="property-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </>
  );
}
