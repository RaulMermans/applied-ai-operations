import Fastify from "fastify";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";
import { closeConnectionsOnStop } from "../src/graceful-close.js";

it("a server that is told to stop during a request answers it and then ends, although the client keeps connections open", async () => {
  const app = Fastify();
  closeConnectionsOnStop(app);
  let answer!: () => void;
  let arrived!: () => void;
  const waiting = new Promise<void>((resolve) => { arrived = resolve; });
  app.get("/slow", async () => { arrived(); await new Promise<void>((resolve) => { answer = resolve; }); return "done"; });
  await app.listen({ host: "127.0.0.1", port: 0 });
  const response = fetch(`http://127.0.0.1:${(app.server.address() as AddressInfo).port}/slow`);
  await waiting;
  const closed = app.close().then(() => "closed");
  await new Promise((resolve) => setTimeout(resolve, 20));
  answer();
  expect(await (await response).text()).toBe("done");
  expect(await Promise.race([closed, new Promise((resolve) => setTimeout(() => resolve("still open"), 3_000))])).toBe("closed");
});
