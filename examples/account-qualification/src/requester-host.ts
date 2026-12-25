import { sharedBackend } from "./backend.js";
import { ANALYST, createQualificationApp, registrations } from "./host.js";

export async function createProjectHost() {
  const durability = await sharedBackend();
  const { app } = createQualificationApp({ principal: ANALYST, ...(durability ? { backend: durability } : {}) });
  return { app, registrations, attestedPrincipal: ANALYST, ...(durability ? { durability } : {}) };
}
