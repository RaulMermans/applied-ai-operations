import { z } from "zod";
import { aaoEnvSchema, logLevelSchema, parseEnv, type AaoEnv, type EnvRecord, type LogLevel } from "./env.js";

const workerEnvSchema = z.object({
  AAO_ENV: aaoEnvSchema.default("development"),
  AAO_LOG_LEVEL: logLevelSchema.default("info"),
  AAO_WORKER_ID: z.string().min(1).default("aao-worker-local"),
});

export type WorkerConfig = {
  env: AaoEnv;
  logLevel: LogLevel;
  workerId: string;
};

export function loadWorkerConfig(env: EnvRecord): WorkerConfig {
  const parsed = parseEnv(workerEnvSchema, env, "worker configuration");
  return {
    env: parsed.AAO_ENV,
    logLevel: parsed.AAO_LOG_LEVEL,
    workerId: parsed.AAO_WORKER_ID,
  };
}

const integer = (fallback: number, minimum: number, maximum: number) => z.coerce.number().int().min(minimum).max(maximum).default(fallback);
const workerExecutionEnvSchema = z.object({
  AAO_PROJECT_ROOT: z.string().min(1).optional(),
  AAO_WORKER_CONCURRENCY: integer(4, 1, 64),
  AAO_WORKER_POLL_MS: integer(500, 50, 60_000),
  AAO_WORKER_LEASE_MS: integer(30_000, 1_000, 600_000),
  AAO_WORKER_HEARTBEAT_MS: integer(10_000, 100, 300_000),
  AAO_WORKER_SHUTDOWN_MS: integer(25_000, 0, 600_000),
  AAO_WORKER_MAX_RETRIES: integer(5, 0, 5),
  AAO_WORKER_RETRY_BASE_MS: integer(2_000, 10, 600_000),
  AAO_WORKER_RETRY_MAX_MS: integer(60_000, 10, 3_600_000),
  AAO_WORKER_HEALTH_HOST: z.string().min(1).default("127.0.0.1"),
  AAO_WORKER_HEALTH_PORT: z.coerce.number().int().min(0).max(65_535).optional(),
}).refine((value) => value.AAO_WORKER_HEARTBEAT_MS * 2 <= value.AAO_WORKER_LEASE_MS, { path: ["AAO_WORKER_HEARTBEAT_MS"], message: "must be at most half of AAO_WORKER_LEASE_MS, so that one lost heartbeat does not lose the lease" });

/** How a worker claims and runs durable jobs (ADR-051). Without `projectRoot` the worker stays idle. */
export type WorkerExecutionConfig = {
  projectRoot?: string;
  concurrency: number;
  pollMs: number;
  leaseMs: number;
  heartbeatMs: number;
  shutdownMs: number;
  maxRetries: number;
  retryBaseMs: number;
  retryMaxMs: number;
  healthHost: string;
  healthPort?: number;
};

export function loadWorkerExecutionConfig(env: EnvRecord): WorkerExecutionConfig {
  const parsed = parseEnv(workerExecutionEnvSchema, env, "worker execution configuration");
  return {
    ...(parsed.AAO_PROJECT_ROOT ? { projectRoot: parsed.AAO_PROJECT_ROOT } : {}),
    concurrency: parsed.AAO_WORKER_CONCURRENCY,
    pollMs: parsed.AAO_WORKER_POLL_MS,
    leaseMs: parsed.AAO_WORKER_LEASE_MS,
    heartbeatMs: parsed.AAO_WORKER_HEARTBEAT_MS,
    shutdownMs: parsed.AAO_WORKER_SHUTDOWN_MS,
    maxRetries: parsed.AAO_WORKER_MAX_RETRIES,
    retryBaseMs: parsed.AAO_WORKER_RETRY_BASE_MS,
    retryMaxMs: parsed.AAO_WORKER_RETRY_MAX_MS,
    healthHost: parsed.AAO_WORKER_HEALTH_HOST,
    ...(parsed.AAO_WORKER_HEALTH_PORT !== undefined ? { healthPort: parsed.AAO_WORKER_HEALTH_PORT } : {}),
  };
}
