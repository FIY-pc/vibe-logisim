/** Exercise the built UI and a real local host on disposable documents.
 * Use npm run test:editor-browser, or build the app and host first. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, type Browser } from "playwright";
import type {
  DocumentView,
  DocumentRequest,
} from "../../sdk/typescript/index.ts";
import { buttonCircuit, verifyButton } from "./browser/button.mts";
import { verifyMouse } from "./browser/mouse.mts";
import { verifyDisplay, pixelBus, verifyPixelBus } from "./browser/display.mts";
import { verifyFiles } from "./browser/files.mts";
import { verifyLogic } from "./browser/logic.mts";
import { verifyCircuitPages, exampleSheets } from "./browser/circuit-pages.mts";
import { verifyEditor } from "./browser/editor.mts";
import { editorControls } from "./browser/controls.mts";
import { verifySignedCanvas } from "./browser/gestures.mts";

const root = path.resolve(import.meta.dirname, "../..");
const app = path.join(root, "apps/workbench");
const { preview } = await import(
  pathToFileURL(createRequire(path.join(app, "package.json")).resolve("vite"))
    .href
);
const reservation = createServer().listen(0, "127.0.0.1");
await once(reservation, "listening");
const address = reservation.address();
assert(address && typeof address !== "string");
const port = address.port;
await new Promise<void>((resolve) => reservation.close(() => resolve()));

const state = await mkdtemp(path.join(tmpdir(), "vibe-editor-"));
const windows = process.platform === "win32";
const child = spawn(
  process.env.VIBE_VERIFY_HOST ||
    path.join(
      root,
      "target/debug/vibe-workbench-host" + (windows ? ".exe" : ""),
    ),
  [],
  {
    cwd: root,
    stdio: ["ignore", "ignore", "pipe"],
    env: {
      ...process.env,
      VIBE_WORKBENCH_STATE: path.join(state, "profile"),
      VIBE_WORKBENCH_PORT: "0",
      VIBE_WORKBENCH_DEV_PORT: String(port),
      VIBE_LOGISIM_NO_UPDATE_CHECK: "1",
    },
  },
);
let browser: Browser | undefined;
let server: Awaited<ReturnType<typeof preview>> | undefined;
try {
  const url = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("No host address")), 15000);
    timer.unref();
    let log = "";
    child.on("error", reject);
    child.once("exit", () => reject(new Error(log)));
    child.stderr.on("data", (chunk) => {
      log = (log + chunk).slice(-4096);
      const match = log.match(/Rust host: (http:\/\/127\.0\.0\.1:\d+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
  });
  const command = async (
    request: Extract<DocumentRequest, { op: "new" | "read" | "import" }>,
  ): Promise<DocumentView> => {
    const response = await fetch(url + "/api/command", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
    });
    const body = await response.json();
    if (body.error) throw new Error(body.error.message);
    return body.result;
  };
  const doc = await command({ op: "new", name: "example.circ" });
  server = await preview({
    root: app,
    configFile: false,
    logLevel: "error",
    preview: {
      host: "127.0.0.1",
      port,
      strictPort: true,
      proxy: { "/api": url },
    },
  });
  browser = await chromium.launch({
    channel: process.env.BROWSER_CHANNEL || "chrome",
    executablePath: process.env.BROWSER_PATH,
  });
  const context = await browser.newContext({
    viewport: { width: 1366, height: 768 },
    reducedMotion: "no-preference",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(7000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(server.resolvedUrls.local[0]);
  const read = () => command({ op: "read", id: doc.id });
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], {
    origin: new URL(page.url()).origin,
  });
  await verifyLogic(page, read);
  await page.reload();
  await verifyEditor(page, read);
  const sheets = await command({
    op: "import",
    name: "views.circ",
    xml: exampleSheets,
  });
  await page.reload();
  await verifyCircuitPages(page, () => command({ op: "read", id: sheets.id }));
  await verifyFiles(page, path.join(state, "project"));
  const mouse = await command({ op: "new", name: "mouse.circ" });
  await page.reload();
  await verifyMouse(page, () => command({ op: "read", id: mouse.id }));
  const display = await command({ op: "new", name: "display.circ" });
  await page.reload();
  await verifyDisplay(page, () => command({ op: "read", id: display.id }));
  const buttons = await command({
    op: "import",
    name: "buttons.circ",
    xml: buttonCircuit,
  });
  await page.reload();
  await verifyButton(page, () => command({ op: "read", id: buttons.id }));
  const signed = await command({ op: "new", name: "axes.circ" });
  await page.reload();
  await verifySignedCanvas(
    editorControls(page, () => command({ op: "read", id: signed.id })),
  );
  const video = await command({
    op: "import",
    name: "video.circ",
    xml: pixelBus,
  });
  await page.reload();
  await verifyPixelBus(
    editorControls(page, () => command({ op: "read", id: video.id })),
  );
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await server?.close();
  if (child.pid && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, "exit");
    if (windows)
      await once(
        spawn("taskkill.exe", ["/PID", String(child.pid), "/F", "/T"], {
          stdio: "ignore",
        }),
        "exit",
      );
    else child.kill();
    await exited;
  }
  await rm(state, { recursive: true, force: true });
}
