/** Keep the optional Java-free build separate from the compatibility bundle. */
import path from "node:path";

export const standalone = process.argv.includes("--standalone");
const workspaceCache = path.resolve(
  import.meta.dirname,
  "../../.workbench-cache",
);
export const packageCache = standalone
  ? path.join(workspaceCache, "standalone")
  : workspaceCache;
export const downloads = path.join(workspaceCache, "downloads");
export const portableExtension =
  process.platform === "linux" ? "tar.xz" : "zip";

export function releaseStem(version: string, target: string) {
  return `vibe-logisim-${version}-${target}${standalone ? "-standalone" : ""}`;
}
