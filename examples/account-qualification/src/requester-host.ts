import { ANALYST, createQualificationApp, registrations } from "./host.js";

export function createProjectHost() {
  const { app } = createQualificationApp({ principal: ANALYST });
  return { app, registrations, attestedPrincipal: ANALYST };
}
