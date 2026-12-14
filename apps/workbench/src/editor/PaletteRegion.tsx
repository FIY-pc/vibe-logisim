import { useEffect, useRef, useState } from "react";
import { command, desktop, openPath } from "../shared/transport";
import { catalogGroup, instrumentGroups } from "./palette";
import type {
  CatalogGroup,
  CatalogTool,
  Circuit,
  Document,
  XmlNode,
} from "../shared/types";
import { Plus } from "lucide-react";
import { Button } from "../design/ui";
import type { BuiltinLibrary } from "../generated/BuiltinLibrary";
import { libraryLabels } from "./componentLabels";
import { ComponentPalette } from "./ComponentPalette";
import { useEditor, useSettings, useView } from "../app/hooks";
import { useWorkbench } from "../app/provider";

const available: BuiltinLibrary[] = ["Wiring", "Gates"];

/** Declared parts come directly from the document catalog. Only ask for
 * additional tools when the student expands the group or searches. */
function useTtlCatalog(
  doc: Document | null,
  circuit: Circuit | undefined,
  query: string,
) {
  const scope = JSON.stringify([doc?.id, doc?.paletteIdentity, circuit?.name]);
  const [expanded, expand] = useState("");
  const [answer, setAnswer] = useState<{
    scope: string;
    group?: CatalogGroup;
    error?: string;
  }>();
  const missing =
    !!doc && !doc.libraries.some((lib) => lib.descriptor === "#TTL");
  const needed = missing && (!!query || expanded === scope);
  const result = answer?.scope === scope ? answer : undefined;
  useEffect(() => {
    if (!needed || !doc || !circuit || result) return;
    let live = true;
    void command<XmlNode>({
      op: "builtinCatalog",
      library: "TTL",
      id: doc.id,
      revision: doc.revision,
      circuit: circuit.name,
    })
      .then((group) => {
        if (live) setAnswer({ scope, group: catalogGroup(doc, group, "TTL") });
      })
      .catch((error) => {
        if (live)
          setAnswer({
            scope,
            error: error instanceof Error ? error.message : String(error),
          });
      });
    return () => {
      live = false;
    };
  }, [scope, needed, doc?.revision, result]);
  if (!missing) return;
  return {
    group: result?.group,
    loading: needed && !result,
    error: result?.error,
    load: () => {
      expand(scope);
      if (result?.error) setAnswer(undefined);
    },
  };
}

/** A context insertion has its own filter. Browsing here must not disturb
 * the rail's search, keyboard focus, or expanded categories. */
export function PaletteRegion({
  insert,
}: { insert?: (part: CatalogTool) => void } = {}) {
  const { stores, actions } = useWorkbench();
  const view = useView();
  const catalog = useEditor((state) => state.catalog);
  const railSearch = useEditor((state) => state.search);
  const [filter, setFilter] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const search = insert ? filter : railSearch;
  const place = useEditor((state) => state.place);
  const shortcuts = useSettings((state) => state.labels);
  const { setSearch, searchInput } = stores.editor.getState();
  const { doc, circuit } = view;
  const query = search.trim().toLowerCase();
  const ttl = useTtlCatalog(doc, circuit, query);
  // Keep the group in the same position after the first drop and undo.
  const groups = catalog.filter((group) => group.builtin !== "TTL");
  const chips = ttl
    ? [
        ttl.group ?? {
          id: "",
          builtin: "TTL" as const,
          label: libraryLabels.TTL,
          tools: [],
        },
      ]
    : catalog.filter((group) => group.builtin === "TTL");
  groups.push(...chips);
  const missing = doc
    ? available.filter(
        (library) =>
          !doc.libraries.some((l) => l.descriptor === "#" + library) &&
          (library + " " + libraryLabels[library])
            .toLowerCase()
            .includes(query),
      )
    : [];
  async function addFile() {
    if (!doc) return;
    const opening = stores.documents.getState().opening(doc.id);
    if (!doc.path) {
      stores.notices.getState().setNotice("先保存当前电路，再添加外部库。");
      return;
    }
    const path = desktop()
      ? await openPath()
      : window.prompt("输入电路库的 .circ 路径");
    if (
      !path ||
      !opening ||
      stores.documents.getState().opening(doc.id) !== opening ||
      stores.documents.getState().active !== doc.id
    )
      return;
    await actions.editor.edit(view, { kind: "addCircuitLibrary", path });
  }
  const addLibrary = (library: BuiltinLibrary) => {
    if (!doc) return;
    stores.notices.getState().setDecision({
      title: `添加${libraryLabels[library]}元件库`,
      message: `这会在「${doc.name}」中声明内置库 #${library}。原有元件和接线保留。可撤销。`,
      actions: [
        {
          label: "添加到当前文件",
          primary: true,
          run: async () => {
            await actions.editor.edit(view, { kind: "addLibrary", library });
            if (stores.documents.getState().active === doc.id && !query)
              setSearch(libraryLabels[library]);
          },
        },
      ],
    });
  };
  return (
    <ComponentPalette
      key={doc?.id}
      scope={JSON.stringify([doc?.id, doc?.revision, circuit?.name])}
      catalog={doc ? instrumentGroups(doc, groups) : groups}
      ttl={ttl}
      additions={
        insert
          ? null
          : [
              ...(!query
                ? [
                    <Button
                      key="external"
                      variant="ghost"
                      onClick={() =>
                        void addFile().catch(stores.notices.getState().onError)
                      }
                    >
                      <Plus size={15} aria-hidden />
                      添加电路库…
                    </Button>,
                  ]
                : []),
              ...missing.map((library) => (
                <Button
                  key={library}
                  variant="ghost"
                  onClick={() => addLibrary(library)}
                >
                  <Plus size={15} aria-hidden />
                  添加 {libraryLabels[library]} 元件库…
                </Button>
              )),
            ]
      }
      search={search}
      onBeginSearch={
        insert ? undefined : () => stores.editor.getState().setPlace(null)
      }
      onSearch={insert ? setFilter : setSearch}
      inputRef={insert ? field : searchInput}
      shortcut={insert ? "" : shortcuts.palette}
      place={place}
      dragTarget={insert ? undefined : stores.editor.getState().partDrag}
      onExit={insert ? undefined : actions.editor.focusCanvas}
      onSelect={insert ?? ((t) => actions.editor.startPlacing(view, t))}
    />
  );
}
