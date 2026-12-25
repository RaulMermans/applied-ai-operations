import { sharedBackend } from "./backend.js";
import type { ProjectHostContext } from "@aao/framework/project";
import { TRIAGER, createTriageApp, createTenantHost, registrations } from "./host.js";

export async function createProjectHost(context?: ProjectHostContext) {
  if (context) return createTenantHost(context);
  const durability = await sharedBackend();
  const { app } = createTriageApp({ principal: TRIAGER, ...(durability ? { backend: durability } : {}) });
  return { app, registrations, attestedPrincipal: TRIAGER, ...(durability ? { durability } : {}) };
}
