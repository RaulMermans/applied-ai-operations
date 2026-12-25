import { sharedBackend } from "./backend.js";
import { MANAGER, createQualificationApp, registrations } from "./host.js";

export async function createProjectHost() {
  const durability = await sharedBackend();
  const { app } = createQualificationApp({ principal: MANAGER, ...(durability ? { backend: durability } : {}) });
  return { app, registrations, attestedPrincipal: MANAGER, ...(durability ? { durability } : {}) };
}
