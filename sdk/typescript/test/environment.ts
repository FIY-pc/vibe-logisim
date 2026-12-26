import type { TestContext } from "node:test";

function apply(values: NodeJS.ProcessEnv) {
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

// Children spawned without an explicit env can inherit the native environment
// even if process.env was replaced. Update and restore only the fixture's keys.
export function testEnv(t: TestContext, values: NodeJS.ProcessEnv) {
  const previous: NodeJS.ProcessEnv = {};
  for (const key of Object.keys(values)) previous[key] = process.env[key];
  t.after(() => apply(previous));
  apply(values);
}
