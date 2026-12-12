import { Plus } from "lucide-react";
import { Button } from "../design/ui";
import type { BuiltinLibrary } from "../generated/BuiltinLibrary";
import { libraryLabels } from "./componentLabels";
import { ComponentPalette } from "../shell/WorkspaceLayout";
import { useEditor, useSettings, useView } from "../app/hooks";
import { useWorkbench } from "../app/provider";

const available: BuiltinLibrary[] = ["TTL", "Wiring", "Gates"];

/** The component palette in the rail; choosing a component starts placing it. */
export function PaletteRegion() {
  const { stores, actions } = useWorkbench();
  const view = useView();
  const catalog = useEditor((state) => state.catalog);
  const search = useEditor((state) => state.search);
  const place = useEditor((state) => state.place);
  const shortcuts = useSettings((state) => state.labels);
  const { setSearch, searchInput } = stores.editor.getState();
  const { doc } = view;
  const query = search.trim().toLowerCase();
  const missing = doc
    ? available.filter(
        (library) =>
          !doc.libraries.some((l) => l.descriptor === "#" + library) &&
          ((library + " " + libraryLabels[library])
            .toLowerCase()
            .includes(query) ||
            (library === "TTL" && /^74/.test(query))),
      )
    : [];
  const addLibrary = (library: BuiltinLibrary) => {
    if (!doc) return;
    stores.notices.getState().setDecision({
      title: `添加${libraryLabels[library]}元件库`,
      message: `这会在「${doc.name}」中声明内置库 #${library}。原有元件和接线保留。项目文件夹内的文件会自动保存，可撤销。`,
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
      catalog={catalog}
      additions={missing.map((library) => (
        <Button
          key={library}
          variant="ghost"
          onClick={() => addLibrary(library)}
        >
          <Plus size={15} aria-hidden />
          添加 {libraryLabels[library]} 元件库…
        </Button>
      ))}
      search={search}
      onSearch={setSearch}
      inputRef={searchInput}
      shortcut={shortcuts.palette}
      place={place}
      onSelect={(t) => actions.editor.startPlacing(view, t)}
    />
  );
}
