import { MANAGER, createGovernedCrmApp, registrations } from "./shared.js";

export function createProjectHost() {
  return { app: createGovernedCrmApp(MANAGER), registrations, attestedPrincipal: MANAGER };
}
