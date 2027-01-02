/** Run the product resources outside the checkout with no system Java/Node on the child PATH. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { unzipSync } from "fflate";
import { mkdtemp, cp, rm, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import path from "node:path";
import { runAndCleanUp } from "./verify-host.mts";
import { retryWindowsFileOperation } from "./windows-file-operation.mts";
import { verifyNodeRuntime } from "./verify-node.mts";
import { verifyJavaRuntime } from "./verify-java.mts";
const root = path.resolve(import.meta.dirname, "../..");
// Windows host canonicalization returns verbatim paths. Keep spaces and Unicode
// here so the actual packaged JVM must load these paths, not just simple CI paths.
const directory = await mkdtemp(
  path.join(tmpdir(), "Vibe product 电路 check "),
);
async function verifyProduct() {
  const resources = path.join(directory, "resources/workbench");
  await cp(path.join(root, ".workbench-cache/product"), resources, {
    recursive: true,
    dereference: true,
  });
  const native = path.join(resources, "native");
  const manifest = JSON.parse(
    await readFile(path.join(resources, "product.json"), "utf8"),
  );
  assert.equal(manifest.logisimLegacy, undefined);
  assert.equal(manifest.displayJarSha256, undefined);
  assert(!(await readdir(native)).includes("vibe-display.jar"));
  const library = await readFile(path.join(native, "vibe-peripherals.jar"));
  assert.equal(
    createHash("sha256").update(library).digest("hex"),
    manifest.peripheralsJarSha256,
  );
  const entries = unzipSync(library);
  assert.match(
    Buffer.from(entries["META-INF/MANIFEST.MF"]).toString(),
    /^Library-Class: vibe\.peripherals\.PeripheralLibrary\r?$/m,
  );
  const ext = "crates/logisim-runtime/java/extensions";
  const verify = async (name: string, file: string) => {
    const member = "META-INF/" + name;
    const expected = await readFile(path.join(root, file));
    assert(entries[member] && expected.equals(entries[member]), member);
    delete entries[member];
  };
  await verify("LICENSE", "LICENSE");
  await verify("BUILD.txt", ext + "/peripherals-build.txt");
  for (const name of [
    "Artwork",
    "Formula",
    "InputSurface",
    "Inputs",
    "Panel",
    "VramPanel",
    "PeripheralLibrary",
  ])
    await verify(`src/${name}.java`, `${ext}/peripherals/${name}.java`);
  await verify(
    "src/Vram.java",
    "crates/logisim-runtime/java/native/vibe/peripherals/Vram.java",
  );
  assert(entries["vibe/peripherals/PeripheralLibrary.class"]);
  assert(entries["vibe/peripherals/Vram.class"]);
  assert(entries["vibe/peripherals/VramPanel.class"]);
  for (const [name, bytes] of Object.entries(entries)) {
    if (name === "META-INF/MANIFEST.MF") continue;
    assert.match(name, /^vibe\/peripherals\/[\w$]+\.class$/);
    assert.equal(Buffer.from(bytes).readUInt16BE(6), 52);
  }
  assert.equal(
    (await readdir(native)).some((name) => name.endsWith(".exe")),
    false,
  );
  const digest = manifest.logisim.sha256;
  assert.deepEqual((await readdir(path.join(native, "classes"))).sort(), [
    digest + ".catalog.xml",
    digest + ".jar",
  ]);
  await verifyJavaRuntime(
    path.join(resources, "runtimes/java"),
    "relocated product runtime",
  );
  await verifyNodeRuntime(resources, "relocated product Node runtime");
  const binary =
    "vibe-workbench-host" + (process.platform === "win32" ? ".exe" : "");
  const host = path.join(directory, binary);
  await cp(path.join(root, "target/debug", binary), host);
  const env = {
    ...process.env,
    VIBE_VERIFY_HOST: host,
    VIBE_VERIFY_CWD: directory,
    VIBE_WORKBENCH_RESOURCES: resources,
  };
  for (const key of Object.keys(env))
    if (key.toLowerCase() === "path") delete env[key as keyof typeof env];
  Object.assign(env, { PATH: path.join(directory, "no-system-runtimes") });
  for (const key of [
    "VIBE_LOGISIM_JAR",
    "VIBE_LOGISIM_LEGACY_JAR",
    "VIBE_LOGISIM_AGENT_ROOT",
    "VIBE_LOGISIM_NODE",
    "NODE_PATH",
    "JAVA_HOME",
  ])
    delete env[key as keyof typeof env];
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [path.join(root, "scripts/workbench/verify.mts")],
      { cwd: directory, env, stdio: "inherit" },
    );
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0
        ? resolve()
        : reject(new Error("Relocated product verification exited " + code)),
    );
  });
  console.log(
    "Verified relocated resources with bundled Java and Node, precompiled bridge, local model, and an empty system runtime PATH.",
  );
}
await runAndCleanUp(verifyProduct, () =>
  retryWindowsFileOperation(() =>
    rm(directory, { recursive: true, force: true }),
  ),
);
