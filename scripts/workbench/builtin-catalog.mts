import { execFileSync } from "node:child_process";
import path from "node:path";

// The compatibility pack owns the version-specific names and icons. Ask
// its exact worker once at build time, never use a student's project here.
export function builtinCatalog(
  java: string,
  classes: string,
  jar: string,
  digest: string,
  source: string,
  scratch: string,
): Buffer {
  const groups = [
    "Wiring",
    "Gates",
    "Plexers",
    "Arithmetic",
    "Memory",
    "I/O",
    "Base",
    "TTL",
  ];
  const libs = groups
    .map((name, i) => `<lib name="${i}" desc="#${name}"/>`)
    .join("");
  const project = `<project source="${source}" version="1.0">${libs}<main name="main"/><options/><mappings/><toolbar/><circuit name="main"><a name="circuit" val="main"/></circuit></project>`;
  const specs = groups
    .map((name, i) => `<library id="${i}" desc="#${name}"/>`)
    .join("");
  const load = `<load name="palette.circ">${libs}<circuit name="main" components="" wires=""/></load>`;
  const request = `<request document="palette" revision="1">${load}<component-catalog circuit="main">${specs}</component-catalog></request>`;
  const input =
    [request, project]
      .map((text) => Buffer.from(text).toString("base64"))
      .join("\t") + "\n";
  const response = execFileSync(
    java,
    [
      "-Xmx384m",
      "-Djava.awt.headless=true",
      `-Duser.home=${scratch}`,
      `-Djava.util.prefs.userRoot=${scratch}`,
      "-cp",
      [classes, jar].join(path.delimiter),
      "com.cburch.logisim.file.CircuitWorker",
      jar,
      digest,
    ],
    {
      input,
      encoding: "utf8",
      timeout: 60000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    },
  );
  const [hello, reply] = response.trim().split(/\r?\n/);
  const [status, data] = reply?.split("\t") ?? [];
  const xml = Buffer.from(data ?? "", "base64");
  if (
    !hello?.startsWith("ok\t") ||
    status !== "ok" ||
    !xml.includes("<result") ||
    !groups.every((name) => xml.includes(`name="${name}"`)) ||
    !xml.includes('name="Pin"') ||
    !xml.includes('name="AND Gate"')
  )
    throw new Error(
      "The bundled Logisim component catalog could not be generated: " +
        xml.toString().slice(0, 200),
    );
  return xml;
}
