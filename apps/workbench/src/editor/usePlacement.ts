import { blankButton, buttonBounds } from "../peripherals/button";
import { displayCarrierOffset } from "../display/device";
import { mouseBounds } from "../peripherals/mouse";
import { paletteKey } from "./palette";
import { useEffect, useMemo, useState } from "react";
import { command } from "../shared/transport";
import type { CatalogTool, Circuit, Document, XmlNode } from "../shared/types";
import { libraryDescriptor } from "./componentLabels";
import type { SymbolPicture } from "./symbols";

/** A picture made on a private snapshot must never be requested against,
 * or cached as a symbol of, a real library in the open revision. */
export type PlacementTemplate = XmlNode & {
  display?: boolean;
  mouse?: boolean;
  button?: boolean;
  preview?: { library: "TTL" | "I/O"; picture: SymbolPicture };
};
export interface PlacementState {
  tool: CatalogTool | null;
  template: PlacementTemplate | null;
  readTemplate?: (revision: string) => Promise<PlacementTemplate>;
  attributes: Record<string, string>;
  loading: boolean;
  /** An edited default is waiting for native validation, distinct from a cold tool. */
  validatingDefaults?: boolean;
  error: string;
  repeat: boolean;
  setRepeat: (repeat: boolean) => void;
  change: (attributes: Record<string, string>) => void;
  rotate: () => void;
  retry?: () => void;
}
/** Whether rotation can turn the placed component: its template has loaded and has a facing. */
export const canRotate = (placement: PlacementState) =>
  Boolean(placement.template?.attributes.facingAttribute) && !placement.loading;
export function usePlacement(
  doc: Document | null,
  circuit: Circuit | undefined,
  tool: CatalogTool | null,
): PlacementState {
  // Subcircuit ports and bounds are part of its definition. A revision
  // can change them without changing the document's library palette.
  const definition =
    tool && !tool.library && !tool.display && !tool.button
      ? doc?.circuits.find((c) => c.name === tool.name)
      : undefined;
  const preference = JSON.stringify([doc?.id, paletteKey(tool)]);
  const scopeOf = (identity?: string) =>
    JSON.stringify([preference, circuit?.name, identity]);
  const scope = scopeOf(doc?.paletteIdentity);
  const [preferences, setPreferences] = useState<
    Record<string, Record<string, string>>
  >({});
  // Keep a rejected edit available for correction in this inspector only.
  // Returning to the tool must still load its last working defaults.
  const [draft, setDraft] = useState<{
    scope: string;
    definition?: Circuit;
    values: Record<string, string>;
  }>();
  const editing = draft?.scope === scope && draft.definition === definition;
  const attributes: Record<string, string> = {
    ...(tool?.pinRole && {
      facing: tool.pinRole === "output" ? "west" : "east",
      output: String(tool.pinRole === "output"),
    }),
    ...(editing ? draft.values : preferences[preference]),
  };
  const attributeKey = JSON.stringify(attributes);
  const [result, setResult] = useState<{
    scope: string;
    attributes: string;
    template: PlacementTemplate;
    definition?: Circuit;
    declaredScope?: string;
  } | null>(null);
  const [status, setStatus] = useState({
    definition: undefined as Circuit | undefined,
    scope: "",
    attributes: "",
    loading: false,
    error: "",
  });
  const [repeat, setRepeat] = useState<boolean>();
  const [retryVersion, setRetryVersion] = useState(0);
  // After the first drop we can keep placing immediately, but only if
  // the committed palette matches the exact file projection we previewed.
  const template =
    (result?.scope === scope || result?.declaredScope === scope) &&
    result.definition === definition &&
    result.attributes === attributeKey
      ? result.template
      : null;
  useEffect(() => {
    if (!draft) return;
    if (editing && !template) return;
    if (editing)
      setPreferences((previous) => ({
        ...previous,
        [preference]: draft.values,
      }));
    setDraft(undefined);
  }, [draft, editing, template, preference]);
  // A fast drop can outlive this tool's preview. The placement queue can
  // finish the same read, or read against its own next revision after an edit.
  const lookup = useMemo(() => {
    if (!doc || !circuit || !tool) return;
    if (tool.mouse || tool.display || tool.button) {
      const bounds = tool.button
        ? buttonBounds(blankButton)
        : tool.display
          ? displayCarrierOffset
          : mouseBounds;
      const template: PlacementTemplate = {
        mouse: tool.mouse,
        button: tool.button,
        display: tool.display,
        tag: "template",
        attributes: {},
        text: null,
        children: [
          {
            tag: "bounds",
            attributes: { x: String(bounds.x), y: String(bounds.y) },
            text: null,
            children: [],
          },
        ],
      };
      return async () => ({ template, declaredScope: undefined });
    }
    let base: string;
    let reading: Promise<{
      template: PlacementTemplate;
      declaredScope?: string;
    }>;
    return (revision: string) => {
      if (revision === base) return reading;
      base = revision;
      const target = {
        id: doc.id,
        revision,
        circuit: circuit.name,
        name: tool.name,
        attributes,
      };
      reading =
        tool.builtin &&
        libraryDescriptor(doc, tool.library) !== "#" + tool.builtin
          ? command<{
              template: XmlNode;
              picture: SymbolPicture;
              paletteIdentity: string;
            }>({
              op: "builtinTemplate",
              ...target,
              library: tool.builtin,
            }).then(({ template, picture, paletteIdentity }) => ({
              template: {
                ...template,
                preview: { library: tool.builtin!, picture },
              },
              declaredScope: scopeOf(paletteIdentity),
            }))
          : command<XmlNode>({
              op: "template",
              ...target,
              library: tool.library || undefined,
            }).then((template) => ({ template }));
      return reading;
    };
  }, [scope, definition, attributeKey, retryVersion]);
  useEffect(() => {
    if (!doc || !lookup || template) return;
    let live = true;
    setStatus({
      scope,
      definition,
      attributes: attributeKey,
      loading: true,
      error: "",
    });
    void lookup(doc.revision)
      .then((answer) => {
        if (live) {
          setResult({ scope, definition, attributes: attributeKey, ...answer });
          setStatus({
            scope,
            definition,
            attributes: attributeKey,
            loading: false,
            error: "",
          });
        }
      })
      .catch((error) => {
        if (live)
          setStatus({
            scope,
            definition,
            attributes: attributeKey,
            loading: false,
            error: error instanceof Error ? error.message : String(error),
          });
      });
    return () => {
      live = false;
    };
    // A placement default depends on the tools and circuit, not on the edits.
  }, [lookup, template, doc?.revision]);
  const change = (values: Record<string, string>) =>
    setDraft({ scope, definition, values });
  const rotate = () => {
    const facing = template?.attributes.facingAttribute;
    if (!facing) return;
    const value =
      attributes[facing] ||
      template.children.find(
        (n) => n.tag === "attribute" && n.attributes.name === facing,
      )?.attributes.value ||
      "east";
    const directions = ["east", "south", "west", "north"];
    change({
      ...attributes,
      [facing]: directions[(directions.indexOf(value) + 1) % 4],
    });
  };
  return {
    tool,
    template: tool ? template : null,
    readTemplate:
      lookup && (async (revision) => (await lookup(revision)).template),
    attributes,
    validatingDefaults: editing && !template,
    loading: Boolean(
      tool &&
      !template &&
      (status.scope !== scope ||
        status.definition !== definition ||
        status.attributes !== attributeKey ||
        status.loading),
    ),
    error:
      !template &&
      status.scope === scope &&
      status.definition === definition &&
      status.attributes === attributeKey
        ? status.error
        : "",
    repeat:
      repeat ?? !(tool?.quick || tool?.button || tool?.mouse || tool?.display),
    setRepeat,
    change,
    rotate,
    retry: () => setRetryVersion((value) => value + 1),
  };
}
