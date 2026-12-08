import { ANALYST, createGovernedCrmApp, registrations } from "./shared.js";

export function createProjectHost() {
  return { app: createGovernedCrmApp(ANALYST), registrations, attestedPrincipal: ANALYST };
}
