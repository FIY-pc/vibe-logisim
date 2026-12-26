// Write D before ticking. Compare rows.mjs in ../simulation.md.
import { join } from "node:path";
import { Project } from "@vibe-logisim/sdk/node";

const initial = { D: 0, Enable: 1, Reset: 0 };
using doc = await Project.open(join(import.meta.dirname, "register.circ"));
await using sim = await doc.simulate({ initial });
await sim.set({ D: 9 });
await sim.tick(1);
console.log(sim.ticks, sim.read("Q"));
await sim.set({ Reset: 1 });
console.log(sim.ticks, sim.read("Q"));
await sim.set({ Reset: 0 });
console.log(sim.ticks, sim.read("Q"));
