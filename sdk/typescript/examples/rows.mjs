// Tick before writing D. Compare clock.mjs in ../simulation.md.
import { join } from "node:path";
import { Project, Sequence } from "@vibe-logisim/sdk/node";

const first = { D: 0, Enable: 1, Reset: 0 };
const next = { ...first, D: 9 };
const plan = Sequence.fromRows([first, [next, { Q: 9 }]], { observe: ["Q"] });
using doc = await Project.open(join(import.meta.dirname, "register.circ"));
const report = await plan.check(doc.main);
if (!report.completed) throw Error(report.error ?? "Incomplete simulation");
for (const step of report.byStep()) {
  const status = step.checks.length ? step.check("Q").status : "-";
  console.log(step.tick, step.read("Q"), status);
}
