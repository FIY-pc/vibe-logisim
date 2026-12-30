import { useEffect, useRef, useState } from "react";
import { command, desktop, openPath } from "../shared/transport";
import { catalogGroup, instrumentGroups } from "./palette";
import type {
  CatalogGroup,
  CatalogTool,
  Circuit,
  Document,
  Edit,
  XmlNode,
} from "../shared/types";
import { Plus } from "lucide-react";
import { Button } from "../design/ui";
import type { BuiltinLibrary } from "../../../../sdk/typescript/index.ts";
import { libraryLabels } from "./componentLabels";
import { JarLibraryDialog, type JarSelection } from "./JarLibraryDialog";
import { ComponentPalette } from "./ComponentPalette";
import { useEditor, useSettings, useView } from "../app/hooks";
import { useWorkbench } from "../app/provider";

const available: BuiltinLibrary[] = ["Wiring", "Gates"];

/** Declared parts come directly from the document catalog. Only ask for
 * additional tools when the student expands the group or searches. */
function useOptionalCatalog(
  library: NonNullable<CatalogTool["builtin"]>,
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
    !!doc && !doc.libraries.some((lib) => lib.descriptor === "#" + library);
  const needed = missing && (!!query || expanded === scope);
  const result = answer?.scope === scope ? answer : undefined;
  useEffect(() => {
    if (!needed || !doc || !circuit || result) return;
    let live = true;
    void command<XmlNode>({
      op: "builtinCatalog",
      library,
      id: doc.id,
      revision: doc.revision,
      circuit: circuit.name,
    })
      .then((group) => {
        if (live)
          setAnswer({ scope, group: catalogGroup(doc, group, library) });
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
  }, [scope, needed, doc?.revision, result, library]);
  if (!missing) return;
  return {
    group: result?.group ?? {
      id: "",
      builtin: library,
      label: libraryLabels[library],
      tools: [],
    },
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
  const io = useOptionalCatalog("I/O", doc, circuit, query);
  const ttl = useOptionalCatalog("TTL", doc, circuit, query);
  const groups = [...catalog];
  if (io) groups.push(io.group);
  if (ttl) groups.push(ttl.group);
  const missing = doc
    ? available.filter(
        (library) =>
          !doc.libraries.some((l) => l.descriptor === "#" + library) &&
          (library + " " + libraryLabels[library])
            .toLowerCase()
            .includes(query),
      )
    : [];
  const [jar, setJar] = useState<JarSelection | null>(null);
  const [reveal, setReveal] = useState<{
    doc: string;
    palette: string;
    id: string;
  }>();
  async function addFile() {
    if (!doc) return;
    const opening = stores.documents.getState().opening(doc.id);
    if (!doc.path) {
      stores.notices.getState().setNotice("先保存当前电路，再添加外部库。");
      return;
    }
    const path = desktop()
      ? await openPath(true)
      : window.prompt("输入 .circ 或 .jar 元件库路径");
    const current = () =>
      opening &&
      stores.documents.getState().opening(doc.id) === opening &&
      stores.documents.getState().active === doc.id;
    if (!path || !current()) return;
    const info = await command<{
      class?: string | null;
      sha256: string | null;
    }>({
      op: "jarInfo",
      id: doc.id,
      revision: doc.revision,
      path,
    });
    if (!current()) return;
    const add = async (change: Edit) => {
      if (!current()) throw Error("电路已切换，请重新选择元件库。");
      await actions.editor.edit(view, change);
      const updated = stores.documents
        .getState()
        .docs.find((d) => d.id === doc.id);
      if (!current() || !updated) return;
      const library = updated.libraries.find(
        (l) => !doc.libraries.some((old) => old.id === l.id),
      );
      if (library)
        setReveal({
          doc: doc.id,
          palette: updated.paletteIdentity,
          id: library.id,
        });
    };
    const { sha256 } = info;
    if (/\.jar$/i.test(path)) {
      if (!sha256) throw Error("无法确认 JAR 元件库，请重新选择。");
      setJar({
        kind: "jar",
        path,
        class: info.class ?? null,
        add: (entry) =>
          add({ kind: "addJarLibrary", path, class: entry, sha256 }),
      });
    } else if (sha256) {
      const change = { kind: "addCircuitLibrary" as const, path, sha256 };
      setJar({ kind: "circuit", path, add: () => add(change) });
    } else {
      await add({ kind: "addCircuitLibrary", path });
    }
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
    <>
      {jar && <JarLibraryDialog jar={jar} close={() => setJar(null)} />}
      <ComponentPalette
        key={doc?.id}
        reveal={
          reveal &&
          doc?.id === reveal.doc &&
          doc.paletteIdentity === reveal.palette
            ? { id: reveal.id, done: () => setReveal(undefined) }
            : undefined
        }
        scope={JSON.stringify([doc?.id, doc?.revision, circuit?.name])}
        catalog={doc ? instrumentGroups(doc, groups) : groups}
        previews={{ TTL: ttl, "I/O": io }}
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
                          void addFile().catch(
                            stores.notices.getState().onError,
                          )
                        }
                      >
                        <Plus size={15} aria-hidden />
                        添加元件库…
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
    </>
  );
}
