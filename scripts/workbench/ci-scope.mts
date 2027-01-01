import { appendFileSync } from "node:fs";

// An explicit SDK-only run skips the desktop suites. Tags always build both.
export function packageScope(
  event: string | undefined,
  ref: string | undefined,
  wheelsOnly = false,
) {
  const tag = event === "push" && Boolean(ref?.startsWith("refs/tags/v"));
  const manual = event === "workflow_dispatch";
  return {
    desktop: tag || (manual && !wheelsOnly),
    wheels: tag || manual,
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
  const { desktop, wheels, matrix } = packageScope(
    process.env.GITHUB_EVENT_NAME,
    process.env.GITHUB_REF,
    process.env.WHEELS_ONLY === "true",
  );
  appendFileSync(
    process.env.GITHUB_OUTPUT!,
    `desktop=${desktop}\nwheels=${wheels}\nmatrix=${JSON.stringify(matrix)}\n`,
  );
  console.log(
    desktop
      ? "Desktop and wheels"
      : wheels
        ? "Wheels only"
        : "Linux checks only",
  );
}
