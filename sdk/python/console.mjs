// Give the Windows GUI executable explicit pipes, including in a console
// with redirected output. The desktop owns the CLI syntax and exit codes.
import { spawn } from "node:child_process";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../../../..");
const app = spawn(
  path.join(root, "vibe-logisim.exe"),
  ["--sdk", ...process.argv.slice(2)],
  {
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  },
);
app.stdout.pipe(process.stdout);
app.stderr.pipe(process.stderr);
app.once("error", (error) => console.error(error.message));
app.once("close", (code) => {
  process.exitCode = code ?? 1;
});
