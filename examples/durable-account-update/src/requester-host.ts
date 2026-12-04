import { ANALYST, createDurableApp, registrations } from "./shared.js";

export function createProjectHost() {
  return { app: createDurableApp(ANALYST), registrations, attestedPrincipal: ANALYST };
}
