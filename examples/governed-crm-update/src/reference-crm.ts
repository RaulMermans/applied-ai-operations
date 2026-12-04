import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface CrmAccount {
  accountId: string;
  status: string;
  resourceVersion: number;
}

export interface CrmState {
  accounts: Record<string, CrmAccount>;
  operations: Record<string, { accountId: string; newStatus: string; resourceVersion: number; committed: boolean }>;
  reads: number;
  mutations: number;
  invocations: number;
}

const DEFAULT: CrmState = {
  accounts: { "account-001": { accountId: "account-001", status: "pending", resourceVersion: 1 } },
  operations: {},
  reads: 0,
  mutations: 0,
  invocations: 0,
};

export function loadCrmState(file: string): CrmState {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as CrmState;
  } catch {
    return structuredClone(DEFAULT);
  }
}

function save(file: string, state: CrmState): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`);
}

function readJson(request: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk) => chunks.push(chunk as Buffer));
    request.on("end", () => {
      try { resolve(chunks.length === 0 ? {} : JSON.parse(Buffer.concat(chunks).toString("utf8"))); }
      catch (error) { reject(error); }
    });
    request.on("error", reject);
  });
}

function send(response: ServerResponse, status: number, body: unknown): void {
  const payload = `${JSON.stringify(body)}\n`;
  response.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(payload) });
  response.end(payload);
}

export function startReferenceCrm(options: { stateFile: string; inject?: string }): Promise<{ url: string; server: Server; stateFile: string }> {
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const inject = request.headers["x-aao-inject"] ?? options.inject;
    const state = loadCrmState(options.stateFile);
    try {
      if (request.method === "GET" && url.pathname === "/metrics") {
        send(response, 200, { reads: state.reads, mutations: state.mutations, invocations: state.invocations });
        return;
      }
      const accountMatch = /^\/accounts\/([^/]+)$/.exec(url.pathname);
      if (request.method === "GET" && accountMatch) {
        state.reads += 1;
        save(options.stateFile, state);
        const account = state.accounts[decodeURIComponent(accountMatch[1]!)];
        if (!account) { send(response, 404, { code: "NOT_FOUND" }); return; }
        send(response, 200, account);
        return;
      }
      const operationMatch = /^\/operations\/([^/]+)$/.exec(url.pathname);
      if (request.method === "GET" && operationMatch) {
        state.reads += 1;
        save(options.stateFile, state);
        const operation = state.operations[decodeURIComponent(operationMatch[1]!)];
        if (!operation) { send(response, 404, { code: "NOT_FOUND" }); return; }
        send(response, 200, operation);
        return;
      }
      if (request.method === "PUT" && accountMatch) {
        state.invocations += 1;
        const accountId = decodeURIComponent(accountMatch[1]!);
        const body = await readJson(request) as { expectedStatus?: string; newStatus?: string; idempotencyKey?: string };
        if (inject === "timeout-before-commit") {
          save(options.stateFile, state);
          return;
        }
        if (!body.expectedStatus || !body.newStatus || !body.idempotencyKey) {
          save(options.stateFile, state);
          send(response, 400, { code: "INVALID_REQUEST" });
          return;
        }
        const existingOp = state.operations[body.idempotencyKey];
        if (existingOp?.committed) {
          save(options.stateFile, state);
          send(response, 200, { ...state.accounts[existingOp.accountId], replayed: true });
          return;
        }
        const account = state.accounts[accountId];
        if (!account) {
          save(options.stateFile, state);
          send(response, 404, { code: "NOT_FOUND" });
          return;
        }
        if (account.status !== body.expectedStatus) {
          save(options.stateFile, state);
          send(response, 409, { code: "PRECONDITION_FAILED", status: account.status, resourceVersion: account.resourceVersion });
          return;
        }
        account.status = body.newStatus;
        account.resourceVersion += 1;
        state.mutations += 1;
        state.operations[body.idempotencyKey] = { accountId, newStatus: body.newStatus, resourceVersion: account.resourceVersion, committed: true };
        save(options.stateFile, state);
        if (inject === "drop-after-commit") return;
        send(response, 200, { ...account, replayed: false });
        return;
      }
      send(response, 404, { code: "NOT_FOUND" });
    } catch {
      send(response, 500, { code: "INTERNAL" });
    }
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      resolve({ url: `http://127.0.0.1:${port}`, server, stateFile: options.stateFile });
    });
  });
}

