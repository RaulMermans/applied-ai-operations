import { describe, expect, it } from "vitest";
import { grantRuntime, migrate } from "@aao/durability-postgres";
import { withDatabase } from "../../../packages/durability-postgres/test-postgres/own-database.js";
import { startStack, until } from "../../worker/test-postgres/harness.js";
import { startHosted } from "./hosted.js";

/** Real processes against a database whose store version changes (ADR-055). */
const UPGRADED = "UPDATE aao.store_meta SET store_version = store_version + 1";

describe("the store version, seen by whole processes", () => {
  it("workers and Studio start on their version, stop when it changes under them, and refuse to start again", () => withDatabase(async ({ url, pool }) => {
    await migrate(pool);
    const stack = await startStack(1, "account-qualification", url);
    try {
      const studio = await stack.startStudio();
      const workers = [await stack.startWorker("worker.a"), await stack.startWorker("worker.b")];
      await pool.query(UPGRADED);
      for (const worker of workers) {
        // Not 0: whoever watches the process must see that it did not stop on request.
        expect(await worker.exited).toBe(1);
        expect(worker.events("claim_failed")).toMatchObject([{ code: "DURABILITY_STORE_VERSION", failures: 1 }]);
        expect(worker.events("stopped")).toHaveLength(1);
      }
      expect((await studio.asRequester("/workflows/account-qualification-auto-resume/runs", { runId: "run.late", input: { accountId: "acc001" } })).status).toBeGreaterThanOrEqual(400);
      const message = /exit 1: .*startup_failed.*The store has version 2, which is newer than version 1 of this AAO/s;
      await expect(stack.startWorker("worker.c")).rejects.toThrow(message);
      await expect(stack.startStudio()).rejects.toThrow(message);
      expect((await pool.query("SELECT 1 FROM aao.jobs")).rowCount).toBe(0);
      expect(stack.espo.puts).toBe(0);
    } finally { await stack.stop(); }
  }));

  it("the hosted control plane stops too, and says how to migrate an older database", () => withDatabase(async ({ pool, role, runtimeUrl }) => {
    await migrate(pool);
    await grantRuntime(pool, role);
    const hosted = await startHosted("account-qualification", runtimeUrl);
    try {
      hosted.person("req", "acme", "requester");
      const requester = await hosted.signIn("req");
      const worker = await hosted.startWorker("worker.a");
      await pool.query(UPGRADED);
      expect(await worker.exited).toBe(1);
      await requester.act("/workflows/account-qualification-auto-resume/runs", { input: { accountId: "acc001" } }).catch(() => undefined);
      expect(await hosted.server.exited).toBe(1);
      await pool.query("UPDATE aao.store_meta SET store_version = 1");
      await pool.query("DELETE FROM aao.schema_migrations WHERE version = 3");
      const again = hosted.launch(hosted.SERVER);
      expect(await again.exited).toBe(1);
      await until("the reason", () => again.output.includes("run `aao-postgres migrate`"));
    } finally { await hosted.stop(); }
  }));
});
