/** Explicit maintenance command; startup and packaging use the checked-in snapshot. */
import { readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { format } from "prettier";
import previous from "../../packages/agent-runtime/src/models/catalog.direct.json" with { type: "json" };
import {
  normalize,
  overlay,
  toFeed,
  URL,
  VERSION,
} from "../../packages/agent-runtime/src/models/catalog-data.mts";

const text = process.argv[2]
  ? await readFile(process.argv[2], "utf8")
  : await (async () => {
      const response = await fetch(URL, {
        signal: AbortSignal.timeout(30_000),
        redirect: "error",
      });
      if (!response.ok) throw new Error(`Catalog HTTP ${response.status}`);
      return response.text();
    })();
// Package direct model IDs only. Qualified inventory entries stay in the
// runtime feed. Keep the original snapshot as a fallback for older IDs.
const existing = normalize(previous.providers);
const patch = normalize(JSON.parse(text));
const incoming = toFeed(overlay(existing, patch));
const providers = toFeed(existing);
let count = 0;
for (const [provider, data] of Object.entries(incoming)) {
  // Absence from today's feed does not invalidate an existing deployment.
  const models = { ...providers[provider]?.models };
  for (const [id, model] of Object.entries(data.models)) {
    if (id.includes("/") || !patch[provider]?.[id]) continue;
    models[id] = model;
    count++;
  }
  if (Object.keys(models).length)
    providers[provider] = {
      models: Object.fromEntries(
        Object.keys(models)
          .sort()
          .map((id) => [id, models[id]]),
      ),
    };
}
if (!count) throw new Error("No direct models found");
const snapshot = {
  version: VERSION,
  source: URL,
  license: "MIT",
  retrievedAt:
    JSON.stringify(providers) === JSON.stringify(previous.providers)
      ? previous.retrievedAt
      : (process.argv[2]
          ? (await stat(process.argv[2])).mtime
          : new Date()
        ).toISOString(),
  providers,
};
const target = path.resolve(
  import.meta.dirname,
  "../../packages/agent-runtime/src/models/catalog.direct.json",
);
await writeFile(
  target,
  await format(JSON.stringify(snapshot), { filepath: target }),
);
console.log(
  `Updated ${Object.keys(snapshot.providers).length} provider catalogs.`,
);
