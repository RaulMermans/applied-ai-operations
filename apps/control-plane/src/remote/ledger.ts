import { createHash } from "node:crypto";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

const DeliverySchema = z.object({
  schemaVersion: z.literal(1),
  approvalId: z.string(),
  reviewerId: z.string(),
  format: z.enum(["webhook", "slack"]),
  status: z.enum(["sent", "failed"]),
  attemptedAt: z.string(),
  expiresAt: z.string(),
}).strict();
/** What Studio may show about a remote request. It never holds a token or the webhook address. */
export type RemoteDelivery = z.infer<typeof DeliverySchema>;

const directory = (storeRoot: string, name: string) => join(storeRoot, "remote-approvals", name);
const deliveryFile = (storeRoot: string, approvalId: string) => join(directory(storeRoot, "deliveries"), `${createHash("sha256").update(approvalId).digest("hex")}.json`);

/**
 * Marks a token as used, once, on disk. Exclusive file creation makes this
 * safe across concurrent requests, processes, and restarts. It returns false
 * if the token was already used.
 */
export function consumeToken(storeRoot: string, id: string, expiresAt: number, now: number): boolean {
  const used = directory(storeRoot, "used");
  mkdirSync(used, { recursive: true });
  // An expired token is refused by its own expiry, so its marker is no longer needed.
  for (const name of readdirSync(used)) {
    const expiry = Number(name.split("-")[0]);
    if (Number.isFinite(expiry) && expiry < now) try { unlinkSync(join(used, name)); } catch { /* another request removed it */ }
  }
  let file: number;
  try {
    file = openSync(join(used, `${expiresAt}-${id}`), "wx", 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
  try { fsyncSync(file); } finally { closeSync(file); }
  const parent = openSync(used, "r");
  try { fsyncSync(parent); } finally { closeSync(parent); }
  return true;
}

export const isTokenUsed = (storeRoot: string, id: string, expiresAt: number): boolean => existsSync(join(directory(storeRoot, "used"), `${expiresAt}-${id}`));

export function recordDelivery(storeRoot: string, delivery: RemoteDelivery): void {
  mkdirSync(directory(storeRoot, "deliveries"), { recursive: true });
  const file = deliveryFile(storeRoot, delivery.approvalId);
  writeFileSync(`${file}.tmp`, JSON.stringify(DeliverySchema.parse(delivery)), { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}

export function readDelivery(storeRoot: string, approvalId: string): RemoteDelivery | undefined {
  try {
    const parsed = DeliverySchema.safeParse(JSON.parse(readFileSync(deliveryFile(storeRoot, approvalId), "utf8")));
    return parsed.success && parsed.data.approvalId === approvalId ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}
