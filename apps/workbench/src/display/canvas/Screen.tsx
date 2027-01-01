import { DefinitionButton, InputsButton } from "./DefinitionDialog";
import { Resolution } from "./Resolution";
import { createContext, useContext, useMemo } from "react";
import { ChevronRight, Maximize2, Pencil } from "lucide-react";
import { useEditor, useSimulation, useView } from "../../app/hooks";
import { useWorkbench } from "../../app/provider";
import { Button, IconButton } from "../../design/ui";
import { tip } from "../../shared/Tooltips";
import "./inspector.css";
import type { View } from "../../app/view";
import { live, mirrored } from "../../simulation/store";
import type { Component, Document, Point } from "../../shared/types";
import {
  blankDisplay,
  CUSTOM_PANEL_LABEL,
  displayDefinition,
  displayLabel,
  displaySymbol,
  displayValues,
  isVramDisplay,
} from "../device";
import { vramScreens, type VramKind } from "../vram";
import { VramSurface } from "./VramSurface";
import { VramInspector } from "./VramInspector";
import { DisplaySurface, displayFrame, parseDisplay } from "../studio";
import { useDisplayResources } from "./resources";
import { drawn } from "../studio/designFrame";
import type { ScreenPlacement } from "../screenLayout";
import { ScreenSelection } from "./ScreenSelection";

export const ScreenView = createContext<View | null>(null);

// The device understands the electrical interface. Only the studio can
// validate every layer and expression. Never replace a bad drawing on read.
export function useScreen(part?: Component, preview = false, kind?: VramKind) {
  const current = useView();
  const view = useContext(ScreenView) ?? current;
  const component = useSimulation((s) => {
    if (
      !part ||
      preview ||
      (!isVramDisplay(part) &&
        (s.frame?.clock.pending ||
          s.frame?.clock.oscillating ||
          s.frame?.clock.failure))
    )
      return;
    return (live(s, view) ? s.components : mirrored(s, view)?.components)?.[
      part.id
    ];
  });
  const parsed = useMemo(() => {
    const device = part ? displayDefinition(part) : blankDisplay(kind);
    if (device?.vram) return { definition: null, device };
    if (part && isVramDisplay(part))
      return {
        definition: null,
        device,
        error: "显存屏定义无效，请检查尺寸、格式和五个输入端。",
      };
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
  }, [part, kind]);
  const values = useMemo(() => {
    if (parsed.device?.vram)
      return Object.fromEntries(
        parsed.device.inputs.map(({ name, width }, i) => {
          const bits = component?.ports[i];
          return [
            name,
            bits?.length === width && /^[01xE]+$/.test(bits) ? bits : null,
          ];
        }),
      );
    return parsed.definition ? displayValues(parsed.definition, component) : {};
  }, [parsed, component]);
  const frame =
    component && "vram" in component && typeof component.vram === "string"
      ? component.vram
      : undefined;
  return { ...parsed, values, frame };
}

export function Screen({
  doc,
  part,
  kind,
  at,
  preview,
  position,
  selection,
}: {
  doc: Document;
  part?: Component;
  kind?: VramKind;
  at: Point;
  preview?: boolean;
  position?: ScreenPlacement;
  selection?: { scale: number; resize: boolean };
}) {
  const { definition, values, device, frame } = useScreen(part, preview, kind);
  const { images } = useDisplayResources(doc, definition);
  const {
    dock,
    ports,
    labels,
    screen: area,
  } = useMemo(
    () => displaySymbol(device ?? undefined, position),
    [device, position],
  );
  const select = useEditor((s) => s.tool === "select");
  const running = useSimulation((s) => s.frame?.clock.running);
  let hint: string | undefined;
  if (device?.vram) {
    if (!part) hint = vramScreens[device.vram.kind].label;
  } else if (!definition) hint = "画面定义无效";
  else if (!part) hint = CUSTOM_PANEL_LABEL;
  else if (!definition.layers.length)
    hint = select && !preview ? "双击编辑画面" : "空白面板";
  else if (!running && !displayFrame(definition, values).some(drawn)) {
    const waiting =
      definition.inputs.length && Object.values(values).every((v) => v == null);
    hint = waiting ? "等待输入" : "本帧无可见图层";
  }
  const fontSize = Math.min(
    11,
    area.height * 0.55,
    area.width / ((hint?.length ?? 0) + 1),
  );
  return (
    <g
      transform={`translate(${at.x},${at.y})`}
      pointerEvents="none"
      data-display={part?.id}
      opacity={part ? 1 : 0.65}
    >
      {selection && dock && (
        <line
          x1={dock.width / 2}
          y1={dock.y + dock.height / 2}
          x2={area.x + area.width / 2}
          y2={area.y + area.height / 2}
          stroke="var(--accent)"
          strokeDasharray={3 / selection.scale}
          strokeWidth={1 / selection.scale}
        />
      )}
      {dock && (
        <rect
          data-display-dock=""
          pointerEvents={part && !preview ? "all" : "none"}
          cursor={selection?.resize ? "grab" : undefined}
          x={dock.x + 4}
          y={dock.y}
          width={dock.width - 4}
          height={dock.height}
          rx={2.5}
          fill="#eff3f8"
          stroke={selection ? "var(--accent)" : "#43556b"}
          strokeWidth={selection ? 1.5 / selection.scale : 1}
        />
      )}
      <rect
        {...area}
        data-display-face=""
        pointerEvents={part && !preview ? "all" : "none"}
        cursor={selection?.resize ? "move" : undefined}
        fill="white"
        style={{ filter: "drop-shadow(0 1px 3px rgb(25 43 70 / 17%))" }}
      />
      {device?.vram && (
        <VramSurface screen={device.vram} frame={frame} area={area} />
      )}
      {definition && (
        <DisplaySurface
          {...area}
          definition={definition}
          values={values}
          images={images}
        />
      )}
      {hint && (
        <text
          x={area.x + area.width / 2}
          y={area.y + area.height / 2}
          dominantBaseline="central"
          textAnchor="middle"
          fill={device?.vram ? "#fff" : definition ? "#53647a" : "#ae342c"}
          fontSize={fontSize}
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
      {selection && (
        <ScreenSelection
          {...selection}
          area={area}
          resize={selection.resize && !!(definition || device?.vram)}
        />
      )}
    </g>
  );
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
  const { definition, device, values, error } = useScreen(part);
  const screen = device?.vram;
  const inputs = definition?.inputs ?? (screen && device.inputs);
  const label = displayLabel(part);
  return (
    <>
      <div className="panel-heading">
        {label}
        <div>
          {!isVramDisplay(part) && (
            <DefinitionButton part={part} definition={definition} />
          )}
          {(definition || screen) && (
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
        {screen ? (
          <VramInspector key={view.scope} part={part} screen={screen} />
        ) : definition ? (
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
          </>
        ) : (
          <p className="property-error" role="alert">
            {error}
          </p>
        )}
        {!!inputs?.length && (
          <details
            className="display-readings"
            onToggle={({ currentTarget }) => {
              if (currentTarget.open)
                currentTarget.scrollIntoView({ block: "nearest" });
            }}
          >
            <summary>{screen ? "接线与读数" : "输入读数"}</summary>
            <table className="pin-table" aria-label={label + "接收的输入值"}>
              <thead>
                <tr>
                  <th>输入</th>
                  <th>位宽</th>
                  <th>{screen ? "当前值" : "已接收"}</th>
                </tr>
              </thead>
              <tbody>
                {inputs.map(({ name, width }) => (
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
      </div>
    </>
  );
}
