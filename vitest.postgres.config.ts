import { defineConfig } from "vitest/config";
import base from "./vitest.config.js";

/**
 * The real-Postgres suite (ADR-051, ADR-052): `pnpm test:postgres`. It is separate
 * from `pnpm test`, which never needs a database. It does not skip: without
 * AAO_TEST_DATABASE_URL the global setup fails.
 */
export default defineConfig({
  resolve: base.resolve,
  test: {
    include: ["packages/durability-postgres/test-postgres/**/*.test.ts", "apps/worker/test-postgres/**/*.test.ts", "apps/control-plane/test-postgres/**/*.test.ts"],
    globalSetup: ["./packages/durability-postgres/test-postgres/setup.ts"],
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
