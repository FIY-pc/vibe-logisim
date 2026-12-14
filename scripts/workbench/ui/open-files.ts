import assert from "node:assert/strict";
import { createWorkbench } from "../../../apps/workbench/src/app/createWorkbench";
import type { Document } from "../../../apps/workbench/src/shared/types";

const doc = (id: string): Document => ({
  id,
  name: id + ".circ",
  path: "/docs/" + id + ".circ",
  revision: "r1",
  paletteIdentity: "p1",
  dirty: false,
  canUndo: false,
  canRedo: false,
  main: "main",
  circuits: [],
  libraries: [],
});

export async function verifyOpenFiles() {
  const g = globalThis as any;
  const previous = g.__command;
  const {
    stores,
    actions: { workspace },
  } = createWorkbench();
  const { files, documents, notices, editor, shell } = stores;
  const first = doc("b"),
    next = doc("z"),
    slow = doc("a");
  const requests = new Map<
    string,
    { resolve: (value: Document) => void; reject: (error: unknown) => void }
  >();
  const activations: string[] = [];
  let finishCreation!: () => void;
  const ids = () => documents.getState().docs.map((d) => d.id);
  const open = (doc: Document) => workspace.openDocument(doc.path!);
  g.__command = async (request: any) => {
    if (request.op === "open" && request.path === "/docs/created.circ")
      return doc("created");
    if (request.op === "open")
      return new Promise<Document>((resolve, reject) =>
        requests.set(request.path, { resolve, reject }),
      );
    if (request.op === "folderCreate")
      return new Promise<void>((done) => {
        finishCreation = done;
      });
    if (request.op === "activate") return activations.push(request.id);
    if (request.op === "status")
      return { documents: [slow, first, next], active: first.id };
    if (request.op === "close") return;
    throw Error("unexpected " + request.op);
  };
  try {
    files.getState().setFolder({ id: "p", name: "docs", path: "/docs" });
    workspace.showDocument(first);
    editor.getState().setTool("poke");
    const old = open(slow),
      newer = open(next);
    requests.get(next.path!)!.resolve(next);
    assert.equal((await newer)?.id, next.id);
    assert.equal(documents.getState().active, next.id);
    assert.equal(
      editor.getState().tool,
      "select",
      "new circuit does not inherit a poke",
    );
    requests.get(slow.path!)!.resolve(slow);
    assert.equal(await old, undefined);
    assert.equal(documents.getState().active, next.id);
    assert.equal(activations.at(-1), next.id);
    assert.deepEqual(ids(), [first.id, next.id, slow.id]);
    await documents.getState().refreshWorkspace();
    assert.deepEqual(
      ids(),
      [first.id, next.id, slow.id],
      "a refresh keeps tab order",
    );
    assert.equal(documents.getState().active, next.id);
    await open(first);
    assert.equal(
      editor.getState().tool,
      "poke",
      "the original circuit keeps its tool",
    );

    const stale = doc("stale");
    const load = open(stale);
    const materialCurrent = workspace.beginVisit();
    assert(materialCurrent());
    files.getState().setPreview({ name: "notes.txt", text: "saved material" });
    requests.get(stale.path!)!.resolve(stale);
    await load;
    assert.equal(files.getState().editorFocus, "material");
    assert.equal(documents.getState().active, first.id);
    assert.equal(activations.at(-1), first.id);
    assert(ids().includes(stale.id), "complete the background tab");
    const preview = workspace.beginVisit();
    await open(slow);
    assert.equal(preview(), false);
    assert.equal(files.getState().editorFocus, "circuit");

    const creating = workspace.createFile("created");
    await open(first);
    finishCreation();
    assert.equal(await creating, undefined);
    assert.equal(documents.getState().active, first.id);
    assert(
      !ids().includes("created"),
      "later navigation wins over file creation",
    );

    const broken = doc("invalid");
    const failing = open(broken);
    await open(next);
    requests.get(broken.path!)!.reject(Error("bad XML"));
    await failing;
    assert.equal(notices.getState().error, "");
    const activeFailure = open(broken);
    requests.get(broken.path!)!.reject(Error("bad XML"));
    await activeFailure;
    assert.match(notices.getState().error, /invalid\.circ.+bad XML/);
    assert(notices.getState().retryOpen);
    await open(next);
    assert.equal(notices.getState().error, "");
    assert.equal(notices.getState().retryOpen, null);
    const again = open(broken);
    requests.get(broken.path!)!.reject(Error("bad XML"));
    await again;
    const failedRequest = requests.get(broken.path!)!;
    notices.getState().retryOpen!();
    assert.notEqual(requests.get(broken.path!), failedRequest);
    requests.get(broken.path!)!.resolve(broken);
    await new Promise<void>((done) => setImmediate(done));
    assert.equal(documents.getState().active, broken.id);
    assert.equal(notices.getState().error, "");
    assert.equal(shell.getState().pending, 0);

    // Repeated open, out-of-order completion, and an intervening local edit.
    const twice = doc("twice");
    const early = open(twice);
    const earlyRequest = requests.get(twice.path!)!;
    const late = open(twice);
    requests.get(twice.path!)!.resolve(twice);
    await late;
    documents
      .getState()
      .mergeDocument({ ...twice, revision: "r2", dirty: true });
    earlyRequest.resolve(twice);
    await early;
    assert.equal(
      documents.getState().docs.find((d) => d.id === twice.id)?.revision,
      "r2",
    );
    assert.equal(ids().filter((id) => id === twice.id).length, 1);

    await open(next);
    await workspace.closeDocument(next);
    assert.equal(
      documents.getState().active,
      slow.id,
      "close selects the adjacent tab",
    );
    notices.getState().onError("connection issue");
    await open(first);
    assert.equal(notices.getState().error, "connection issue");
    console.log(
      "PASS: open failures name their file and support retry, later visits keep focus, refresh preserves order and overlapping opens cannot undo edits",
    );
  } finally {
    g.__command = previous;
  }
}
