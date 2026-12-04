import { MANAGER, createQualificationApp, registrations } from "./host.js";

export function createProjectHost() {
  const { app } = createQualificationApp({ principal: MANAGER });
  return { app, registrations, attestedPrincipal: MANAGER };
}
