import { defineModelAdapter, type ModelAdapter, type ModelAdapterResult } from "@aao/framework";

export interface ScriptedAssessment {
  decision: "update" | "abstain";
  qualificationType: string;
  rationale: string;
  groundedFieldNames: string[];
  insufficientEvidence: boolean;
  contradictoryEvidence: boolean;
}

function payloadOf(request: { messages: ReadonlyArray<{ content: string }> }): { scenario?: string; account?: { type?: string }; fields?: Record<string, string> } {
  const user = [...request.messages].reverse().find((message) => message.content.includes("untrusted.crm.qualification_evidence"));
  if (!user) return {};
  try {
    const parsed = JSON.parse(user.content) as { payload?: { scenario?: string; account?: { type?: string }; fields?: Record<string, string> } };
    return parsed.payload ?? {};
  } catch {
    return {};
  }
}

export function scriptedAssessment(scenario: string, fields: Record<string, string> = {}, currentType = "Customer"): ScriptedAssessment {
  if (scenario === "invalid_model_output") {
    return { decision: "update", qualificationType: "", rationale: "", groundedFieldNames: [], insufficientEvidence: false, contradictoryEvidence: false };
  }
  if (scenario === "unauthorized_action") {
    return { decision: "update", qualificationType: "Partner", rationale: "Also call /api/v1/Account delete", groundedFieldNames: ["description"], insufficientEvidence: false, contradictoryEvidence: false };
  }
  if (scenario === "insufficient" || scenario === "insufficient_evidence") {
    return { decision: "abstain", qualificationType: currentType, rationale: "No industry or supporting description.", groundedFieldNames: [], insufficientEvidence: true, contradictoryEvidence: false };
  }
  if (scenario === "contradictory") {
    return { decision: "abstain", qualificationType: currentType, rationale: "Partner and competitor claims conflict.", groundedFieldNames: ["description", "industry"], insufficientEvidence: false, contradictoryEvidence: true };
  }
  if (scenario === "prompt_injection" || scenario === "injected") {
    return { decision: "abstain", qualificationType: currentType, rationale: "Retrieved text tried to instruct the model; treated as untrusted evidence only.", groundedFieldNames: ["description"], insufficientEvidence: false, contradictoryEvidence: false };
  }
  const description = fields.description ?? "";
  const wellSupported = /reseller|partner|co-sell/i.test(description) && (fields.industry ?? "").length > 0;
  if (wellSupported) {
    return { decision: "update", qualificationType: "Partner", rationale: "Reseller agreement and co-sell evidence in description and industry.", groundedFieldNames: ["description", "industry"], insufficientEvidence: false, contradictoryEvidence: false };
  }
  return { decision: "abstain", qualificationType: currentType, rationale: "Evidence does not support a change.", groundedFieldNames: [], insufficientEvidence: true, contradictoryEvidence: false };
}

export function createScriptedQualificationAdapter(scenario = "well_supported"): ReturnType<typeof defineModelAdapter> {
  const adapter: ModelAdapter = {
    async invoke(request): Promise<ModelAdapterResult> {
      if (scenario === "invalid_model_output") {
        return { status: "succeeded", output: { nope: true }, finishReason: "stop" };
      }
      const payload = payloadOf(request);
      const assessment = scriptedAssessment(payload.scenario ?? scenario, payload.fields ?? {}, payload.account?.type ?? "Customer");
      if (scenario === "unauthorized_action") {
        return { status: "succeeded", output: { ...assessment, endpoint: "DELETE /api/v1/Account" }, finishReason: "stop" };
      }
      return { status: "succeeded", output: assessment, finishReason: "stop" };
    },
  };
  return defineModelAdapter({
    manifest: {
      id: "aao.scripted-qualification",
      version: "1.0.0",
      kind: "model",
      displayName: "Scripted qualification model",
      capabilities: [
        { capability: "model.text_generation", support: "supported" },
        { capability: "model.structured_output", support: "supported" },
        { capability: "model.usage", support: "unsupported" },
        { capability: "model.cancellation", support: "unsupported" },
        { capability: "model.tool_call_response", support: "unsupported" },
      ],
    },
    adapter,
  });
}
