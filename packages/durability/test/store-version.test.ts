import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { STORE_VERSION, createFileDurabilityStore, releaseFileStoreLock, upgradeFileStore } from "../src/index.js";
import { clockAt, createEffects, initial, tempRoot, world } from "./fixtures.js";

const marker = (root: string) => join(root, "store.json");
const owner = (root: string) => JSON.parse(readFileSync(join(root, ".writer.lock", "owner.json"), "utf8")) as Record<string, unknown>;
const stamp = (root: string, storeVersion: number) => writeFileSync(marker(root), JSON.stringify({ schemaVersion: 1, storeVersion }));
/** Every file and its content, to prove that a refusal wrote nothing. */
const contents = (root: string) => Object.fromEntries(readdirSync(root, { recursive: true, withFileTypes: true }).filter((item) => item.isFile()).map((item) => [join(item.parentPath, item.name), readFileSync(join(item.parentPath, item.name), "utf8")]));
const open = (root: string, access?: "readonly") => () => createFileDurabilityStore({ root, ...(access ? { access } : {}) });

async function waitingRun(root: string, runId = "run.waits") {
  const w = world({ root, effects: createEffects(), clock: clockAt(0) });
  await w.host.execute({ runId, initialState: initial(runId) });
  return w;
}
/** A store as 0.1.0-alpha.9 left it: the same records, no marker, and the first lock format. */
async function unversionedStore() {
  const root = tempRoot();
  await waitingRun(root);
  rmSync(marker(root));
  writeFileSync(join(root, ".writer.lock", "owner.json"), JSON.stringify({ schemaVersion: 1, pid: 2 ** 30, token: "old-owner-token" }));
  return root;
}

describe("the version of a file store (ADR-055)", () => {
  it("is written with the first record, and the same version opens again", async () => {
    const root = tempRoot();
    createFileDurabilityStore({ root });
    expect(existsSync(marker(root))).toBe(false);
    await waitingRun(root);
    expect(JSON.parse(readFileSync(marker(root), "utf8"))).toEqual({ schemaVersion: 1, storeVersion: STORE_VERSION });
    expect(await createFileDurabilityStore({ root, access: "readonly" }).listRunIds()).toEqual(["run.waits"]);
  });

  it("a newer and an unversioned store refuse to open, for reading too, and nothing changes", async () => {
    const newer = tempRoot();
    await waitingRun(newer);
    stamp(newer, STORE_VERSION + 1);
    const older = await unversionedStore();
    for (const [root, message] of [[newer, "Stop this process and start the newer AAO"], [older, "The store has no version, but this AAO needs version 1. Finish the waiting Runs"]] as const) {
      const before = contents(root);
      for (const access of [undefined, "readonly"] as const) expect(open(root, access)).toThrow(expect.objectContaining({ code: "DURABILITY_STORE_VERSION", message: expect.stringContaining(message) }));
      expect(contents(root)).toEqual(before);
    }
    expect(open(older)).toThrow("npx aao store upgrade");
    writeFileSync(marker(newer), "{}");
    expect(open(newer)).toThrow("DURABILITY_CORRUPT_STATE");
  });

  it("a process that runs during the upgrade can store nothing afterwards", async () => {
    const root = tempRoot();
    const { store } = await waitingRun(root);
    stamp(root, STORE_VERSION + 1);
    const before = contents(root);
    await expect(store.requestCancellation("run.waits", "2026-10-08T12:00:00.000Z")).rejects.toMatchObject({ code: "DURABILITY_STORE_VERSION" });
    expect(contents(root)).toEqual(before);
  });

  it("an AAO without store versions cannot take the lock, also after it was released", async () => {
    // The schema of 0.1.0-alpha.9. A lock that it cannot read is DURABILITY_CORRUPT_STATE there, and it writes nothing.
    const alpha9 = z.object({ schemaVersion: z.literal(1), pid: z.number().int().positive(), token: z.string().min(8).max(64) }).strict();
    const root = tempRoot();
    const { store } = await waitingRun(root);
    expect(alpha9.safeParse(owner(root)).success).toBe(false);
    releaseFileStoreLock(root);
    expect(owner(root)).toMatchObject({ released: true });
    expect(alpha9.safeParse(owner(root)).success).toBe(false);
    // This version takes the released lock again.
    await store.requestCancellation("run.waits", "2026-10-08T12:00:00.000Z");
    expect(owner(root)).toMatchObject({ schemaVersion: 2, pid: process.pid });
  });
});

describe("the upgrade of a file store", () => {
  it("refuses unfinished Runs unless they are accepted, then keeps every record, and does nothing the second time", async () => {
    const root = await unversionedStore();
    const before = contents(root);
    expect(await upgradeFileStore({ root })).toEqual({ upgraded: false, unfinishedRunIds: ["run.waits"] });
    expect(contents(root)).toEqual(before);
    expect(await upgradeFileStore({ root, allowWaiting: true })).toEqual({ upgraded: true, unfinishedRunIds: ["run.waits"] });
    expect(contents(join(root, "runs"))).toEqual(Object.fromEntries(Object.entries(before).filter(([path]) => path.startsWith(join(root, "runs")))));
    expect(await createFileDurabilityStore({ root }).listRunIds()).toEqual(["run.waits"]);
    expect(await upgradeFileStore({ root })).toEqual({ upgraded: false, unfinishedRunIds: [] });
  });

  it("does not wait for a Run that a reviewer rejected", async () => {
    const root = await unversionedStore();
    const folder = join(root, "approvals");
    const [file] = readdirSync(folder);
    const record = JSON.parse(readFileSync(join(folder, file!), "utf8")) as { requestedAt: string };
    writeFileSync(join(folder, file!), JSON.stringify({ ...record, status: "rejected", resolvedAt: record.requestedAt, resolvedBy: { id: "user.bob", type: "user" } }));
    expect(await upgradeFileStore({ root })).toEqual({ upgraded: true, unfinishedRunIds: [] });
  });

  it("refuses while another process holds the lock, and refuses a newer store", async () => {
    const root = await unversionedStore();
    const other = spawn("sleep", ["30"]);
    writeFileSync(join(root, ".writer.lock", "owner.json"), JSON.stringify({ schemaVersion: 1, pid: other.pid, token: "other-owner-token" }));
    await expect(upgradeFileStore({ root, allowWaiting: true })).rejects.toMatchObject({ code: "DURABILITY_CONCURRENT_WRITER" });
    other.kill();
    expect(existsSync(marker(root))).toBe(false);
    const newer = tempRoot();
    mkdirSync(newer, { recursive: true });
    stamp(newer, STORE_VERSION + 1);
    await expect(upgradeFileStore({ root: newer })).rejects.toMatchObject({ code: "DURABILITY_STORE_VERSION" });
  });
});
