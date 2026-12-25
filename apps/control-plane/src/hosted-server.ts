import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { buildHostedDemoApp, hostedPort } from "./studio/hosted-demo.js";

async function main(): Promise<void> {
  if (process.env.AAO_HOSTED_DEMO !== "1") throw new Error("Explicit AAO_HOSTED_DEMO=1 is required.");
  if (process.env.AAO_AUTH_MODE && process.env.AAO_AUTH_MODE !== "hosted-demo") throw new Error("This server runs only the public demonstration.");
  const cwd = process.cwd();
  if (!existsSync(resolve(cwd, "apps/studio/dist/index.html"))) throw new Error("Studio assets have not been built.");
  const app = await buildHostedDemoApp(cwd);
  const port = hostedPort(process.env.PORT);
  await app.listen({ host: "0.0.0.0", port });
  console.info("AAO hosted read-only fixture demo is listening on port " + port);
  let closing = false;
  const shutdown = (): void => {
    if (closing) return;
    closing = true;
    void app.close().then(() => process.exit(0)).catch(() => process.exit(1));
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}

void main().catch((error: unknown) => {
  console.error("Hosted demo startup failed:", error instanceof Error ? error.message : "unknown error");
  process.exit(1);
});
