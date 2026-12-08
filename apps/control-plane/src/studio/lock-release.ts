import { existsSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";

/**
 * Releases this process's exclusive durability writer directory after a
 * short Studio mutation. The file store claims `<root>/.writer.lock/` and
 * does not otherwise drop it while the pid lives; Studio must not keep that
 * claim for the web server lifetime.
 */
export function releaseLocalWriterLock(storeRoot: string): void {
  const lockDir = join(storeRoot, ".writer.lock");
  const ownerPath = join(lockDir, "owner.json");
  if (!existsSync(ownerPath)) return;
  try {
    const owner = JSON.parse(readFileSync(ownerPath, "utf8")) as { pid?: number; token?: string };
    if (owner.pid !== process.pid || typeof owner.token !== "string") return;
    renameSync(lockDir, join(storeRoot, `.writer.lock.released-${owner.token}`));
  } catch {
    // Inspection continues; a failed release is reported by the next writer as concurrent ownership.
  }
}
