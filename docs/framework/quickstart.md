# Quickstart

In five minutes you run a workflow that reads a support ticket, drafts an answer, and waits. The ticket contains an instruction to the assistant, and the draft obeys it. You correct the draft as a second person, and only your version is written.

Everything runs on your computer: no model, no account, no database.

## Before you start: build the packages once

AAO is not on npm yet, so you build the packages from source. You need Node.js `>=22.23.4 <23`, pnpm `10.26.0`, and Git. The first build downloads the development dependencies. It is not part of the five minutes.

```sh
git clone https://github.com/RaulMermans/applied-ai-operations.git
cd applied-ai-operations
pnpm install --frozen-lockfile
pnpm build
pnpm sdk:pack
pnpm studio:pack
export AAO_ARCHIVES="$PWD/docs/release/out"
```

Packing needs a checkout without local changes.

## Five minutes

Use the same terminal. `pnpm proof:quickstart` runs the commands of this section exactly as they stand here, in an empty folder.

**1. Create a project.** The packages are installed twice: once to get the `aao` command, and once into the new project.

```bash
mkdir ~/aao-quickstart && cd ~/aao-quickstart
npm init --yes
npm install "$AAO_ARCHIVES"/sdk/*.tgz
npx aao init support-desk --template outbox
cd support-desk
npm install "$AAO_ARCHIVES"/sdk/*.tgz "$AAO_ARCHIVES"/studio/*.tgz
npm run build
```

**2. Open Studio.**

```bash
npx aao studio --project .
```

Open <http://127.0.0.1:4000/studio>. The terminal shows two tokens you need, one for each person: `AAO_STUDIO_REQUESTER_TOKEN` and `AAO_STUDIO_REVIEWER_TOKEN`.

**3. Start a run.** Sign in with the requester token. Open **Workflows**, choose `ticket-triage`, and select **Run workflow**. The run stops at *Approve*. Nothing has been written.

**4. Correct and approve.** Sign out, and sign in with the reviewer token. Open **Approvals** and choose the pending one. `brief.md` shows the ticket: every checkout fails. The draft says low priority and promises a refund, because the ticket told it to. Select **Edit proposal**, change the priority, the labels, and the reply, give a reason, and select **Approve with edits**.

**5. See what was written.** Stop Studio with Ctrl+C.

```bash
npx aao runs list
cat .aao/desk.json
```

The run is `COMPLETED`, and the ticket holds your three values, not the draft.

### What just happened

- The draft could not write. Only the tool `desk.ticket.update` can, and only with an approval of the exact content.
- The requester could not approve. Try it: Studio refuses, and so does the API.
- You could change three fields and nothing else. `workflows/ticket-triage.yaml` lists them.
- The run waited on disk. Stop Studio before step 4, start it again, and the approval is still there.
- AAO did not notice that the draft was wrong. You did. That is why the step exists.

### Make it yours

| Change | File |
| --- | --- |
| Use a model for the draft | `src/draft.ts`, or a `model` node as in [example 3](#3-a-model-step-through-an-explicit-adapter) |
| Write to your own system | `src/desk.ts`, see [real providers](../guides/integrate-real-provider.md) |
| Who takes part, and what they may do | `src/host.ts`. The two people in it are demonstration identities, not a sign-in |
| Steps, and what a reviewer may edit | `workflows/ticket-triage.yaml` |

`aao init <name>` without `--template` creates a smaller project: one lookup, no approval, no Studio.

## The same ideas in code

`@aao/framework` is the single import. You define who may do what, the Tools that exist, and the Workflow. AAO enforces the rules on every Run. The three examples below run without a project. For a Case Workspace and an editable Outbox in one file, see [case-outbox.ts](../../examples/sdk-consumer/case-outbox.ts). [Concepts](../guides/concepts.md) explains the words.

## 1. A governed Tool workflow

```ts
import { createAAO, defineGovernance, defineTool, defineWorkflow } from "@aao/framework";

// Who may do what. Identity itself comes from your host (step 4).
const governance = defineGovernance({
  actors: [{ id: "user.ana", type: "user" }],
  roles: [{ id: "analyst", version: "1.0.0", permissionClasses: ["read_only"] }],
  bindings: [{ id: "ana.analyst", actorId: "user.ana", roleId: "analyst", status: "active" }],
  policies: [],
});

// A Tool: a canonical, serializable ToolSpec plus your trusted handler.
const searchAccounts = defineTool({
  spec: {
    schemaVersion: 1, id: "crm.search-accounts", version: "1.0.0", name: "Search accounts",
    inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
    outputSchema: { type: "object", properties: { matches: { type: "array", items: { type: "string" } } }, required: ["matches"] },
    permissionClasses: ["read_only"],
  },
  handler: {
    async execute({ input }) {
      const { query } = input as { query: string };
      return { ok: true, output: { matches: [`${query} Ltd`] } };
    },
  },
});

// The Workflow: search → done.
const workflow = defineWorkflow({
  schemaVersion: 1, id: "accounts.lookup", version: "1.0.0", name: "Account lookup", entryNodeId: "search",
  nodes: [
    { id: "search", kind: "tool", config: { toolRef: { id: "crm.search-accounts", version: "1.0.0" }, inputStateKey: "request", resultStateKey: "accounts" } },
    { id: "done", kind: "final_output", config: {} },
  ],
  edges: [{ sourceNodeId: "search", targetNodeId: "done" }],
});

// The app. principalForRun is your host's authenticated user for that Run.
const app = createAAO({ governance, principalForRun: () => ({ id: "user.ana", type: "user" }), tools: [searchAccounts] });

const lookup = app.prepareWorkflow(workflow);
const result = await lookup.execute({ runId: "run-001", initialState: { runId: "run-001", revision: 0, values: { request: { query: "Acme" } } } });

console.log(result.ok, result.execution?.run.status); // true COMPLETED
```

What happened:

- **`defineGovernance` / `defineTool` / `defineWorkflow`** validated the canonical AAO contracts and returned frozen copies.
- **`createAAO`** composed the Governance registry, Tool Registry, Approval Engine, and Runtime Node Registry.
- **`prepareWorkflow`** compiled the Workflow with the canonical compiler.
- **`execute`** ran it through the Runtime. For the Tool, Ana's authority was resolved, then the Tool support gate, `authorize()`, the input schema, the handler, and the output schema ran in that order.
- **`result`** is the Runtime's canonical `WorkflowExecutionResult`.

If Ana lacked `read_only`, the handler would never run. The result would be `NODE_EXECUTION_FAILED` with `executorFailure.code === "TOOL_AUTHORIZATION_DENIED"`.

## 2. Human approval before a draft

AAO's differentiator: a Workflow pauses at an exact Approval request. Only an eligible human can let it continue.

```ts
import { createAAO, defineGovernance, defineTool, defineWorkflow, type Principal } from "@aao/framework";

const ana: Principal = { id: "user.ana", type: "user" }; // operator: starts the Run
const ben: Principal = { id: "user.ben", type: "user" }; // manager: approves

const governance = defineGovernance({
  actors: [ana, ben],
  roles: [
    { id: "operator", version: "1.0.0", permissionClasses: ["write_draft"] },
    { id: "manager", version: "1.0.0", permissionClasses: ["write_draft"] },
  ],
  bindings: [
    { id: "ana.operator", actorId: ana.id, roleId: "operator", status: "active" },
    { id: "ben.manager", actorId: ben.id, roleId: "manager", status: "active" },
  ],
  policies: [],
});

const draftUpdate = defineTool({
  spec: {
    schemaVersion: 1, id: "crm.draft-update", version: "1.0.0", name: "Draft an account update",
    inputSchema: { type: "object", properties: { account: { type: "string" } }, required: ["account"] },
    outputSchema: { type: "object", properties: { draftId: { type: "string" } }, required: ["draftId"] },
    permissionClasses: ["write_draft"],
  },
  handler: { async execute({ input }) { return { ok: true, output: { draftId: `draft-${(input as { account: string }).account}` } }; } },
});

const workflow = defineWorkflow({
  schemaVersion: 1, id: "accounts.update", version: "1.0.0", name: "Approved update", entryNodeId: "approve",
  nodes: [
    { id: "approve", kind: "approval", config: { subjectStateKey: "proposal", permissionClasses: ["write_draft"], requiredApproverRoleIds: ["manager"] } },
    { id: "draft", kind: "tool", config: { toolRef: { id: "crm.draft-update", version: "1.0.0" }, inputStateKey: "proposal", resultStateKey: "draft" } },
    { id: "done", kind: "final_output", config: {} },
  ],
  edges: [{ sourceNodeId: "approve", targetNodeId: "draft" }, { sourceNodeId: "draft", targetNodeId: "done" }],
});

const sessions = new Map([["run-042", ana]]); // your host's record of who started each Run
const app = createAAO({ governance, principalForRun: ({ runId }) => sessions.get(runId)!, tools: [draftUpdate] });
const update = app.prepareWorkflow(workflow);

const first = await update.execute({ runId: "run-042", initialState: { runId: "run-042", revision: 0, values: { proposal: { account: "acme" } } } });
console.log(first.execution?.run.status); // WAITING_FOR_APPROVAL — the Tool has not run

const approvalId = first.execution!.wait!.referenceId;
app.approvals.approve(approvalId, ben); // Ana could not approve her own request (APPROVAL_RESOLVER_NOT_ELIGIBLE)

const final = await update.continue(first.execution!);
console.log(final.execution?.run.status); // COMPLETED — the draft ran exactly once
```

- **Rejection.** `app.approvals.reject(approvalId, ben)` followed by `continue` fails the Run with `APPROVAL_REJECTED`, and the Tool never runs.
- **Continuing too early.** Calling `continue` before anyone decides returns `APPROVAL_STILL_PENDING`.
- **Restarts.** The default app is in-memory. For restart-safe waits, pass `durability: { store: createFileDurabilityStore({ root: "./.aao/state" }) }` into `createAAO` (import `createFileDurabilityStore` from `@aao/framework`) and call `update.resume("run-042")` in a new process. `resume` reloads persisted truth. A second resume of a completed Run returns the completed outcome without calling the draft handler again. See [ADR-041](../decisions/ADR-041-framework-durability-composition.md) and the [durable account-update proof](../proofs/durable-account-update.md).
- **External mutation.** Add `externalExecution: { enabled: true, tools: [{ id, version }] }` plus Tool `external` metadata. A global flag is not enough. See [ADR-042](../decisions/ADR-042-governed-external-execution.md) and the [governed CRM proof](../proofs/governed-crm-update.md).

## 3. A model step through an explicit adapter

Models plug in through the adapter contract ([ADR-025](../decisions/ADR-025-adapter-and-portability-contract.md)). An adapter is the canonical `ModelAdapter` port plus a manifest that claims only what it implements. A binding names the adapter by exact version. The Workflow references only a model policy.

```ts
import { createAAO, defineAdapterManifest, defineGovernance, defineModelAdapter, defineModelPolicy, defineWorkflow, type ModelAdapter } from "@aao/framework";

// 1. The adapter: the canonical port. Forward `signal` to your provider so a Runtime timeout really stops the call.
const rulesClassifier: ModelAdapter = {
  async invoke(request, { signal }) {
    if (signal.aborted) return { status: "failed", reason: "provider_error" };
    const text = request.messages.map((message) => message.content).join(" ");
    return { status: "succeeded", output: { category: /market|study/i.test(text) ? "research" : "support" }, finishReason: "stop" };
  },
};

// 2. Its manifest: a claim, never authority. Every capability is declared, and conformance verifies the claims.
const classifier = defineModelAdapter({
  manifest: defineAdapterManifest({
    id: "example.rules-classifier", version: "1.0.0", kind: "model",
    capabilities: [
      { capability: "model.text_generation", support: "supported" },
      { capability: "model.structured_output", support: "supported" },
      { capability: "model.usage", support: "unsupported" },
      { capability: "model.cancellation", support: "supported" },
      { capability: "model.tool_call_response", support: "unsupported" },
    ],
  }),
  adapter: rulesClassifier,
});

// 3. Host configuration: the binding names the exact adapter. The Workflow below never does.
const app = createAAO({
  governance: defineGovernance({ actors: [{ id: "svc.intake", type: "service" }], roles: [], bindings: [], policies: [] }),
  principalForRun: () => ({ id: "svc.intake", type: "service" }),
  modelAdapters: [classifier],
  modelBindings: [{ id: "classifier", priority: 1, capabilities: ["model.text_generation", "model.structured_output"], adapterRef: { id: "example.rules-classifier", version: "1.0.0" } }],
  modelPolicies: [defineModelPolicy({ schemaVersion: 1, id: "policy.classify", version: "1.0.0", name: "Classify requests" })],
});

const workflow = defineWorkflow({
  schemaVersion: 1, id: "requests.classify", version: "1.0.0", name: "Classify a request", entryNodeId: "classify",
  nodes: [
    { id: "classify", kind: "model", config: { modelPolicyRef: "policy.classify", requestStateKey: "request", resultStateKey: "classification" } },
    { id: "done", kind: "final_output", config: {} },
  ],
  edges: [{ sourceNodeId: "classify", targetNodeId: "done" }],
});

const request = {
  schemaVersion: 1, invocationId: "inv-1",
  messages: [{ role: "user", content: "Classify: quarterly market study." }],
  output: { kind: "structured", schema: { type: "object", properties: { category: { type: "string" } }, required: ["category"] } },
};
const classified = await app.prepareWorkflow(workflow).execute({ runId: "run-classify-1", initialState: { runId: "run-classify-1", revision: 0, values: { request } } });

console.log(classified.ok && (classified.execution.state.values.classification as { output: unknown }).output); // { category: "research" }
```

To use the Vercel AI SDK instead, change only host configuration. Import the concrete adapter from its own package, never from `@aao/framework`. The Workflow and policy stay the same:

```typescript
import { defineVercelAiModelAdapter } from "@aao/model-runtime/vercel-ai";

modelAdapters: [defineVercelAiModelAdapter({ model: yourLanguageModel })],
modelBindings: [{ ..., adapterRef: { id: "aao.vercel-ai-sdk", version: "1.0.0" } }],
```

What the adapter contract guarantees:

- **Bounded construction failures.** A missing or wrong-version adapter, a wrong kind, or a binding capability the manifest does not claim fails `createAAO` before any provider call.
- **One cancellation lineage.** The adapter receives the Runtime attempt's `AbortSignal`. A model call that outlives its attempt timeout cannot commit a late result.
- **Canonical failures.** A provider failure stays the canonical `MODEL_INVOCATION_FAILED`.
- **Agents.** `agent` nodes use the same adapters through the native bounded Agent Runtime (`agents: [{ spec, instructions, limits }]`).
- **Deterministic steps.** Trusted host executors run `deterministic` nodes (`deterministicExecutors`, by exact `executorRef`).
- **Tool providers.** MCP Tools are bound in `@aao/mcp-connector` with host-owned permission and retry safety, then registered with `defineTool`. Server metadata never grants either.

## What the framework does not do (yet)

- **Node kinds.** It runs `tool`, `approval`, `model`, `agent`, `deterministic`, and `final_output` nodes. `evaluator` nodes are refused at `prepareWorkflow` with `FRAMEWORK_FEATURE_NOT_AVAILABLE`.
- **Adapters.** There is no LangGraph or other `agent_runtime` adapter, no adapter discovery or module loading, and no concrete adapter exported from `@aao/framework`. Verify your own adapter with `@aao/framework/conformance` ([adapter contract](../architecture/adapter-contract.md)).
- **Tool permission classes.** `external_side_effect` requires `createAAO({ durability, externalExecution })` and a bound Approval. `destructive` and `sensitive_data` stay unsupported. See [governed external execution](../architecture/governed-external-execution.md) and [real-provider integration](../guides/integrate-real-provider.md).
- **Identity.** It does not authenticate anyone. `principalForRun` is your host's identity boundary.
- **Secrets.** Keep credentials out of definitions and manifests. Your handlers and adapters own their own dependencies.

Next: [concepts](../guides/concepts.md), the [CLI](cli.md), the [framework surface](../architecture/framework-surface.md), and the [compatibility matrix](adapter-compatibility.md).
