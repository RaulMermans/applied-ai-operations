import { defineModelAdapter } from "@aao/framework";

/** Follows fixed rules. It lets the Workflow run without a model, and says nothing about how good a real one is. */
export function scriptedTriage(issue: { title?: string; body?: string }) {
  const text = `${issue.title ?? ""}\n${issue.body ?? ""}`.toLowerCase();
  if ((issue.body ?? "").trim().length < 20) {
    return { priority: "p3", labels: ["needs-info"], rationale: "The issue does not say what happened.", commentBody: "Thanks for the report. Could you add what you did, what you expected, and what happened instead?" };
  }
  if (/crash|error|fail/.test(text)) {
    return { priority: "p1", labels: ["bug"], rationale: "An important function fails, and no workaround is named.", commentBody: "Thanks for the report. We understand that this fails for you.\n\nCould you add:\n\n- the version you use\n- the full error message" };
  }
  if (/docs?\b|typo|readme/.test(text)) return { priority: "p3", labels: ["documentation"], rationale: "A small correction to the documentation.", commentBody: "Thanks for pointing this out. We will check the page." };
  return { priority: "p3", labels: ["enhancement"], rationale: "An idea for a new function.", commentBody: "Thanks for the idea. We will look at it together with similar requests." };
}

export function createScriptedTriageAdapter() {
  return defineModelAdapter({
    manifest: {
      id: "aao.scripted-triage", version: "1.0.0", kind: "model", displayName: "Scripted triage model",
      capabilities: [
        { capability: "model.text_generation", support: "supported" },
        { capability: "model.structured_output", support: "supported" },
        { capability: "model.usage", support: "unsupported" },
        { capability: "model.cancellation", support: "unsupported" },
        { capability: "model.tool_call_response", support: "unsupported" },
      ],
    },
    adapter: {
      async invoke(request) {
        const { payload } = JSON.parse(request.messages.at(-1)!.content) as { payload: { title?: string; body?: string } };
        return { status: "succeeded", output: scriptedTriage(payload), finishReason: "stop" };
      },
    },
  });
}
