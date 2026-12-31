import { appendFileSync } from "node:fs";

// A candidate is built on demand. A tag rebuilds the same four targets before
// publishing. Ordinary pushes and PRs only run the Linux checks.
export function desktopScope(
  event: string | undefined,
  ref: string | undefined,
) {
  return {
    desktop:
      event === "workflow_dispatch" ||
      (event === "push" && Boolean(ref?.startsWith("refs/tags/v"))),
    matrix: {
      include: [
        { os: "ubuntu-24.04", target: "linux-x64" },
        { os: "macos-15", target: "darwin-arm64" },
        { os: "windows-2025", target: "win32-x64" },
        { os: "macos-15-intel", target: "darwin-x64" },
      ],
    },
  };
}

if (import.meta.main) {
  const { desktop, matrix } = desktopScope(
    process.env.GITHUB_EVENT_NAME,
    process.env.GITHUB_REF,
  );
  appendFileSync(
    process.env.GITHUB_OUTPUT!,
    `desktop=${desktop}\nmatrix=${JSON.stringify(matrix)}\n`,
  );
  console.log(desktop ? "All desktop platforms" : "Linux checks only");
}
