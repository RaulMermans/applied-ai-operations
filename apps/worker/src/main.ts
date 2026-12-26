#!/usr/bin/env node
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { loadAuthMode, loadWorkerConfig, loadWorkerExecutionConfig } from "@aao/config";
import { startHealthServer } from "./health.js";
import { loadHostedWorkerProject, loadWorkerProject } from "./project.js";
import { createJobRunner } from "./runner.js";
import { executeJob } from "./execute.js";
import { Worker } from "./worker.js";

function log(event: string, extra: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ service: "aao-worker", at: new Date().toISOString(), event, ...extra }));
}

async function main(): Promise<void> {
  const config = loadWorkerConfig(process.env);
  const execution = loadWorkerExecutionConfig(process.env);
  // Two processes must not share a name. Fencing would still hold, but the Audit could not tell them apart.
  const workerId = process.env.AAO_WORKER_ID ? config.workerId : `${config.workerId}.${process.pid}.${randomBytes(3).toString("hex")}`;
  const worker = new Worker(workerId);

  let stopJobs: () => Promise<void> = async () => undefined;
  let exitCode = 0;
  let keepAlive: NodeJS.Timeout | undefined;
  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    log("shutting_down", { signal });
    clearInterval(keepAlive);
    try { await stopJobs(); } catch { log("shutdown_incomplete"); }
    worker.stop();
    log("stopped");
    process.exit(exitCode);
  };

  if (execution.projectRoot) {
    const root = resolve(execution.projectRoot);
    const project = loadAuthMode(process.env) === "hosted-oidc" ? await loadHostedWorkerProject(root, process.env) : await loadWorkerProject(root);
    await project.check();
    const runner = createJobRunner({
      backends: project.backends, workerId, log,
      onWrongStoreVersion: () => { exitCode = 1; void shutdown("store_version"); },
      concurrency: execution.concurrency, pollMs: execution.pollMs, leaseMs: execution.leaseMs, heartbeatMs: execution.heartbeatMs,
      execute: async (job, tenantId) => {
        const host = await project.hostFor(job, tenantId);
        if ("refused" in host) return { state: "parked", code: host.refused };
        return executeJob(job, { ...host, workflow: project.workflow, executor: { id: `worker:${workerId}`, type: "service" }, maxRetries: execution.maxRetries, retryBaseMs: execution.retryBaseMs, retryMaxMs: execution.retryMaxMs });
      },
    });
    const health = execution.healthPort === undefined ? undefined : await startHealthServer({ host: execution.healthHost, port: execution.healthPort, runner, check: () => project.check() });
    stopJobs = async () => {
      const { released } = await runner.stop(execution.shutdownMs);
      log("jobs_stopped", { released });
      await health?.close();
      // Work that was given back may still hold a connection. The process ends right after this, so it must not wait for it.
      await Promise.race([project.close(), new Promise((done) => setTimeout(done, 1_000))]);
    };
    runner.start();
    log("executing", { backend: project.kind, tenants: project.backends.length, concurrency: execution.concurrency, lease_ms: execution.leaseMs, ...(health ? { health_port: health.port } : {}) });
  } else {
    // Without a project there is nothing to run. This only keeps the process alive until a signal arrives.
    keepAlive = setInterval(() => {}, 1 << 30);
    log("idle", { reason: "AAO_PROJECT_ROOT is not set" });
  }

  worker.start();
  log("started", { environment: config.env, worker_id: worker.getWorkerId() });

  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((error: unknown) => {
  console.error(JSON.stringify({ service: "aao-worker", event: "startup_failed", reason: error instanceof Error ? error.message : "unknown" }));
  process.exit(1);
});
