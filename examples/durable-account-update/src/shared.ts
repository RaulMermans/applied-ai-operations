import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createAAO, createFileDurabilityStore, defineGovernance, defineTool, type Principal } from "@aao/framework";

export const ANALYST: Principal = { id: "demo.analyst", type: "user" };
export const MANAGER: Principal = { id: "demo.manager", type: "user" };

const governance = defineGovernance({
  actors: [ANALYST, MANAGER],
  roles: [
    { id: "analyst", version: "1.0.0", permissionClasses: ["read_only", "write_draft"] },
    { id: "manager", version: "1.0.0", permissionClasses: ["read_only"] },
  ],
  bindings: [
    { id: "analyst.binding", actorId: ANALYST.id, roleId: "analyst", status: "active" },
    { id: "manager.binding", actorId: MANAGER.id, roleId: "manager", status: "active" },
  ],
  policies: [],
});

function providerPath(): string {
  return join(process.cwd(), ".aao", "simulated-provider", "drafts.json");
}

const createDraft = defineTool({
  spec: {
    schemaVersion: 1,
    id: "simulated.account.create_draft",
    version: "1.0.0",
    name: "Create simulated local draft",
    inputSchema: { type: "object", properties: { account: { type: "string" }, displayName: { type: "string" } }, required: ["account", "displayName"] },
    outputSchema: { type: "object", properties: { draftId: { type: "string" }, provider: { type: "string" } }, required: ["draftId", "provider"] },
    permissionClasses: ["write_draft"],
  },
  idempotency: "execution_id",
  handler: {
    async execute({ input, toolExecutionId }) {
      const file = providerPath();
      mkdirSync(join(file, ".."), { recursive: true });
      let records: { invocations: number; drafts: Array<{ toolExecutionId: string; account: string }> } = { invocations: 0, drafts: [] };
      try { records = JSON.parse(readFileSync(file, "utf8")) as typeof records; } catch { /* first draft */ }
      records.invocations += 1;
      if (!records.drafts.some((draft) => draft.toolExecutionId === toolExecutionId)) {
        records.drafts.push({ toolExecutionId, account: (input as { account: string }).account });
      }
      writeFileSync(file, `${JSON.stringify(records, null, 2)}\n`);
      return { ok: true, output: { draftId: `draft:${toolExecutionId}`, provider: "simulated-local-draft" } };
    },
  },
});

export function createDurableApp(principal: Principal) {
  const store = createFileDurabilityStore({ root: join(process.cwd(), ".aao", "state") });
  return createAAO({
    governance,
    principalForRun: () => principal,
    tools: [createDraft],
    durability: { store },
    deterministicExecutors: [{
      id: "account.update.validate",
      version: "1.0.0",
      async execute({ state }) {
        const request = state.values.request as { account?: string; displayName?: string } | undefined;
        if (!request?.account || !request.displayName) return { ok: false, code: "INVALID_ACCOUNT_UPDATE" };
        return { ok: true, statePatch: { proposal: { account: request.account, displayName: request.displayName } } };
      },
    }],
  });
}

export const registrations = [{ id: "account-update", version: "1.0.0", source: "workflows/account-update.yaml" }];
