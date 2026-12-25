import { sharedBackend } from "./backend.js";
import type { ProjectHostContext } from "@aao/framework/project";
import { ANALYST, createQualificationApp, createTenantHost, registrations } from "./host.js";

export async function createProjectHost(context?: ProjectHostContext) {
  if (context) return createTenantHost(context);
  const durability = await sharedBackend();
  const { app } = createQualificationApp({ principal: ANALYST, ...(durability ? { backend: durability } : {}) });
  return { app, registrations, attestedPrincipal: ANALYST, ...(durability ? { durability } : {}) };
}
