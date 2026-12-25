import { sharedBackend } from "./backend.js";
import { MAINTAINER, createTriageApp, registrations } from "./host.js";

export async function createProjectHost() {
  const durability = await sharedBackend();
  const { app } = createTriageApp({ principal: MAINTAINER, ...(durability ? { backend: durability } : {}) });
  return { app, registrations, attestedPrincipal: MAINTAINER, ...(durability ? { durability } : {}) };
}
