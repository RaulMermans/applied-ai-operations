import { describe, expect, it } from "vitest";
import { ConfigValidationError, loadWorkerConfig, loadWorkerExecutionConfig } from "../src/index.js";

describe("loadWorkerConfig", () => {
  it("applies documented defaults for an empty environment", () => {
    const config = loadWorkerConfig({});

    expect(config).toEqual({
      env: "development",
      logLevel: "info",
      workerId: "aao-worker-local",
    });
  });

  it("honors explicit overrides", () => {
    const config = loadWorkerConfig({
      AAO_ENV: "test",
      AAO_LOG_LEVEL: "debug",
      AAO_WORKER_ID: "worker-7",
    });

    expect(config).toEqual({
      env: "test",
      logLevel: "debug",
      workerId: "worker-7",
    });
  });

  it("rejects an empty worker id", () => {
    expect(() => loadWorkerConfig({ AAO_WORKER_ID: "" })).toThrow(ConfigValidationError);
  });

  it("rejects an unrecognized environment", () => {
    expect(() => loadWorkerConfig({ AAO_ENV: "staging" })).toThrow(ConfigValidationError);
  });

  it("rejects an unrecognized log level", () => {
    expect(() => loadWorkerConfig({ AAO_LOG_LEVEL: "verbose" })).toThrow(ConfigValidationError);
  });

  it("loads independently from two isolated env objects", () => {
    const a = loadWorkerConfig({ AAO_WORKER_ID: "worker-a" });
    const b = loadWorkerConfig({ AAO_WORKER_ID: "worker-b" });

    expect(a.workerId).toBe("worker-a");
    expect(b.workerId).toBe("worker-b");
  });
});

describe("loadWorkerExecutionConfig", () => {
  it("stays idle without a project and uses the documented defaults", () => {
    expect(loadWorkerExecutionConfig({})).toEqual({ concurrency: 4, pollMs: 500, leaseMs: 30_000, heartbeatMs: 10_000, shutdownMs: 25_000, maxRetries: 5, retryBaseMs: 2_000, retryMaxMs: 60_000, healthHost: "127.0.0.1" });
  });

  it("requires at least two heartbeats per lease", () => {
    expect(loadWorkerExecutionConfig({ AAO_WORKER_LEASE_MS: "1000", AAO_WORKER_HEARTBEAT_MS: "500" })).toMatchObject({ leaseMs: 1_000, heartbeatMs: 500 });
    expect(() => loadWorkerExecutionConfig({ AAO_WORKER_LEASE_MS: "1000", AAO_WORKER_HEARTBEAT_MS: "501" })).toThrow(ConfigValidationError);
  });

  it.each([["AAO_WORKER_CONCURRENCY", "0"], ["AAO_WORKER_MAX_RETRIES", "6"], ["AAO_WORKER_POLL_MS", "soon"], ["AAO_WORKER_HEALTH_PORT", "70000"]])("rejects %s=%s", (name, value) => {
    expect(() => loadWorkerExecutionConfig({ [name]: value })).toThrow(ConfigValidationError);
  });
});
