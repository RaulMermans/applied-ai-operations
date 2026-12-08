import { MANAGER, createDurableApp, registrations } from "./shared.js";

export function createProjectHost() {
  return { app: createDurableApp(MANAGER), registrations, attestedPrincipal: MANAGER };
}
