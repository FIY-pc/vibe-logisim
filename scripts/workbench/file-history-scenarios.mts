import assert from "node:assert/strict";
import {
  mkdir,
  writeFile,
  readFile,
  rm,
  symlink,
  access,
  chmod,
  stat,
  rename,
  truncate,
} from "node:fs/promises";
import path from "node:path";
import { documentViews } from "./document-views.mts";
/** Edits, undo and redo answer with what they changed; scripts work with whole views. */
const documentOf = documentViews();
export async function verifyFileHistory(
  command: (request: Record<string, unknown>) => Promise<any>,
  directory: string,
  project: string,
  folderId: string,
  source: string,
) {
  const call = (request: Record<string, unknown>) =>
    command({ folder_id: folderId, ...request });
  const incoming = path.join(directory, "incoming");
  await mkdir(path.join(incoming, "bundle/empty"), { recursive: true });
  await writeFile(path.join(incoming, "bundle/note.txt"), "from outside");
  const prepare = (sources: string[], destination = "") =>
    call({ op: "folderImportPrepare", sources, destination });
  const apply = (plan: any, action = "keepBoth") =>
    call({
      op: "folderImportApply",
      plan_id: plan.id,
      choices: plan.items.map((item: any) => ({ index: item.index, action })),
    });
  const latest = async () => (await call({ op: "folderHistory" }))[0];
  /** Runs an edit whose automatic save fails, leaving a document with unsaved changes. */
  const unsaved = async <T,>(edit: () => Promise<T>) => {
    await chmod(project, 0o555);
    try {
      return await edit();
    } finally {
      await chmod(project, 0o755);
    }
  };
  let plan = await prepare([path.join(incoming, "bundle")]);
  assert.equal(plan.items[0].conflict, false);
  assert.deepEqual((await apply(plan)).imported, ["bundle"]);
  assert.equal(
    await readFile(path.join(project, "bundle/note.txt"), "utf8"),
    "from outside",
  );
  // Files written for the user get a plain file's permissions, not a temporary file's 0600.
  const unix = process.platform !== "win32";
  const mode = async (file: string) => (await stat(file)).mode & 0o777;
  const probe = path.join(directory, "plain-file");
  await writeFile(probe, "");
  if (unix)
    assert.equal(
      await mode(path.join(project, "bundle/note.txt")),
      await mode(probe),
    );
  const imported = await latest();
  assert.equal(imported.title, "导入文件");
  assert(imported.files.some((f: any) => f.path === "bundle/empty"));
  const detail = await call({
    op: "folderHistoryDetail",
    id: imported.id,
    path: "bundle/note.txt",
  });
  assert.equal(detail.before, null);
  assert.equal(detail.after.text, "from outside");
  await writeFile(
    path.join(project, "bundle/new-edit.txt"),
    "retain later edit",
  );
  await assert.rejects(
    call({ op: "folderHistoryUndo", id: imported.id }),
    /后续新增|又有改动/,
  );
  assert.equal(
    await readFile(path.join(project, "bundle/note.txt"), "utf8"),
    "from outside",
  );
  await rm(path.join(project, "bundle/new-edit.txt"));
  // Ignored paths also prevent a recursive undo from deleting new contents.
  await mkdir(path.join(project, "bundle/.git"));
  await assert.rejects(
    call({ op: "folderHistoryUndo", id: imported.id }),
    /后续新增/,
  );
  await rm(path.join(project, "bundle/.git"), { recursive: true });
  await call({ op: "folderHistoryUndo", id: imported.id });
  await assert.rejects(access(path.join(project, "bundle")));

  const input = path.join(incoming, "existing.txt");
  await writeFile(input, "replacement");
  plan = await prepare([input]);
  assert(plan.items[0].conflict);
  assert(plan.items[0].replaceable);
  assert.deepEqual((await apply(plan)).imported, ["existing (2).txt"]);
  assert.equal(
    await readFile(path.join(project, "existing.txt"), "utf8"),
    "retain target",
  );
  plan = await prepare([input]);
  await apply(plan, "skip");
  assert.equal(
    await readFile(path.join(project, "existing.txt"), "utf8"),
    "retain target",
  );
  plan = await prepare([input]);
  await writeFile(path.join(project, "existing.txt"), "new user edit");
  await assert.rejects(apply(plan, "replace"), /确认后发生改变/);
  await call({ op: "folderImportCancel", plan_id: plan.id });
  assert.equal(
    await readFile(path.join(project, "existing.txt"), "utf8"),
    "new user edit",
  );
  plan = await prepare([input]);
  await writeFile(input, "changed source after confirmation");
  if (unix) await chmod(path.join(project, "existing.txt"), 0o640);
  await apply(plan, "replace");
  assert.equal(
    await readFile(path.join(project, "existing.txt"), "utf8"),
    "replacement",
    "Import uses the reviewed staged source",
  );
  const replacement = await latest();
  await call({ op: "folderHistoryUndo", id: replacement.id });
  assert.equal(
    await readFile(path.join(project, "existing.txt"), "utf8"),
    "new user edit",
  );
  // Replacing and restoring keep the permissions the user gave the file.
  if (unix) assert.equal(await mode(path.join(project, "existing.txt")), 0o640);

  await mkdir(path.join(incoming, "linked"));
  await symlink(
    path.join(directory, "outside.txt"),
    path.join(incoming, "linked/leak.txt"),
  );
  await assert.rejects(prepare([path.join(incoming, "linked")]), /符号链接/);
  await assert.rejects(access(path.join(project, "linked")));
  await assert.rejects(prepare([project]), /自身或子目录/);
  await assert.rejects(prepare([input], "../"));
  await assert.rejects(
    call({
      op: "folderImportPrepare",
      folder_id: "stale",
      sources: [input],
      destination: "",
    }),
    /文件夹已改变/,
  );

  const circuitPath = path.join(project, "history.circ");
  await writeFile(circuitPath, source);
  await call({ op: "folderHistory" });
  let doc = await call({ op: "open", path: circuitPath });
  const id = doc.id;
  doc = documentOf(
    await unsaved(() =>
      call({
        op: "edit",
        id,
        revision: doc.revision,
        circuit: "main",
        edit: { kind: "renameCircuit", name: "draft" },
      }),
    ),
  );
  assert(doc.saveError);
  await call({
    op: "folderRename",
    from: "history.circ",
    to: "moved-history.circ",
  });
  const movement = await latest();
  assert.deepEqual(movement.movement, {
    from: "history.circ",
    to: "moved-history.circ",
  });
  await call({ op: "folderHistoryUndo", id: movement.id });
  const movedBack = await call({ op: "open", path: circuitPath });
  assert.equal(movedBack.id, id);
  assert.equal(movedBack.revision, doc.revision);
  assert(movedBack.dirty);
  const replacementSource = path.join(incoming, "history.circ");
  await writeFile(
    replacementSource,
    source
      .replaceAll('name="main"', 'name="imported"')
      .replace('val="main"', 'val="imported"'),
  );
  plan = await prepare([replacementSource]);
  await assert.rejects(apply(plan, "replace"), /未保存/);
  doc = documentOf(await call({ op: "undo", id, revision: doc.revision }));
  await apply(plan, "replace");
  const overwrite = await latest();
  doc = await call({ op: "open", path: circuitPath });
  assert.equal(doc.id, id);
  assert.equal(doc.main, "imported");
  assert(!doc.dirty);
  doc = documentOf(
    await unsaved(() =>
      call({
        op: "edit",
        id,
        revision: doc.revision,
        circuit: "imported",
        edit: { kind: "renameCircuit", name: "new-draft" },
      }),
    ),
  );
  assert(doc.saveError);
  await assert.rejects(
    call({ op: "folderHistoryUndo", id: overwrite.id }),
    /未保存/,
  );
  doc = documentOf(await call({ op: "undo", id, revision: doc.revision }));
  await call({ op: "folderHistoryUndo", id: overwrite.id });
  doc = await call({ op: "open", path: circuitPath });
  assert.equal(doc.id, id);
  assert.equal(doc.main, "main");
  assert(!doc.dirty);
  await call({ op: "folderTrash", path: "history.circ" });
  const deletion = await latest();
  await call({ op: "folderHistoryUndo", id: deletion.id });
  assert.equal(await readFile(circuitPath, "utf8"), source);
  assert.equal((await call({ op: "open", path: circuitPath })).id, id);
  await call({ op: "folderOpen", path: project });
  assert(
    (await call({ op: "folderHistory" })).some(
      (c: any) => c.id === deletion.id,
    ),
    "History survives reopening from its persisted index",
  );
  // Viewing stored entries while another operation is writing must not
  // split its checkpoint or make the second half look like the full change.
  const recorded = () => call({ op: "folderHistory", recorded_only: true });
  const checkpoint = async () =>
    (await call({ op: "folderCheckpoint", title: "File edits" })).change;
  const previousHead = (await recorded())[0].id;
  const a = path.join(project, "part-a.txt"),
    b = path.join(project, "part-b.txt");
  await writeFile(a, "one");
  assert.equal((await recorded())[0].id, previousHead);
  await writeFile(b, "two");
  const group = await checkpoint();
  assert.deepEqual(
    group.files.map((file: any) => file.path),
    ["part-a.txt", "part-b.txt"],
  );
  await call({ op: "folderHistoryUndo", id: group.id });
  await writeFile(a, "one");
  await writeFile(b, "two");
  await checkpoint();
  await call({ op: "folderOpen", path: project });
  const applied = (await recorded()).find((c: any) => c.id === group.id);
  assert.equal(applied.undone, true);
  assert.equal(applied.undoable, false);
  await assert.rejects(
    call({ op: "folderHistoryUndo", id: group.id }),
    /已撤销/,
  );
  assert.equal(await readFile(a, "utf8"), "one");
  assert.equal(await readFile(b, "utf8"), "two");

  const subdir = path.join(project, "previous");
  await mkdir(subdir);
  await writeFile(path.join(subdir, "A"), "unique");
  await checkpoint();
  const moved = path.join(project, "B");
  await rename(path.join(subdir, "A"), moved);
  const reorganized = await checkpoint();
  await rm(subdir, { recursive: true });
  await assert.rejects(
    call({ op: "folderHistoryUndo", id: reorganized.id }),
    /上级文件夹/,
  );
  assert.equal(await readFile(moved, "utf8"), "unique");
  await mkdir(subdir);
  await call({ op: "folderHistoryUndo", id: reorganized.id });
  assert.equal(await readFile(path.join(subdir, "A"), "utf8"), "unique");
  await assert.rejects(access(moved));

  // A second, unrelated write may fail after another file was
  // restored. Roll back that change and leave the group retryable.
  if (unix) {
    const locked = path.join(project, "z-locked");
    const lockedFile = path.join(locked, "b");
    await mkdir(locked);
    await writeFile(lockedFile, "first");
    await checkpoint();
    await writeFile(a, "edited a");
    await writeFile(lockedFile, "edited b");
    const changed = await checkpoint();
    await chmod(locked, 0o555);
    try {
      await assert.rejects(
        call({ op: "folderHistoryUndo", id: changed.id }),
        /已退回/,
      );
      assert.equal(await readFile(a, "utf8"), "edited a");
      assert.equal(await readFile(lockedFile, "utf8"), "edited b");
    } finally {
      await chmod(locked, 0o755);
    }
    await call({ op: "folderHistoryUndo", id: changed.id });
    assert.equal(await readFile(a, "utf8"), "one");
    assert.equal(await readFile(lockedFile, "utf8"), "first");
  }

  // Moving bytes back needs no stored copy of a large file.
  const large = path.join(project, "slides.bin");
  await writeFile(large, "material");
  await truncate(large, 34 * 1024 * 1024);
  await call({ op: "folderRename", from: "slides.bin", to: "slides-new.bin" });
  const renamed = await latest();
  assert(renamed.undoable);
  await call({ op: "folderHistoryUndo", id: renamed.id });
  assert.equal((await stat(large)).size, 34 * 1024 * 1024);
  await rm(large);
  await checkpoint();

  const read = await call({ op: "folderRead", path: "existing.txt" });
  assert.equal(read.relativePath, "existing.txt");
  assert.equal(read.folderId, folderId);
  assert.match(read.revision, /^[a-f0-9]{64}$/);
  console.log(
    "Verified recursive external import, explicit keep-both/skip/replace, frozen source and stale-target protection, symlink/self/escape rejection, persistent before/after history, later-edit and dirty-draft guards, identity-preserving move undo, clean document reload, trash restoration, non-mutating review, consumed actions, missing-parent preflight, failed-write rollback, retry and large-file moves.",
  );
}
