import { expect, it } from "vitest";
import { startHealthServer } from "../src/health.js";

it("is not ready when the worker begins to stop while the database answers", async () => {
  let stopping = false;
  const server = await startHealthServer({
    host: "127.0.0.1", port: 0, check: async () => { stopping = true; },
    runner: { status: () => ({ stopping, active: 1, claimFailures: 0, lastPollAt: Date.now() }) },
  });
  try {
    const answer = await fetch(`http://127.0.0.1:${server.port}/readyz`);
    expect([answer.status, await answer.json()]).toEqual([503, { status: "stopping", active: 1 }]);
  } finally { await server.close(); }
});
