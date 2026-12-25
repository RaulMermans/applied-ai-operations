import { defineModelAdapter, type ModelAdapterResult } from "@aao/framework";
import type { LiveModelTarget } from "./execution-mode.js";

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * Host-owned model adapter for Ollama's own API and for servers that offer
 * the OpenAI chat API. Uses Node's `fetch`. The answer is constrained to the
 * schema where the server supports it, and validated by the Workflow anyway.
 */
export function createLiveTriageAdapter(target: LiveModelTarget, apiKey?: string) {
  const ollama = target.kind === "ollama";
  return defineModelAdapter({
    manifest: {
      id: "aao.live-triage", version: "1.0.0", kind: "model", displayName: "Live triage model",
      capabilities: [
        { capability: "model.text_generation", support: "supported" },
        { capability: "model.structured_output", support: "supported" },
        { capability: "model.usage", support: "unsupported" },
        { capability: "model.cancellation", support: "supported" },
        { capability: "model.tool_call_response", support: "unsupported" },
      ],
    },
    adapter: {
      async invoke(request, context): Promise<ModelAdapterResult> {
        const messages = request.messages.map(({ role, content }) => ({ role, content }));
        const schema = request.output?.kind === "structured" ? request.output.schema : undefined;
        const limit = request.maxOutputTokens ?? 900;
        const body = ollama
          ? { model: target.model, stream: false, format: schema ?? "json", messages, options: { num_predict: limit } }
          : { model: target.model, stream: false, messages, max_tokens: limit, response_format: schema ? { type: "json_schema", json_schema: { name: "IssueTriageAssessment", strict: true, schema } } : { type: "json_object" } };
        let answer: unknown;
        try {
          const response = await fetch(`${target.baseUrl}${ollama ? "/api/chat" : "/chat/completions"}`, {
            method: "POST", signal: context.signal, redirect: "error",
            headers: { "content-type": "application/json", ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
            body: JSON.stringify(body),
          });
          if (!response.ok) return { status: "failed", reason: "provider_error" };
          answer = await response.json();
        } catch {
          return { status: "failed", reason: "provider_error" };
        }
        const choice: unknown = ollama ? answer : isObject(answer) && Array.isArray(answer.choices) ? answer.choices[0] : undefined;
        const content = isObject(choice) && isObject(choice.message) ? choice.message.content : undefined;
        try {
          if (typeof content === "string") return { status: "succeeded", output: JSON.parse(content) as Record<string, unknown>, finishReason: "stop" };
        } catch { /* not JSON */ }
        return { status: "failed", reason: "unparseable_output" };
      },
    },
  });
}
