import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { desktopScope } from "./ci-scope.mts";

test("pull requests and branch pushes run without desktop builds", () => {
  for (const [event, ref] of [
    ["pull_request", "refs/pull/1/merge"],
    ["pull_request", "refs/tags/v1"],
    ["push", "refs/heads/main"],
    ["push", "refs/heads/v1"],
    ["push", "refs/tags/preview"],
    [undefined, undefined],
  ]) {
    assert.equal(desktopScope(event, ref).desktop, false);
  }
});

test("manual builds and version tags always have all four targets", () => {
  for (const [event, ref] of [
    ["workflow_dispatch", "refs/heads/main"],
    ["workflow_dispatch", "refs/heads/feature"],
    ["push", "refs/tags/v26.12.1"],
  ]) {
    const scope = desktopScope(event, ref);
    assert.equal(scope.desktop, true);
    assert.deepEqual(scope.matrix.include.map(({ target }) => target).sort(), [
      "darwin-arm64",
      "darwin-x64",
      "linux-x64",
      "win32-x64",
    ]);
  }
});

test("workflow outputs do not require history or a changed-file list", () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "vibe-ci-scope-"));
  try {
    for (const event of ["pull_request", "push", "workflow_dispatch"]) {
      const ref = event === "push" ? "refs/tags/v1" : "refs/heads/main";
      const output = path.join(cwd, event);
      execFileSync(
        process.execPath,
        [fileURLToPath(new URL("./ci-scope.mts", import.meta.url))],
        {
          cwd,
          env: {
            ...process.env,
            GITHUB_EVENT_NAME: event,
            GITHUB_REF: ref,
            GITHUB_OUTPUT: output,
          },
        },
      );
      const lines = readFileSync(output, "utf8").trim().split("\n");
      assert.equal(lines[0], `desktop=${event !== "pull_request"}`);
      assert.deepEqual(
        JSON.parse(lines[1].slice("matrix=".length)),
        desktopScope(event, ref).matrix,
      );
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
