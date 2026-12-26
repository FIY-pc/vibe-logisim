import { buttonData, buttonEdit } from "../peripherals/button";
import { ButtonInspector } from "../peripherals/ButtonInspector";
import { isDisplay } from "../display/device";
import { DisplayInspector } from "../display/canvas/Screen";
import { mouseGroups } from "../peripherals/mouse";
import { MouseInspector } from "../peripherals/MouseInspector";
import { isPictureDevice } from "../peripherals/picture";
import { PictureInspector } from "../peripherals/PictureInspector";
import { Button, IconButton } from "../design/ui";
import { Eye } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ComponentState } from "../../../../sdk/typescript/index.ts";
import type { Circuit, Document, Edit, XmlNode } from "../shared/types";
import type { ConnectionComponent } from "./connectivity";
import { portName } from "./connectivity";
import {
  componentLabel,
  isAppearanceProperty,
  libraryDescriptor,
} from "./componentLabels";
import { command } from "../shared/transport";
import { inputBits, inputDisplay } from "../simulation/simulationInputs";
import { formatSignal } from "../simulation/simulation";
import { PartWarning } from "./PartWarning";
import { PropertyField } from "../shared/PropertyField";
import { tip } from "../shared/Tooltips";

interface Props {
  doc: Document;
  circuit: Circuit;
  selection: string[];
  edit: (e: Edit) => Promise<void>;
  /** The selected component in the run, when the canvas shows its view. */
  live: ComponentState | null;
  /** Watched ports of the run, as `componentId:port`. */
  watched: string[];
  /** Sets the run's input for the selected component to the bits given. */
  onInput: (bits: string) => Promise<void>;
  /** Watches or stops watching a port of the run. */
  onWatch: (key: string) => void;
  /** Holds the selected button of the run down, or lets it go. */
  onPress: (pointerId?: number) => (() => void) | void;
  onRelease: () => void;
  onError: (e: unknown) => void;
  onOpenMemory: (id: string) => void;
  /** Keeps only these objects of a larger selection selected. */
  onNarrow: (ids: string[]) => void;
  connectionComponent?: ConnectionComponent | null;
}
export function Inspector(props: Props) {
  const { doc, circuit, selection } = props;
  const selected =
    selection.length === 1
      ? circuit.components.find((c) => c.id === selection[0])
      : undefined;
  const button = selected && buttonData(doc, selected);
  const mice = mouseGroups(doc, circuit.components);
  const mouse = selected && mice.find((g) => g.x === selected);
  const wires = circuit.wires.filter((w) => selection.includes(w.id));
  const components = circuit.components.filter((c) => selection.includes(c.id));
  const count = components.length;
  // A larger selection reads as how many of each kind it holds, most first.
  const byKind = new Map<string, string[]>();
  for (const c of components) {
    const label = mice.some((g) => g.x === c)
      ? "鼠标输入"
      : componentLabel(doc, c);
    byKind.set(label, [...(byKind.get(label) ?? []), c.id]);
  }
  const kinds = [...byKind].sort(
    ([a, x], [b, y]) => y.length - x.length || a.localeCompare(b),
  );
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  return (
    <div className="inspector">
      {selected && button ? (
        <ButtonInspector
          key={JSON.stringify([doc.id, circuit.name, selected.id])}
          component={selected}
          definition={button}
          onChange={(next) => props.edit(buttonEdit(selected, next))}
          onDelete={() => props.edit({ kind: "delete", ids: [selected.id] })}
        />
      ) : mouse ? (
        <MouseInspector
          group={mouse}
          edit={props.edit}
          key={JSON.stringify([doc.id, circuit.name, mouse.x.id])}
        />
      ) : selected && isDisplay(selected) ? (
        <DisplayInspector
          key={JSON.stringify([doc.id, circuit.name, selected.id])}
          part={selected}
        />
      ) : selected && isPictureDevice(doc, selected) ? (
        <PictureInspector
          key={JSON.stringify([doc.id, circuit.name, selected.id])}
          part={selected}
          edit={props.edit}
        />
      ) : selected ? (
        <SelectedInspector
          {...props}
          selected={selected}
          key={JSON.stringify([doc.id, doc.path, circuit.name, selected.id])}
          appearanceOpen={appearanceOpen}
          setAppearanceOpen={setAppearanceOpen}
        />
      ) : selection.length ? (
        <>
          <div className="panel-heading">
            {[
              count && `${count} 个元件`,
              wires.length && `${wires.length} 段导线`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </div>
          {selection.length === 1 && wires.length === 1 ? (
            <p className="inspector-content selected-wire">
              ({wires[0].from.x}, {wires[0].from.y}) → ({wires[0].to.x},{" "}
              {wires[0].to.y})
            </p>
          ) : (
            <div className="inspector-content selection-kinds">
              {[
                ...kinds,
                ...(wires.length
                  ? [["导线", wires.map((w) => w.id)] as [string, string[]]]
                  : []),
              ].map(([label, ids]) => {
                const whole = ids.length === selection.length;
                return (
                  <Button
                    variant="ghost"
                    color="gray"
                    key={label}
                    {...tip(
                      !whole &&
                        `只选择这 ${ids.length} 个${label === "导线" ? "导线段" : label}`,
                    )}
                    disabled={whole}
                    onClick={() => props.onNarrow(ids)}
                  >
                    <span>{label}</span>
                    <span>{ids.length}</span>
                  </Button>
                );
              })}
            </div>
          )}
        </>
      ) : (
        <div className="quiet-empty">选择元件或导线以查看属性</div>
      )}
    </div>
  );
}

function SelectedInspector({
  doc,
  circuit,
  selected,
  edit,
  live: component,
  watched,
  onInput,
  onWatch,
  onPress,
  onRelease,
  onError,
  onOpenMemory,
  connectionComponent,
  appearanceOpen,
  setAppearanceOpen,
}: Props & {
  selected: Circuit["components"][number];
  appearanceOpen: boolean;
  setAppearanceOpen: (value: boolean) => void;
}) {
  const [fields, setFields] = useState<XmlNode[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let live = true;
    setLoading(true);
    setLoadError("");
    void command<XmlNode>({
      op: "properties",
      id: doc.id,
      revision: doc.revision,
      circuit: circuit.name,
      component: selected.id,
    })
      .then((result) => {
        if (live)
          setFields(result.children.filter((n) => n.tag === "attribute"));
      })
      .catch((error) => {
        if (live) {
          setLoadError(error instanceof Error ? error.message : String(error));
        }
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [doc.id, doc.revision, circuit.name, selected.id, retry]);
  const live = component;
  const input = component?.input;
  const ports = component?.ports || [];
  const nativeId = component?.id || selected.id;
  const attributes = fields
    .filter((f) => f.attributes.name !== "contents")
    .sort(
      (a, b) =>
        Number(b.attributes.name === "label") -
        Number(a.attributes.name === "label"),
    );
  const renderField = (field: XmlNode) => (
    <PropertyField
      // Preserve a focused draft during a refresh caused by another
      // component. A changed native value starts a new edit session.
      key={`${field.attributes.name}:${field.attributes.value}`}
      field={field}
      // A failed refresh may still have this component's draft. Keep it
      // visible, but require a successful reread before applying anything.
      disabled={loading || !!loadError}
      onCommit={(value) =>
        edit({
          kind: "attributes",
          id: selected.id,
          values: { [field.attributes.name]: value },
        })
      }
    />
  );
  const appearance = attributes.filter((f) =>
    isAppearanceProperty(f.attributes.name),
  );
  const descriptor = libraryDescriptor(doc, selected.library);
  const isInput =
    live?.control === "input" ||
    (!live &&
      descriptor === "#Wiring" &&
      selected.name === "Pin" &&
      selected.attributes.output !== "true");
  const subtitle = componentLabel(doc, selected);
  const title = selected.attributes.label || subtitle;
  const ends = connectionComponent?.ends || [];
  const valueOf = (name: string) =>
    fields.find((f) => f.attributes.name === name)?.attributes.value ||
    selected.attributes[name];
  return (
    <>
      <div
        className="panel-heading"
        data-tip={`${circuit.name} › ${selected.name} · (${selected.location.x}, ${selected.location.y})`}
      >
        {title}
      </div>
      <div className="inspector-content">
        <PartWarning doc={doc} part={selected} />
        {title !== subtitle && (
          <p className="inspector-description">{subtitle}</p>
        )}
        {isInput && (
          <PropertyField
            field={{
              tag: "attribute",
              text: null,
              children: [],
              attributes: {
                name: "inputValue",
                label: "输入值",
                value: inputDisplay(input?.bits || ports[0]?.bits),
                editable: "true",
              },
            }}
            placeholder="未运行"
            title="输入运行值并按 Enter；未运行时自动启动仿真"
            onCommit={(value) =>
              onInput(
                inputBits(
                  value,
                  Number(ports[0]?.width || valueOf("width") || 1),
                  valueOf("tristate") === "true",
                ),
              )
            }
          />
        )}
        {live?.control === "parent-input" && (
          <p className="inspector-description">
            此输入由父电路驱动，可返回父图调整。
          </p>
        )}
        {live?.control === "pulse" && component && (
          <div className="input-action">
            <span>交互时按住空格</span>
            <HeldButton
              componentId={selected.id}
              onPress={onPress}
              onRelease={onRelease}
            />
          </div>
        )}
        {descriptor === "#Memory" && ["RAM", "ROM"].includes(selected.name) && (
          <Button
            variant="ghost"
            color="gray"
            className="inspector-memory"
            onClick={() => onOpenMemory(selected.id)}
          >
            存储内容{" "}
            <span>
              {valueOf("addrWidth") && valueOf("dataWidth")
                ? `${2 ** Number(valueOf("addrWidth"))} × ${valueOf("dataWidth")} bit　›`
                : "›"}
            </span>
          </Button>
        )}
        <h3 className="property-heading">属性</h3>
        {loading && (
          <p className="muted" role="status">
            正在读取属性…
          </p>
        )}
        {loadError && (
          <div className="property-error" role="alert">
            {loadError}
            <Button
              variant="ghost"
              color="gray"
              onClick={() => setRetry((value) => value + 1)}
            >
              重新读取
            </Button>
          </div>
        )}
        {attributes
          .filter((f) => !isAppearanceProperty(f.attributes.name))
          .map(renderField)}
        {ends.length > 0 && (
          <table className="pin-table">
            <thead>
              <tr>
                <th>接口</th>
                <th>位宽</th>
                {component && (
                  <>
                    <th>运行值</th>
                    <th />
                  </>
                )}
              </tr>
            </thead>
            <tbody>
              {ends.map((end) => {
                const value = ports.find((p) => p.index === end.index);
                return (
                  <tr key={end.index}>
                    <td data-tip={end.runtimeTooltip || undefined}>
                      {portName(connectionComponent!, end)}
                    </td>
                    <td>{end.width ?? "?"}</td>
                    {component && (
                      <>
                        <td>
                          <code>{formatSignal(value)}</code>
                        </td>
                        <td>
                          <IconButton
                            aria-label={`观察端口 ${end.index}`}
                            data-tip="观察信号"
                            aria-pressed={watched.includes(
                              `${nativeId}:${end.index}`,
                            )}
                            disabled={!value}
                            onClick={() => onWatch(`${nativeId}:${end.index}`)}
                          >
                            <Eye size={13} />
                          </IconButton>
                        </td>
                      </>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {appearance.length > 0 && (
          <details
            className="appearance-properties"
            open={appearanceOpen}
            onToggle={(e) => setAppearanceOpen(e.currentTarget.open)}
          >
            <summary>外观</summary>
            {appearance.map(renderField)}
          </details>
        )}
      </div>
    </>
  );
}

function HeldButton({
  componentId,
  onPress,
  onRelease,
}: {
  componentId: string;
  onPress: Props["onPress"];
  onRelease: Props["onRelease"];
}) {
  const down = useRef<{ key: string | number; release: () => void } | null>(
      null,
    ),
    [pressed, setPressed] = useState(false);
  const release = () => {
    if (!down.current) return;
    const { release } = down.current;
    down.current = null;
    setPressed(false);
    release();
  };
  const press = (key: string | number) => {
    if (down.current) return;
    down.current = {
      key,
      release: onPress(typeof key === "number" ? key : undefined) || onRelease,
    };
    setPressed(true);
  };
  useEffect(() => {
    window.addEventListener("blur", release);
    return () => {
      window.removeEventListener("blur", release);
      release();
    };
  }, [componentId]);
  return (
    <Button
      variant="ghost"
      color="gray"
      aria-pressed={pressed}
      onPointerDown={(e) => {
        if (e.button !== 0 || down.current) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        press(e.pointerId);
      }}
      onPointerUp={(e) => {
        if (down.current?.key === e.pointerId) release();
      }}
      onPointerCancel={(e) => {
        if (down.current?.key === e.pointerId) release();
      }}
      onLostPointerCapture={(e) => {
        if (down.current?.key === e.pointerId) release();
      }}
      onBlur={release}
      onKeyDown={(e) => {
        if (e.key === " " || e.key === "Enter") {
          e.preventDefault();
          if (!e.repeat) press(e.key);
        }
      }}
      onKeyUp={(e) => {
        if (e.key === " " || e.key === "Enter") {
          e.preventDefault();
          if (down.current?.key === e.key) release();
        }
      }}
    >
      {pressed ? "松开" : "按下"}
    </Button>
  );
}
