import { blankDisplay } from "../display/device";
import { mousePorts } from "../peripherals/mouse";
import { Button } from "../design/ui";
import { useEffect, useRef, useState } from "react";
import type { Document, XmlNode } from "../shared/types";
import type { PlacementState } from "./usePlacement";
import { isAppearanceProperty } from "./componentLabels";
import { PartWarning } from "./PartWarning";
import { PropertyField } from "../shared/PropertyField";

export function PlacementInspector({
  placement,
  doc,
}: {
  doc?: Document | null;
  placement: PlacementState;
}) {
  const [fields, setFields] = useState<XmlNode[]>([]);
  const [lastField, setLastField] = useState("");
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const accepted = useRef<Record<string, string>>({});
  useEffect(() => {
    if (!placement.template) return;
    setFields(
      placement.template.children
        .filter(
          (n) =>
            n.tag === "attribute" &&
            (!placement.tool?.picture || n.attributes.name === "matrixcols") &&
            n.attributes.editable === "true" &&
            // Choose the role in the palette. Placed pins still expose it.
            !(placement.tool?.pinRole && n.attributes.name === "output"),
        )
        .sort(
          (a, b) =>
            Number(b.attributes.name === "label") -
            Number(a.attributes.name === "label"),
        ),
    );
    accepted.current = { ...placement.attributes };
  }, [placement.template]);
  const renderField = (field: XmlNode) => (
    <PropertyField
      key={`${field.attributes.name}:${field.attributes.value}`}
      field={
        placement.tool?.picture
          ? {
              ...field,
              attributes: { ...field.attributes, label: "X / Y 位宽" },
            }
          : field
      }
      previewOnBlur
      disabled={placement.loading}
      error={lastField === field.attributes.name ? placement.error : undefined}
      onCommit={(value) => {
        setLastField(field.attributes.name);
        placement.change({
          ...accepted.current,
          [field.attributes.name]: value,
        });
      }}
      onCancel={() => {
        if (placement.error) placement.change(accepted.current);
      }}
    />
  );
  const appearance = fields.filter((f) =>
    isAppearanceProperty(f.attributes.name),
  );
  return (
    <div className="inspector placement-inspector">
      <div className="panel-heading">
        {placement.tool?.label}
        <span>新元件属性</span>
      </div>
      <div className="inspector-content">
        <PartWarning doc={doc} part={placement.tool} />
        {placement.tool?.display && (
          <p className="muted">
            放下后双击屏幕编辑画面。左侧输入{" "}
            {blankDisplay()
              .inputs.map((i) => i.name + "（" + i.width + " 位）")
              .join("、")}{" "}
            可在属性的「设置输入」里修改。
          </p>
        )}
        {placement.tool?.mouse && (
          <table className="pin-table">
            <thead>
              <tr>
                <th>输出</th>
                <th>位宽</th>
              </tr>
            </thead>
            <tbody>
              {mousePorts.map(({ role, label, width }) => (
                <tr key={role}>
                  <td>{label}</td>
                  <td>{width}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {placement.loading && (
          <p className="muted" role="status">
            正在读取属性…
          </p>
        )}
        {placement.error && !lastField && (
          <p className="property-error" role="alert">
            {placement.error}
            {placement.retry && (
              <Button variant="ghost" color="gray" onClick={placement.retry}>
                重新读取
              </Button>
            )}
          </p>
        )}
        {fields
          .filter((f) => !isAppearanceProperty(f.attributes.name))
          .map(renderField)}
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
    </div>
  );
}
