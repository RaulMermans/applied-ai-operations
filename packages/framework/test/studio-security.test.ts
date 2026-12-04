import { describe, expect, it } from "vitest";
import { decideStudioSecurity, STUDIO_SECURITY_VERDICTS } from "../../../scripts/studio-security.mjs";

const hex = (digit: string) => digit.repeat(64);
const now = Date.parse("2026-12-04T12:00:00.000Z");
const expected = {
  sourceCommit: "a".repeat(40),
  version: "0.1.0-alpha.9",
  sdkManifestSha256: hex("b"),
  studioManifestSha256: hex("c"),
};

const report = () => ({
  schemaVersion: 1,
  suite: "aao.studio.security",
  sourceCommit: expected.sourceCommit,
  version: expected.version,
  sdkManifestSha256: expected.sdkManifestSha256,
  studioManifestSha256: expected.studioManifestSha256,
  exceptions: [],
  consumer: {
    registry: "https://registry.npmjs.org/",
    auditSha256: hex("d"),
    advisories: [] as Array<{ id: string }>,
    auditedAt: new Date(now).toISOString(),
    reactInstalledAsPackage: false,
  },
  frontend: {
    embedded: [
      { name: "react", detectedInAssets: true },
      { name: "react-dom", detectedInAssets: true },
    ],
  },
});

describe("Studio distribution security policy", () => {
  it("passes a current isolated audit with bundled React detected and not installed", () => {
    expect(decideStudioSecurity(report(), expected, now)).toBe(STUDIO_SECURITY_VERDICTS.PASS);
  });

  it("blocks unresolved npm advisories", () => {
    const evidence = report();
    evidence.consumer.advisories.push({ id: "GHSA-example" });
    expect(decideStudioSecurity(evidence, expected, now)).toBe(STUDIO_SECURITY_VERDICTS.BLOCKED);
  });

  it("fails closed when React is missing from compiled assets or installed as a package", () => {
    const missing = report();
    missing.frontend.embedded = [{ name: "react", detectedInAssets: false }, { name: "react-dom", detectedInAssets: true }];
    expect(decideStudioSecurity(missing, expected, now)).toBe(STUDIO_SECURITY_VERDICTS.NOT_VERIFIED);
    const installed = report();
    installed.consumer.reactInstalledAsPackage = true;
    expect(decideStudioSecurity(installed, expected, now)).toBe(STUDIO_SECURITY_VERDICTS.NOT_VERIFIED);
  });

  it("fails closed for stale or mismatched identity", () => {
    const stale = report();
    stale.consumer.auditedAt = new Date(now - 25 * 60 * 60 * 1000).toISOString();
    expect(decideStudioSecurity(stale, expected, now)).toBe(STUDIO_SECURITY_VERDICTS.NOT_VERIFIED);
    expect(decideStudioSecurity({ ...report(), sdkManifestSha256: hex("f") }, expected, now)).toBe(STUDIO_SECURITY_VERDICTS.NOT_VERIFIED);
  });
});
