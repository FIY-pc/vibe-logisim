import { appendFileSync } from "node:fs";

export function packageScope(
  event: string | undefined,
  ref: string | undefined,
  wheelsOnly = false,
  approve = false,
  review = "",
) {
  const versionTag = /^refs\/tags\/v\d+\.\d+\.\d+$/.test(ref ?? "");
  const draft = event === "push" && versionTag;
  const manual = event === "workflow_dispatch";
  const candidate = manual && !!ref?.startsWith("refs/heads/");
  const publish =
    manual &&
    versionTag &&
    approve &&
    !wheelsOnly &&
    /^[1-9]\d{0,19}:[a-f0-9]{64}$/.test(review);
  // A mistaken publication request must never fall back to a rebuild.
  if (manual && !publish && (!candidate || approve || review))
    throw new Error(
      "Choose a branch to build, or approve a reviewed version tag without wheels_only.",
    );
  if (event === "push" && ref?.startsWith("refs/tags/v") && !draft)
    throw new Error("Expected a version tag such as v26.12.1");
  return {
    desktop: draft || (candidate && !wheelsOnly),
    wheels: draft || candidate,
    integration: !publish && !(candidate && wheelsOnly),
    publish,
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
  const { matrix, ...checks } = packageScope(
    process.env.GITHUB_EVENT_NAME,
    process.env.GITHUB_REF,
    process.env.WHEELS_ONLY === "true",
    process.env.APPROVE === "true",
    process.env.REVIEW,
  );
  for (const [name, value] of Object.entries({ ...checks, matrix }))
    appendFileSync(
      process.env.GITHUB_OUTPUT!,
      `${name}=${JSON.stringify(value)}\n`,
    );
  console.log("Workbench jobs", checks);
}
