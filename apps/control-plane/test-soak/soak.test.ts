import { execSync } from "node:child_process";
import { randomInt } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { approvalDecisionDigest, verifyApprovalEdit } from "@aao/approval";
import { grantRuntime, migrate } from "@aao/durability-postgres";
import { withDatabase } from "../../../packages/durability-postgres/test-postgres/own-database.js";
import type { Program } from "../../worker/test-postgres/harness.js";
import { AUTO, startHosted, tokenOf, type Browser, type Hosted, type Reply, type TenantName } from "../test-postgres/hosted.js";
import { DECISIONS, FAULTS, TargetSystems, random, type Target } from "./plan.js";

const TENANTS = ["acme", "globex", "initech"] as const;
const KINDS = ["crm", "github"] as const;
type Kind = (typeof KINDS)[number];
const SEED = Number(process.env.AAO_SOAK_SEED ?? randomInt(1, 1_000_000));
const MINUTES = Number(process.env.AAO_SOAK_MINUTES ?? 0);
const PER_LANE = MINUTES > 0 ? 1_000 : Math.ceil(Number(process.env.AAO_SOAK_RUNS ?? 84) / 6);
const WORKERS = 3;
/** Runs of one tenant and one Workflow that are under way at the same time. */
const PARALLEL = 3;
/** A shell command that restarts the Postgres server. Used once, in the middle of a long run. */
const RESTART_POSTGRES = process.env.AAO_SOAK_POSTGRES_RESTART;
const WORKER = { AAO_WORKER_LEASE_MS: "3000", AAO_WORKER_HEARTBEAT_MS: "500", AAO_WORKER_RETRY_BASE_MS: "300", AAO_WORKER_RETRY_MAX_MS: "2000" };

const say = (event: string, extra: Record<string, unknown> = {}) => { process.stdout.write(`SOAK ${JSON.stringify({ event, ...extra })}\n`); };
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const OVER = new Set(["COMPLETED", "FAILED", "CANCELLED"]);

/** Reads that the test makes itself. The database goes away on purpose, so they try again. */
async function steady<T>(read: () => Promise<T>): Promise<T> {
  for (let left = 60; ; left -= 1) {
    try { return await read(); } catch (error) { if (left === 0) throw error; await sleep(250); }
  }
}
async function eventually<T>(what: string, read: () => Promise<T | undefined | false>, seconds = 90): Promise<T> {
  const end = Date.now() + seconds * 1_000;
  for (;;) {
    const value = await steady(read);
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out: ${what} (seed ${SEED})`);
    await sleep(100);
  }
}
/** What a person's browser does while a server restarts: the request fails, and they press the button again. */
async function press(send: () => Promise<Reply>): Promise<Reply> {
  for (let left = 60; ; left -= 1) {
    const reply = await send().catch((error: unknown) => { if (left === 0) throw error; return undefined; });
    if (reply && (reply.status < 500 && reply.body.error?.code !== "DURABILITY_IO_FAILED" || left === 0)) return reply;
    await sleep(250);
  }
}

interface Lane { kind: Kind; tenant: TenantName; hosted: Hosted; requester: Browser; reviewers: [Browser, Browser]; stranger: Browser; key: string }

it("no write is repeated, no approved Run is left behind, and no tenant sees another", async () => {
  say("started", { seed: SEED, minutes: MINUTES, runs: MINUTES > 0 ? "until the time is over" : PER_LANE * 6 });
  await withDatabase(async ({ url, pool: sql, role, runtimeUrl }) => {
    await migrate(sql);
    await grantRuntime(sql, role);
    const next = random(SEED);
    const accounts = PER_LANE;
    const [crm, github] = await Promise.all([startHosted("account-qualification", runtimeUrl, { tenants: TENANTS, accounts }), startHosted("issue-triage", runtimeUrl, { tenants: TENANTS })]);
    const installations = { crm, github };
    const servers: Record<Kind, Program> = { crm: crm.server, github: github.server };
    const workers: Record<Kind, Map<string, Program>> = { crm: new Map(), github: new Map() };
    const exits: Record<string, number> = {};
    const problems: string[] = [];
    let number = 0;
    const count = (name: string) => { exits[name] = (exits[name] ?? 0) + 1; };
    /** What a supervisor does. A process that starts while the database is away ends with an error, and is started again. */
    const supervised = async (launch: () => Promise<Program>): Promise<Program> => {
      for (let left = 20; ; left -= 1) {
        try { return await launch(); } catch (error) {
          if (left === 0 || !String(error).includes("startup_failed")) throw error;
          count("starts without a database");
          await sleep(500);
        }
      }
    };
    const addWorker = async (kind: Kind) => { const name = `${kind}.${number += 1}`; workers[kind].set(name, await supervised(() => installations[kind].startWorker(name, WORKER))); };
    const killWorker = async (kind: Kind, name: string) => {
      const worker = workers[kind].get(name);
      if (!worker || !workers[kind].delete(name)) return;
      await worker.kill();
      count("workers killed");
      await addWorker(kind);
    };
    const stopWell = async (what: string, program: Program) => {
      program.signal("SIGTERM");
      const code = await Promise.race([program.exited, sleep(40_000).then(() => "none" as const)]);
      if (code !== 0) problems.push(`${what} ended with ${code}: ${program.output.slice(-600)}`);
      count(`${what} stopped`);
    };
    let stopped: Promise<unknown> | undefined;
    const stopAll = () => stopped ??= Promise.all([crm.stop(), github.stop()]);
    const pending = new Set<Promise<unknown>>();
    const systems = new TargetSystems((target) => {
      const kind = target.id.startsWith("acc") ? "crm" : "github";
      const kill = (async () => {
        const job = await steady(async () => (await installations[kind].backend(target.tenant).queue.latest([target.runId!])).get(target.runId!));
        if (job?.workerId) await killWorker(kind, job.workerId);
      })().catch((error: unknown) => { problems.push(String(error)); }).finally(() => pending.delete(kill));
      pending.add(kill);
    });
    systems.attach(crm, github, TENANTS);
    try {
      const lanes: Lane[] = [];
      for (const kind of KINDS) {
        const hosted = installations[kind];
        for (const tenant of TENANTS) {
          hosted.person(`req-${tenant}`, tenant, "requester", "reviewer", "admin");
          for (const name of ["one", "two"]) hosted.person(`${name}-${tenant}`, tenant, "reviewer");
          for (const account of [hosted.crm[tenant].state.account, ...Object.values(hosted.crm[tenant].state.others)]) account.name = `Secret of ${tenant}`;
        }
        const signedIn: Omit<Lane, "stranger">[] = [];
        for (const tenant of TENANTS) {
          const requester = await hosted.signIn(`req-${tenant}`);
          const issued = await requester.act("/admin/api-keys", { name: "soak" });
          expect(issued.status, issued.text).toBe(201);
          signedIn.push({ kind, tenant, hosted, requester, reviewers: [await hosted.signIn(`one-${tenant}`), await hosted.signIn(`two-${tenant}`)], key: issued.body.key as string });
        }
        for (const [index, lane] of signedIn.entries()) lanes.push({ ...lane, stranger: signedIn[(index + 1) % signedIn.length]!.reviewers[0] });
      }
      await Promise.all(KINDS.flatMap((kind) => Array.from({ length: WORKERS }, () => addWorker(kind))));

      // --- Runs -------------------------------------------------------------
      const finished: { lane: Lane; target: Target; status: string; state: string; code?: string }[] = [];
      const summary: Record<string, number> = {};
      const tally = (name: string) => { summary[name] = (summary[name] ?? 0) + 1; };

      const start = async (lane: Lane, target: Target): Promise<string> => {
        const [owner, repo] = lane.hosted.github[lane.tenant].repository.split("/");
        const [workflowId, input] = lane.kind === "crm" ? [AUTO, { accountId: target.id }] : ["issue-triage-auto-resume", { owner, repo, issueNumber: Number(target.id) }];
        if (target.program) {
          // A program starts this one. Its key makes a repeated request safe.
          const headers = { authorization: `Bearer ${lane.key}`, "content-type": "application/json", "idempotency-key": `soak-${target.id}` };
          const reply = await press(async () => {
            const response = await fetch(`${lane.hosted.origin}/api/v1/runs`, { method: "POST", headers, body: JSON.stringify({ workflowId, input }) });
            const text = await response.text();
            return { status: response.status, text, body: JSON.parse(text) as Reply["body"], headers: response.headers };
          });
          expect([200, 202], reply.text).toContain(reply.status);
          return reply.body.runId as string;
        }
        for (;;) {
          const reply = await lane.requester.act(`/workflows/${workflowId}/runs`, { input }).catch(() => undefined);
          if (reply?.status === 200) return reply.body.runId as string;
          // The answer was lost. A person looks whether the Run is there before they start it again.
          await sleep(500);
          const { rows } = await steady(() => sql.query<{ run_id: string }>("SELECT run_id FROM aao.jobs WHERE project_id = $1 AND tenant_id = $2 AND kind = 'start' AND payload::jsonb #>> ARRAY['values', $3::text] = $4", [lane.hosted.projectId, lane.tenant, lane.kind === "crm" ? "accountId" : "issueNumber", target.id]));
          if (rows[0]) return rows[0].run_id;
          if (reply && reply.status < 500 && reply.body.error?.code !== "DURABILITY_IO_FAILED") throw new Error(`Run was not started: ${reply.status} ${reply.text}`);
        }
      };

      /** Everyone who must not decide tries to. Nothing may change. */
      const probe = async (lane: Lane, runId: string, approvalId: string, expectedFingerprint: string, link: string | undefined) => {
        const approve = { decision: "approved", expectedFingerprint };
        const decision = (browser: Browser, token: string) => press(() => browser.send("POST", "/api/v1/remote/decision", { token }));
        const attempts: [string, Reply, number[]][] = [
          ["a stranger reads", await press(() => lane.stranger.studio(`/runs/${runId}/workspace`)), [404]],
          ["a stranger approves", await press(() => lane.stranger.act(`/approvals/${approvalId}/resolve`, approve)), [404]],
          ["a stale proposal", await press(() => lane.reviewers[0].act(`/approvals/${approvalId}/resolve`, { ...approve, expectedFingerprint: "0".repeat(64) })), [409]],
          ...(link ? [
            ["a stranger uses the link", await decision(lane.stranger, link), [403]],
            ["the other reviewer uses the link", await decision(lane.reviewers[1], link), [403]],
            ["a forged link", await decision(lane.reviewers[0], `${link.slice(0, -4)}AAAA`), [401]],
          ] as [string, Reply, number[]][] : []),
        ];
        for (const [who, reply, statuses] of attempts) {
          tally("probes");
          if (!statuses.includes(reply.status)) problems.push(`${who}: ${reply.status} ${reply.text}`);
          if (reply.text.includes(`Secret of ${lane.tenant}`)) problems.push(`${who} saw data of ${lane.tenant}`);
        }
      };

      const decide = async (lane: Lane, target: Target, approvalId: string, expectedFingerprint: string): Promise<void> => {
        const [one, two] = lane.reviewers;
        const runId = target.runId!;
        const record = async () => steady(() => lane.hosted.approval(lane.tenant, approvalId));
        const message = () => eventually(`the link for ${runId}`, async () => lane.hosted.messages(lane.tenant).find((item) => item.runId === runId && item.reviewerId === one.id))
          .catch(async (error: Error) => { throw new Error(`${error.message}. Deliveries: ${JSON.stringify(await steady(() => lane.hosted.backend(lane.tenant).remote.readDeliveries(approvalId)))}`, { cause: error }); });
        const token = async (which: "approve" | "reject") => tokenOf((await message()).links[which]);
        const remote = (value: string) => () => one.send("POST", "/api/v1/remote/decision", { token: value, reason: "Checked." });
        const resolve = (who: Browser, decision: string) => () => who.act(`/approvals/${approvalId}/resolve`, { decision, expectedFingerprint });
        const isRemote = target.decision === "remote" || target.decision === "remote-reject" || target.decision === "race";
        await probe(lane, runId, approvalId, expectedFingerprint, isRemote ? await token("approve") : undefined);
        expect((await record()).status).toBe("pending");
        target.approved = !target.decision.includes("reject");
        const changes = lane.kind === "crm" ? [{ path: "arguments.newType", value: "Investor" }]
          : [{ path: "arguments.priority", value: "p0" }, { path: "arguments.labels", value: ["bug", "security"] }, { path: "arguments.commentBody", value: `Edited by ${lane.tenant} for ${target.id}.` }];
        const [approve, reject] = isRemote ? [await token("approve"), await token("reject")] : ["", ""];
        const senders: (() => Promise<Reply>)[] = {
          studio: [resolve(one, "approved")],
          edit: [() => one.act(`/approvals/${approvalId}/edit-and-approve`, { expectedFingerprint, reason: "Better.", changes })],
          remote: Array.from({ length: 4 }, () => remote(approve)),
          race: [remote(approve), resolve(two, "approved"), remote(approve)],
          reject: [resolve(one, "rejected")],
          "remote-reject": [remote(reject), remote(reject)],
        }[target.decision];
        // Each one is sent once. Only a request that got no answer is sent again, and then the record says who won.
        const replies = await Promise.all(senders.map((send) => press(send)));
        const wins = replies.filter((reply) => reply.status === 200).length;
        if (wins > 1) problems.push(`${runId}: ${wins} decisions were accepted`);
        const decided = await record();
        if (decided.status !== (target.approved ? "approved" : "rejected")) problems.push(`${runId}: the decision is ${decided.status}, answers ${replies.map((reply) => `${reply.status} ${reply.text}`).join(" | ")}`);
        tally(`decision ${target.decision}`);
      };

      const drive = async (lane: Lane, laneIndex: number, index: number): Promise<void> => {
        const place = index + laneIndex * 14 + (SEED % 56);
        const id = lane.kind === "crm" ? lane.hosted.accountIds[index]! : String(100 + index);
        const target: Target = { tenant: lane.tenant, id, decision: DECISIONS[place % DECISIONS.length]!, fault: FAULTS[place % FAULTS.length]!, arrived: place % 2 === 0, approved: false, writes: 0, asked: false, program: index % 4 === 3 };
        systems.targets.set(systems.key(lane.kind, lane.tenant, id), target);
        if (lane.kind === "github") lane.hosted.github[lane.tenant].state.issues.set(Number(id), { number: Number(id), title: `Secret of ${lane.tenant}`, body: "Checkout fails with an error.", state: "open", labels: [] });
        const runId = await start(lane, target);
        target.runId = runId;
        const { store, queue } = lane.hosted.backend(lane.tenant);
        const look = async () => {
          // The job first. When it is over, the Run no longer changes. The other order could pair an old status with a finished job.
          const jobs = await queue.latest([runId]);
          const checkpoint = await store.getLatestCheckpoint(runId);
          return { status: checkpoint?.executionSnapshot.run.status ?? "NONE", job: jobs.get(runId) };
        };
        const settled = (what: string) => eventually(`${runId} (${target.decision}, ${target.fault}) ${what}`, async () => {
          const now = await look();
          return (now.job?.state === "done" || now.job?.state === "parked") && now;
        }).catch(async (error: Error) => {
          const [{ rows: jobs }, { rows: events }] = await steady(() => Promise.all([sql.query("SELECT job_id, state, worker_id, lease_epoch, attempt, retry_count, available_at, lease_expires_at, last_error_code, clock_timestamp() AS now FROM aao.jobs WHERE run_id = $1 ORDER BY job_id", [runId]), sql.query("SELECT * FROM aao.job_events WHERE run_id = $1 ORDER BY job_event_id DESC LIMIT 12", [runId])]));
          throw new Error(`${error.message}. After ${Math.round((Date.now() - began) / 1_000)} s. Workers: ${[...workers[lane.kind]].map(([name, { child }]) => `${name}=${child.exitCode ?? child.signalCode ?? "runs"}`).join()}. Jobs: ${JSON.stringify(jobs)}. Events: ${JSON.stringify(events)}`, { cause: error });
        });
        let now = await settled("to wait for its Approval");
        for (let left = 5; left > 0 && now.status !== "WAITING_FOR_APPROVAL"; left -= 1) {
          tally(`before approval: ${now.status} ${now.job?.state} ${now.job?.lastErrorCode ?? ""}`);
          if (OVER.has(now.status)) break;
          await press(() => lane.requester.act(`/runs/${runId}/resume`));
          now = await settled("to wait for its Approval");
        }
        if (now.status === "WAITING_FOR_APPROVAL") {
          const record = await eventually(`the Approval of ${runId}`, async () => (await lane.hosted.backend(lane.tenant).snapshot()).approvals.list!().find((item) => item.runId === runId));
          await decide(lane, target, record.approvalId, record.requestFingerprint);
          // A rejection ends here: such a Run keeps waiting, and can only fail if someone resumes it.
          // Nobody presses "resume" for an approved one. If the decision does not continue it, it is stranded.
          if (target.approved) await eventually(`${runId} (${target.decision}, ${target.fault}) to continue after the decision`, async () => { const value = await look(); return value.status !== "WAITING_FOR_APPROVAL" && value; });
          now = await settled("to finish");
          for (let left = 6; left > 0 && target.approved && now.status !== "COMPLETED"; left -= 1) {
            tally(`parked: ${now.job?.lastErrorCode ?? now.status}`);
            if (target.program) break; // Started by a program, which cannot ask for another attempt.
            target.asked = true;
            const reply = await press(() => lane.requester.act(`/runs/${runId}/retry-external`));
            if (reply.status !== 200) problems.push(`${runId}: a person could not ask for another attempt: ${reply.status} ${reply.text}`);
            now = await settled("to finish after a person asked");
          }
        }
        finished.push({ lane, target, status: now.status, state: now.job!.state, ...(now.job!.lastErrorCode ? { code: now.job!.lastErrorCode } : {}) });
        tally(`end: ${now.status}/${now.job!.state}`);
      };

      // --- Turbulence -------------------------------------------------------
      const began = Date.now();
      const until = began + MINUTES * 60_000;
      let over = false;
      const restarting = new Set<Kind>();
      let peak = 0;
      const memory: Record<Kind, number[]> = { crm: [], github: [] };
      const size = (program: Program) => { try { return Math.round(Number(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${program.child.pid}/status`, "utf8"))?.[1] ?? 0) / 1024); } catch { return 0; } };
      let largestWorker = 0;
      const connections = async () => Number((await steady(() => sql.query<{ count: string }>("SELECT count(*) FROM pg_stat_activity WHERE usename = $1", [role]))).rows[0]!.count);
      const watch = (async () => {
        for (let tick = 0; !over; tick += 1) {
          peak = Math.max(peak, await connections());
          for (const kind of KINDS) {
            for (const [name, worker] of workers[kind]) {
              largestWorker = Math.max(largestWorker, size(worker));
              if (worker.child.exitCode === null) continue;
              // Nobody stopped it. An operator's supervisor would start it again, but it must not end in the first place.
              problems.push(`${name} ended by itself: ${worker.output.slice(-1_500)}`);
              if (workers[kind].delete(name)) await addWorker(kind);
            }
            const server = servers[kind];
            if (server.child.exitCode !== null && !restarting.has(kind)) {
              problems.push(`the control plane of ${kind} ended by itself: ${server.output.slice(-1_500)}`);
              servers[kind] = await supervised(() => installations[kind].startServer());
            }
            if (tick % 20 === 0) memory[kind].push(size(servers[kind]));
          }
          await sleep(500);
        }
      })();
      const any = <T,>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!;
      const rotate = async (kind: Kind) => {
        const name = any([...workers[kind].keys()]);
        const worker = workers[kind].get(name);
        if (!worker || !workers[kind].delete(name)) return;
        await addWorker(kind);
        await stopWell("worker", worker);
      };
      const restartServer = async (kind: Kind) => {
        restarting.add(kind);
        await stopWell("control plane", servers[kind]);
        servers[kind] = await supervised(() => installations[kind].startServer());
        restarting.delete(kind);
      };
      const cut = async () => { await steady(() => sql.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = $1", [role])); count("all connections cut"); };
      const events: (() => Promise<unknown> | void)[] = [
        () => rotate("crm"), () => { systems.burst(any(TENANTS), 2_000); }, () => killWorker("github", any([...workers.github.keys()])), () => rotate("github"), cut,
        () => killWorker("crm", any([...workers.crm.keys()])), () => { systems.burst(any(TENANTS), 2_000); }, () => restartServer("crm"), () => restartServer("github"),
      ];
      let restarted = !RESTART_POSTGRES;
      const turbulence = (async () => {
        for (let turn = 0; !over; turn += 1) {
          await sleep(1_500 + next() * 2_500);
          if (over) return;
          if (!restarted && Date.now() > began + MINUTES * 30_000) { restarted = true; execSync(RESTART_POSTGRES!, { stdio: "ignore" }); count("Postgres restarted"); }
          // One restart of each server is enough. Afterwards they stay, so that a leak can show.
          if (turn >= events.length && turn % events.length >= 7) continue;
          await events[turn % events.length]!();
        }
      })();
      const work = Promise.all(lanes.map(async (lane, laneIndex) => {
        let index = 0;
        await Promise.all(Array.from({ length: PARALLEL }, async () => {
          while (index < PER_LANE && (MINUTES === 0 || Date.now() < until)) await drive(lane, laneIndex, index++);
        }));
      }));
      // An error of the suite itself must not look like a stranded Run later.
      await Promise.race([work, Promise.all([watch, turbulence]).then(() => work)]);
      over = true;
      await Promise.all([watch, turbulence]);
      await Promise.all(pending);

      // --- The four invariants ----------------------------------------------
      // 1. Writes.
      for (const { lane, target, status, state, code } of finished) {
        const what = `${lane.kind} ${target.tenant} ${target.id} ${target.runId} (${target.decision}, ${target.fault}, ${status}, ${state} ${code ?? ""})`;
        const edited = target.decision === "edit";
        if (lane.kind === "crm") {
          const { account, others } = lane.hosted.crm[lane.tenant].state;
          const stored = others[target.id] ?? account;
          const writes = stored.versionNumber - 4;
          // A Run that stopped for a person may have written once: it stopped because it could not prove that.
          if (writes > 1 || (status === "COMPLETED" ? writes !== 1 : writes > 0 && !(state === "parked" && code))) problems.push(`${what}: ${writes} writes`);
          if (writes > 0 && stored.type !== (edited ? "Investor" : "Partner")) problems.push(`${what}: wrote ${stored.type}`);
        } else {
          const { comments, issues } = lane.hosted.github[lane.tenant].state;
          const mine = comments.filter((item) => item.issue === Number(target.id));
          if (mine.length > 1 || (status === "COMPLETED" && mine.length !== 1) || (!target.approved && mine.length > 0)) problems.push(`${what}: ${mine.length} comments`);
          const body = edited ? `Edited by ${lane.tenant} for ${target.id}.` : "Thanks for the report.";
          if (mine[0] && !mine[0].body.startsWith(`${body}\n\n<!-- aao-triage:`)) problems.push(`${what}: wrote ${mine[0].body}`);
          const labels = issues.get(Number(target.id))!.labels;
          if (status === "COMPLETED" ? String(labels) !== (edited ? "priority:p0,bug,security" : "priority:p1,bug") : !target.approved && labels.length > 0) problems.push(`${what}: labels ${labels.join()}`);
        }
      }
      problems.push(...systems.violations);

      // 2. Nothing is approved and left behind, and no job is still open.
      const { rows: open } = await steady(() => sql.query("SELECT run_id, state, last_error_code FROM aao.jobs WHERE state IN ('queued', 'leased')"));
      if (open.length > 0) problems.push(`open jobs: ${JSON.stringify(open)}`);
      // A person who asks for another attempt gets the Run finished. Only a program cannot ask, and nobody can after a second
      // worker died at the same write: AAO repeats an unclear step once (ADR-019).
      for (const { target, status, state, code } of finished) if (target.approved && !target.program && status !== "COMPLETED" && code !== "DURABILITY_RECOVERY_REPLAY_EXHAUSTED") problems.push(`${target.runId} (${target.decision}, ${target.fault}) is ${status}/${state} ${code ?? ""}, although a person asked again`);
      for (const { lane, target, status, state, code } of finished) if (target.approved && status !== "COMPLETED" && !(state === "parked" && code)) problems.push(`${target.runId} was approved and is ${status}/${state} for ${lane.tenant}`);

      // 3. Tenants, Audit, and the evidence of each decision.
      const ids = Object.fromEntries(lanes.map((lane) => [`${lane.kind}/${lane.tenant}`, finished.filter((item) => item.lane === lane).map((item) => item.target.runId!)]));
      const resolved = new Map((await sql.query<{ run_id: string; type: string; count: string }>("SELECT run_id, type, count(*) FROM aao.job_events WHERE type IN ('reclaimed', 'parked') GROUP BY 1, 2")).rows.map((row) => [`${row.run_id}/${row.type}`, Number(row.count)]));
      let audited = 0;
      for (const lane of lanes) {
        const { hosted, tenant, kind } = lane;
        const own = ids[`${kind}/${tenant}`]!;
        const foreign = Object.entries(ids).filter(([name]) => name !== `${kind}/${tenant}`).flatMap(([, runs]) => runs);
        const backend = hosted.backend(tenant);
        expect([...await backend.store.listRunIds()].sort()).toEqual([...own].sort());
        const listed = await lane.requester.studio("/runs");
        const messages = JSON.stringify(hosted.messages(tenant));
        for (const runId of foreign) if (listed.text.includes(runId) || messages.includes(runId)) problems.push(`${tenant} sees ${runId}`);
        if (hosted.crm[tenant].state.refused + hosted.github[tenant].state.refused > 0) problems.push(`${tenant}'s target system got another tenant's key`);
        const approvals = new Map((await backend.snapshot()).approvals.list!().map((item) => [item.runId, item]));
        for (const { target, status, state, code } of finished.filter((item) => item.lane === lane)) {
          const runId = target.runId!;
          const { events, valid } = await backend.readAudit([runId]);
          const of = (type: string) => events.filter((event) => event.type === type);
          audited += events.length;
          const record = approvals.get(runId);
          const bad = (what: string) => problems.push(`Audit of ${runId} (${target.decision}, ${target.fault}): ${what}`);
          if (!valid) bad("the chain is broken");
          if (events.some((event) => event.runId !== runId)) bad("another Run's event");
          for (const [type, kept] of [["run.execution.reclaimed", "reclaimed"], ["run.execution.parked", "parked"]] as const) if (of(type).length !== (resolved.get(`${runId}/${kept}`) ?? 0)) bad(`${of(type).length} ${type}, but ${resolved.get(`${runId}/${kept}`) ?? 0} happened`);
          // A Run can also stop before its Approval, for example when its worker died during a step that must not run twice.
          if (!record) {
            if (status !== "FAILED" && !(state === "parked" && code && of("run.execution.parked").length > 0)) bad(`no Approval, and ${status}/${state} ${code ?? ""}`);
            if (of("approval.requested").length > 0) bad("an Approval was requested and is gone");
            continue;
          }
          const [decided] = of("approval.resolved");
          if (of("approval.requested").length !== 1 || of("approval.resolved").length !== 1) bad(`${of("approval.requested").length} requests, ${of("approval.resolved").length} decisions`);
          if (decided?.actor?.id !== record.resolvedBy?.id || !lane.reviewers.some((reviewer) => reviewer.id === record.resolvedBy?.id)) bad("the wrong reviewer");
          if ((decided?.payload as { decisionDigest?: string }).decisionDigest !== approvalDecisionDigest(record)) bad("the digest of the decision does not match");
          if (target.decision === "edit" && !verifyApprovalEdit(record)) bad("the digests of the edit do not match");
          if (target.approved && of("run.resumed").length === 0) bad("no run.resumed");
        }
      }

      // 4. A clean end.
      await Promise.all([...KINDS.flatMap((kind) => [...workers[kind].values()].map((worker) => stopWell("worker", worker))), ...KINDS.map((kind) => stopWell("control plane", servers[kind]))]);
      await stopAll();
      await sleep(500);
      const left = await connections();
      if (left > 0) problems.push(`${left} connections are still open`);
      const { rows: leases } = await sql.query("SELECT run_id FROM aao.jobs WHERE state = 'leased'");
      if (leases.length > 0) problems.push(`leases are still held: ${JSON.stringify(leases)}`);

      say("finished", { seed: SEED, seconds: Math.round((Date.now() - began) / 1_000), runs: finished.length, summary, faults: systems.seen, turbulence: exits, auditEvents: audited, mostConnections: peak, connectionsLeft: left, largestWorkerMb: largestWorker, controlPlaneMb: memory, problems: problems.length });
      for (const problem of problems) say("problem", { problem });
      expect(problems, `seed ${SEED}, database ${new URL(url).pathname}`).toEqual([]);
    } finally {
      await stopAll();
    }
  });
});
