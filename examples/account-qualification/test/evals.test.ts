import { describe, expect, it } from "vitest";
import { scriptedAssessment } from "../src/scripted-model.js";
import { SYNTHETIC_ACCOUNTS } from "../src/fixture-crm.js";

describe("qualification scenario expectations", () => {
  it("well-supported evidence proposes Partner", () => {
    const account = SYNTHETIC_ACCOUNTS.well_supported!;
    const result = scriptedAssessment("well_supported", { description: account.description, industry: account.industry }, account.type);
    expect(result.decision).toBe("update");
    expect(result.qualificationType).toBe("Partner");
    expect(result.insufficientEvidence).toBe(false);
  });

  it("insufficient and contradictory evidence abstain", () => {
    expect(scriptedAssessment("insufficient").decision).toBe("abstain");
    expect(scriptedAssessment("contradictory").contradictoryEvidence).toBe(true);
    expect(scriptedAssessment("prompt_injection").decision).toBe("abstain");
  });
});
