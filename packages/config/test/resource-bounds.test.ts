import { describe, expect, it } from "vitest";
import { CompanyConfigError } from "../src/errors.js";
import { validateCompanyManifest } from "../src/company-validation.js";

describe("company manifest resource bounds", () => {
  it("rejects cyclic objects before schema work", () => {
    const cyclic: Record<string, unknown> = { schemaVersion: 1 };
    cyclic.self = cyclic;
    expect(() => validateCompanyManifest(cyclic)).toThrow(CompanyConfigError);
  });
});
