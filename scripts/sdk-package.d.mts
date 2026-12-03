export const ROOT: string;
export const SDK_VERSION: string;
export const SDK_PACKAGES: string[];
export const EXTRA_ASSETS: Record<string, string[]>;
export function workspacePackages(root?: string): Map<string, { directory: string; manifest: Record<string, unknown> }>;
export function distributionGraph(root?: string): { all: Map<string, unknown>; order: string[]; edges: string[][] };
export function assertSdkManifest(manifest: unknown, selected: Set<string>): unknown;
export function verifyArtifactHashes(manifest: { artifacts: { name: string; file: string; sha256: string }[] }, directory: string): void;
export function buildSdkArtifacts(options?: { root?: string; output?: string; allowDirty?: boolean }): { manifest: unknown; output: string };
