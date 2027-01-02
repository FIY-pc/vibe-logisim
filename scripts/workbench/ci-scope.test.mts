import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { packageScope } from "./ci-scope.mts";

test("pull requests and branch pushes run without package builds", () => {
  for (const [event, ref] of [
    ["pull_request", "refs/pull/1/merge"],
    ["pull_request", "refs/tags/v1"],
    ["push", "refs/heads/main"],
    ["push", "refs/heads/v1"],
    ["push", "refs/tags/preview"],
    [undefined, undefined],
  ]) {
    for (const only of [false, true]) {
      const scope = packageScope(event, ref, only);
      assert.equal(scope.desktop, false);
      assert.equal(scope.wheels, false);
    }
  }
});

test("manual builds and version tags always have all four targets", () => {
  for (const [event, ref] of [
    ["workflow_dispatch", "refs/heads/main"],
    ["workflow_dispatch", "refs/heads/feature"],
    ["push", "refs/tags/v26.12.1"],
  ]) {
    const scope = packageScope(event, ref);
    assert.equal(scope.desktop, true);
    assert.equal(scope.wheels, true);
    assert.deepEqual(scope.matrix.include.map(({ target }) => target).sort(), [
      "darwin-arm64",
      "darwin-x64",
      "linux-x64",
      "win32-x64",
    ]);
  }
});

test("only a manual run can restrict builds to SDK wheels", () => {
  const manual = packageScope("workflow_dispatch", "refs/heads/main", true);
  assert.equal(manual.desktop, false);
  assert.equal(manual.wheels, true);
  const tag = packageScope("push", "refs/tags/v26.12.1", true);
  assert.equal(tag.desktop, true);
  assert.equal(tag.wheels, true);
  assert.deepEqual(manual.matrix, tag.matrix);
});

test("workflow outputs do not require history or a changed-file list", () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "vibe-ci-scope-"));
  try {
    for (const event of ["pull_request", "push", "workflow_dispatch"]) {
      const ref = event === "push" ? "refs/tags/v26.12.1" : "refs/heads/main";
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
            WHEELS_ONLY: "true",
            APPROVE: "false",
            REVIEW: "",
          },
        },
      );
      const lines = readFileSync(output, "utf8").trim().split("\n");
      assert.equal(lines[0], `desktop=${event === "push"}`);
      assert.equal(lines[1], `wheels=${event !== "pull_request"}`);
      assert.equal(lines[2], `integration=${event !== "workflow_dispatch"}`);
      assert.equal(lines[3], "publish=false");
      assert.deepEqual(
        JSON.parse(lines[4].slice("matrix=".length)),
        packageScope(event, ref).matrix,
      );
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("approval requires exactly one reviewed tag and never builds packages", () => {
  const tag = "refs/tags/v26.12.1";
  const review = "1234:" + "a".repeat(64);
  const manual = (
    ref: string,
    only = false,
    approve = true,
    receipt = review,
  ) => packageScope("workflow_dispatch", ref, only, approve, receipt);
  const release = manual(tag);
  assert.equal(release.publish, true);
  assert.equal(release.integration || release.desktop || release.wheels, false);
  for (const ref of [
    "refs/heads/main",
    "refs/heads/v26.12.1",
    "refs/tags/v1",
    "refs/tags/preview",
  ]) {
    assert.throws(() => manual(ref));
  }
  assert.throws(() => manual(tag, true));
  assert.throws(() => manual(tag, false, false));
  assert.throws(() => manual(tag, false, false, ""));
  assert.throws(() => manual("refs/heads/main", false, false));
  assert.throws(() => manual("refs/heads/main", false, true, ""));
  for (const receipt of [
    "",
    "0:" + "a".repeat(64),
    review + "\n",
    review + "a",
    "/tmp/file",
  ])
    assert.throws(() => manual(tag, false, true, receipt));
  assert.throws(() => packageScope("push", "refs/tags/v1"));
  for (const event of ["push", "pull_request"])
    assert.equal(packageScope(event, tag, false, true, review).publish, false);
});
