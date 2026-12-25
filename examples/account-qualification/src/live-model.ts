import { defineModelAdapter, type ModelAdapter, type ModelAdapterResult } from "@aao/framework";

export interface OllamaAdapterOptions {
  baseUrl: string;
  model: string;
}

/**
 * Host-owned Ollama adapter. AAO Core stays provider-neutral.
 * Structured output is requested as JSON and parsed locally.
 */
export function createOllamaQualificationAdapter(options: OllamaAdapterOptions): ReturnType<typeof defineModelAdapter> {
  const baseUrl = options.baseUrl.replace(/\/$/, "");
  const model = options.model;
  const adapter: ModelAdapter = {
    async invoke(request, context): Promise<ModelAdapterResult> {
      let response: Response;
      try {
        response = await fetch(`${baseUrl}/api/chat`, {
          method: "POST",
          signal: context.signal,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model,
            stream: false,
            // Constrains decoding to the schema. The response is still validated: this server is not trusted.
            format: request.output?.kind === "structured" ? request.output.schema : "json",
            messages: request.messages.map((message) => ({ role: message.role, content: message.content })),
            options: { num_predict: request.maxOutputTokens ?? 400 },
          }),
        });
      } catch {
        return { status: "failed", reason: "provider_error" };
      }
      if (!response.ok) return { status: "failed", reason: "provider_error" };
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        return { status: "failed", reason: "unparseable_output" };
      }
      const content = body !== null && typeof body === "object" && "message" in body
        ? (body as { message?: { content?: unknown } }).message?.content
        : undefined;
      if (typeof content !== "string" || content.length === 0) return { status: "failed", reason: "unparseable_output" };
      try {
        return { status: "succeeded", output: JSON.parse(content) as Record<string, unknown>, finishReason: "stop" };
      } catch {
        return { status: "failed", reason: "unparseable_output" };
      }
    },
  };
  return defineModelAdapter({
    manifest: {
      id: "aao.ollama-qualification",
      version: "1.0.0",
      kind: "model",
      displayName: "Ollama qualification model",
      capabilities: [
        { capability: "model.text_generation", support: "supported" },
        { capability: "model.structured_output", support: "supported" },
        { capability: "model.usage", support: "unsupported" },
        { capability: "model.cancellation", support: "supported" },
        { capability: "model.tool_call_response", support: "unsupported" },
      ],
    },
    adapter,
  });
}
