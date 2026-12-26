import { describe, expect, it } from "vitest";
import { decideSecurity, SECURITY_VERDICTS } from "../../../scripts/sdk-security.mjs";
import { parsePnpmClosureEntry } from "../../../scripts/sdk-consumer.mjs";
import { npmTag, SDK_VERSION } from "../../../scripts/sdk-package.mjs";
import { AAO_SDK_PRERELEASE } from "../src/sdk-identity.js";
import { FRAMEWORK_PIN } from "../../../apps/control-plane/src/studio/pin.js";

const hex = (digit: string) => digit.repeat(64);
const now = Date.parse("2026-12-03T12:00:00.000Z");
const sdk = { sourceCommit: "a".repeat(40), version: "0.1.0-alpha.6", manifestSha256: hex("b"),
  consumer: { npm: { runtimeLockSha256: hex("c") }, pnpm: { runtimeLockSha256: hex("d") } } };
const consumer = (packageManager: "npm" | "pnpm") => ({ packageManager,
  runtimeLockSha256: sdk.consumer[packageManager].runtimeLockSha256, auditSha256: hex("e"),
  runtimeClosure: [{ name: "@aao/framework", version: sdk.version }], registry: "https://registry.npmjs.org/",
  auditExitCode: 0, auditCounts: { low: 0, moderate: 0, high: 0, critical: 0 },
  auditedAt: new Date(now).toISOString(), advisories: [] as Array<{ id: string; severity: string }> });
const report = () => ({ schemaVersion: 1, suite: "aao.sdk.security", sourceCommit: sdk.sourceCommit,
  version: sdk.version, manifestSha256: sdk.manifestSha256, exceptions: [], consumers: [consumer("npm"), consumer("pnpm")] });

describe("SDK dependency-security policy", () => {
  it("reports pnpm runtime packages before peer suffixes", () => {
    expect(parsePnpmClosureEntry("ai@6.0.220_zod@4.6.7")).toEqual({ name: "ai", version: "6.0.220" });
    expect(parsePnpmClosureEntry("@ai-sdk+provider-utils@4.0.36_zod@4.6.7")).toEqual({ name: "@ai-sdk/provider-utils", version: "4.0.36" });
  });
  it("passes current, matching, empty npm and pnpm runtime audits", () =>
    expect(decideSecurity(report(), sdk, now)).toBe(SECURITY_VERDICTS.PASS));

  it("blocks a high advisory even when technical qualification passed", () => {
    const evidence = report();
    evidence.consumers[0]!.advisories.push({ id: "GHSA-mrhx-c7xc-m3w5", severity: "high" });
    evidence.consumers[0]!.auditCounts.high = 1;
    evidence.consumers[0]!.auditExitCode = 1;
    expect(decideSecurity(evidence, sdk, now)).toBe(SECURITY_VERDICTS.BLOCKED);
  });

  it("blocks low findings pending an explicit publication-policy decision", () => {
    const evidence = report();
    evidence.consumers[1]!.advisories.push({ id: "GHSA-866g-f22w-33x8", severity: "low" });
    evidence.consumers[1]!.auditCounts.low = 1;
    evidence.consumers[1]!.auditExitCode = 1;
    expect(decideSecurity(evidence, sdk, now)).toBe(SECURITY_VERDICTS.BLOCKED);
  });

  it("fails closed for missing, stale, mismatched, or failed audits", () => {
    expect(decideSecurity({ ...report(), consumers: [consumer("npm")] }, sdk, now)).toBe(SECURITY_VERDICTS.NOT_VERIFIED);
    const stale = report(); stale.consumers[0]!.auditedAt = new Date(now - 25 * 60 * 60 * 1000).toISOString();
    expect(decideSecurity(stale, sdk, now)).toBe(SECURITY_VERDICTS.NOT_VERIFIED);
    expect(decideSecurity({ ...report(), manifestSha256: hex("f") }, sdk, now)).toBe(SECURITY_VERDICTS.NOT_VERIFIED);
    const changed = report(); changed.consumers[1]!.runtimeLockSha256 = hex("f");
    expect(decideSecurity(changed, sdk, now)).toBe(SECURITY_VERDICTS.NOT_VERIFIED);
    const failed = report(); failed.consumers[0]!.auditExitCode = 2;
    expect(decideSecurity(failed, sdk, now)).toBe(SECURITY_VERDICTS.NOT_VERIFIED);
  });

  it("rejects undocumented exceptions", () => {
    expect(decideSecurity({ ...report(), exceptions: [{ id: "GHSA-mrhx-c7xc-m3w5" }] }, sdk, now)).toBe(SECURITY_VERDICTS.NOT_VERIFIED);
  });
});

describe("release version", () => {
  it("is one version everywhere, and a prerelease never gets the npm tag `latest`", () => {
    expect([AAO_SDK_PRERELEASE, FRAMEWORK_PIN]).toEqual([SDK_VERSION, SDK_VERSION]);
    expect(npmTag(SDK_VERSION)).toBe("rc");
    expect(["0.1.0-alpha.9", "1.0.0-rc.12", "1.0.0"].map(npmTag)).toEqual(["alpha", "rc", "latest"]);
  });
});
