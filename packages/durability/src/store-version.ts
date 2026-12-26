import { DurabilityError } from "./contracts.js";

/**
 * The version of everything that AAO keeps in a store: the layout and the
 * meaning of the records (ADR-055). Raise it whenever a process of the
 * previous version must not write to the store any more. It is not a package
 * version.
 */
export const STORE_VERSION = 1;

/**
 * The store belongs to another version of AAO, so it was not used. Unlike
 * other durability errors, the message says what to do. It holds version
 * numbers and fixed text, never a path or stored content.
 */
export class StoreVersionError extends DurabilityError {
  constructor(message: string) {
    super("DURABILITY_STORE_VERSION");
    this.name = "StoreVersionError";
    this.message = message;
  }
}

/** By name, because a project host can load its own copy of this package. */
export const isStoreVersionError = (error: unknown): error is StoreVersionError => error instanceof Error && error.name === "StoreVersionError";

/** `migrate` is the command that moves this kind of store forward. `found` is undefined if the store has no version yet. */
export function wrongStoreVersion(found: number | undefined, migrate: string): StoreVersionError {
  return new StoreVersionError(found !== undefined && found > STORE_VERSION
    ? `The store has version ${found}, which is newer than version ${STORE_VERSION} of this AAO. Stop this process and start the newer AAO.`
    : `The store has ${found === undefined ? "no version" : `version ${found}`}, but this AAO needs version ${STORE_VERSION}. ${upgradeSteps(migrate)}`);
}

export const upgradeSteps = (migrate: string): string => `Finish the waiting Runs with the old AAO, stop all its processes, run \`${migrate}\`, then start this AAO again.`;
