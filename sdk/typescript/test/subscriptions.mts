import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient, HostError, type Listener } from "../index.ts";

test("one stream per client with independent subscription lifetimes", async () => {
  let opened = 0,
    closed = 0;
  let emit: Listener;
  const client = createClient({
    request: async () => {
      throw new Error("transport unavailable");
    },
    subscribe(listener) {
      opened++;
      emit = listener;
      listener({ topic: "resync", data: null });
      return () => {
        closed++;
      };
    },
  });
  const log: string[] = [];
  const receive: Listener = ({ topic }) => log.push(topic);
  const stopA = client.subscribe(receive);
  const stopB = client.subscribe(receive);
  client.subscribe(receive)();
  await Promise.resolve();
  assert.equal(opened, 1);
  assert.deepEqual(log, ["resync", "resync"]);
  stopA();
  stopA();
  emit!({ topic: "warning", data: { message: "changed" } });
  assert.deepEqual(log, ["resync", "resync", "warning"]);
  assert.equal(closed, 0);
  stopB();
  assert.equal(closed, 1);

  await assert.rejects(
    client.readFrame({ runId: "none" }, 0, 10),
    (error) => error instanceof HostError && error.code === "TIMEOUT",
  );
  assert.equal(opened, 2);
  assert.equal(closed, 2);
  await assert.rejects(
    client.status(),
    (error) =>
      error instanceof HostError &&
      error.code === "UNKNOWN" &&
      error.message === "transport unavailable",
  );
});
