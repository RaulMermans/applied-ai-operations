import { defineConfig } from "vitest/config";
import base from "./vitest.config.js";

/**
 * The soak suite: `pnpm test:soak`. Both Workflows, three tenants, and six
 * workers on a real Postgres, while processes die and target systems fail.
 * AAO_SOAK_MINUTES makes it longer. AAO_SOAK_SEED repeats the plan of a run.
 */
export default defineConfig({
  resolve: base.resolve,
  test: {
    include: ["apps/control-plane/test-soak/**/*.test.ts"],
    globalSetup: ["./packages/durability-postgres/test-postgres/setup.ts"],
    testTimeout: (Number(process.env.AAO_SOAK_MINUTES ?? 0) + 10) * 60_000,
    hookTimeout: 60_000,
    retry: 0,
  },
});
