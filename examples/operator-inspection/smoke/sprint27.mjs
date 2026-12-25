// Sprint 27 compiled smoke: read-only Operator Inspection using compiled package output only.
// No network, API keys, or external databases.
import process from "node:process";
import {
  CANONICAL_NORTHSTAR_MANIFEST,
  COMPANY_RESEARCH_PACK,
  createCanonicalDemoInspectionSource,
  createOperatorInspectionService,
  createVerifiedRegistrationEvidenceForCompany,
  findForbiddenInspectionKeys,
  projectPackCompatibilitySummary,
} from "@aao/operator-inspection";
import { buildApp, createStudioHost, createStudioSessionStore } from "../../../apps/control-plane/dist/app.js";

const assert = (condition, message) => {
  if (!condition) {
    process.stderr.write(`Smoke Assertion Failed: ${message}\n`);
    throw new Error(message);
  }
};

const source = await createCanonicalDemoInspectionSource();
const service = createOperatorInspectionService(source);

// 1. Demo source provenance = DEMO
const prov = await service.getProvenance();
assert(prov.mode === "demo", `Demo source provenance must be DEMO, got ${prov.mode}`);
assert(prov.label.includes("DEMO DATA"), "Provenance label must identify demo data");

// 2. Compatibility status derives from independent proof registration evidence
const overview = await service.getOverview();
assert(overview.readOnly === true, "overview must be read-only");
assert(overview.counts.companies === 2 && overview.counts.capabilityPacks === 3, "companies/packs counts");
assert(overview.counts.unverifiedPackBindings === 6, "all 6 bindings unverified without registration evidence");
assert(overview.counts.compatiblePackBindings === 0, "0 compatible bindings without registration evidence");

const { packs, compatibility } = await service.listCapabilityPacks();
assert(packs.length === 3, "3 packs");
assert(
  compatibility.every((c) => c.status === "NOT_VERIFIED" && !c.verified),
  "compatibility reports NOT_VERIFIED when trusted proof snapshots are absent"
);

// 3. Missing registration snapshot → NOT_VERIFIED
const missingSnapshotSummary = projectPackCompatibilitySummary({
  companyManifest: CANONICAL_NORTHSTAR_MANIFEST,
  pack: COMPANY_RESEARCH_PACK,
  registrationEvidence: undefined,
});
assert(missingSnapshotSummary.status === "NOT_VERIFIED", "missing registration snapshot must produce NOT_VERIFIED");
assert(missingSnapshotSummary.verified === false, "unverified must have verified=false");
assert(missingSnapshotSummary.reasonCode === "PACK_EVIDENCE_UNAVAILABLE", "reasonCode must be PACK_EVIDENCE_UNAVAILABLE");

// 4. Missing registered Tool → INCOMPATIBLE
const driftEvidence = createVerifiedRegistrationEvidenceForCompany("northstar-commerce", {
  company_research: { tools: [] },
});
const driftSummary = projectPackCompatibilitySummary({
  companyManifest: CANONICAL_NORTHSTAR_MANIFEST,
  pack: COMPANY_RESEARCH_PACK,
  registrationEvidence: driftEvidence.company_research,
});
assert(driftSummary.status === "INCOMPATIBLE", "missing registered tool must produce INCOMPATIBLE");
assert(driftSummary.reasonCode === "PACK_REQUIREMENT_MISSING", "reasonCode must be PACK_REQUIREMENT_MISSING");

// Valid independent registration evidence produces COMPATIBLE
const validEvidence = createVerifiedRegistrationEvidenceForCompany("northstar-commerce");
const validSummary = projectPackCompatibilitySummary({
  companyManifest: CANONICAL_NORTHSTAR_MANIFEST,
  pack: COMPANY_RESEARCH_PACK,
  registrationEvidence: validEvidence.company_research,
});
assert(validSummary.status === "COMPATIBLE", "valid registration snapshot must produce COMPATIBLE");
assert(validSummary.verified === true, "verified must be true");

// Workflows, Runs, Approvals, Evaluations baseline checks
const workflows = await service.listWorkflows();
for (const p of packs) {
  const w = workflows.find((x) => x.workflowId === p.workflow.id);
  assert(w && w.planFingerprint === p.workflow.planFingerprint, `plan fingerprint pinned for ${p.identity}`);
}

const runs = await service.listKnownRuns();
const byId = Object.fromEntries(runs.map((r) => [r.runId, r]));
assert(byId["run.northstar.cr.001"].status === "COMPLETED", "completed run");
assert(byId["run.arbor.ops.002"].status === "WAITING_FOR_APPROVAL", "waiting run");
assert(byId["run.northstar.cr.003"].status === "FAILED", "failed run");
assert(byId["run.arbor.cr.incomplete"].status === "UNKNOWN", "incomplete trace without runtime state is UNKNOWN");

const approval = await service.getApprovalSummary("approval.arbor.ops.002");
assert(approval.status === "pending", "pending approval from authoritative record");

const evals = await service.listKnownEvaluationResults();
assert(evals.some((e) => e.status === "REGISTERED" && !e.executed), "registered profile is not an executed result");
assert(evals.filter((e) => e.status === "PASSED").length === 3, "three passed evaluations");

const trace = await service.getRunTraceInspection("run.northstar.ops.001");
assert(findForbiddenInspectionKeys(trace).length === 0, "trace has no forbidden content");
assert(findForbiddenInspectionKeys(overview).length === 0, "overview has no forbidden content");

let limited = false;
try {
  await service.listKnownRuns({ limit: 100000 });
} catch (err) {
  limited = err.code === "INSPECTION_LIMIT_EXCEEDED";
}
assert(limited, "over-limit request refused");

// 5. Browser HTTP Surface Tests via Fastify app
const sessions = createStudioSessionStore();
const app = buildApp({ inspectionSource: source, studio: createStudioHost({ mode: "demo", inspectionSource: source }), studioSessions: sessions });
const loopbackHeaders = { host: "127.0.0.1:4000" };
const login = await app.inject({ method: "POST", url: "/api/v1/studio/session", headers: { ...loopbackHeaders, "content-type": "application/json" }, payload: { token: sessions.bootstrapToken } });
const studioHeaders = { ...loopbackHeaders, cookie: String(login.headers["set-cookie"]).split(";")[0] };

// 5a. Legacy overview redirects to Studio; Studio lists the known Run and labels demo data
const ccRes = await app.inject({ method: "GET", url: "/control-center", headers: loopbackHeaders });
assert(ccRes.statusCode === 302 && ccRes.headers.location === "http://127.0.0.1:4000/studio", "GET /control-center redirects to Studio");
const studioRuns = (await app.inject({ method: "GET", url: "/api/v1/studio/runs", headers: studioHeaders })).json().runs;
assert(studioRuns.some((run) => run.runId === "run.northstar.cr.001"), "Known Run listed in Studio");
const studioProject = (await app.inject({ method: "GET", url: "/api/v1/studio/project", headers: studioHeaders })).json();
assert(studioProject.provenance.label.includes("DEMO DATA"), "Demo provenance labelled in Studio");

// 6. Known Run detail → authoritative metadata + timeline
const runLink = await app.inject({ method: "GET", url: "/control-center/runs/run.northstar.cr.001", headers: loopbackHeaders });
assert(runLink.statusCode === 302 && runLink.headers.location === "http://127.0.0.1:4000/studio#/runs/run.northstar.cr.001", "legacy Run link redirects to the same Run");
const runDetail = (await app.inject({ method: "GET", url: "/api/v1/studio/runs/run.northstar.cr.001", headers: studioHeaders })).json();
assert(runDetail.summary.status === "COMPLETED", "authoritative completed status in Studio detail");
assert(runDetail.summary.statusSource === "authoritative_runtime", "statusSource authoritative_runtime in Studio detail");
assert(runDetail.inspection.trace.events[0].sequence === 0, "trace timeline events projected");
assert(runDetail.evidenceKind === "demonstration_fixture", "demo evidence kind on Run detail");

// 7. Incomplete Run → UNKNOWN, not RUNNING
const incomplete = (await app.inject({ method: "GET", url: "/api/v1/studio/runs/run.arbor.cr.incomplete", headers: studioHeaders })).json();
assert(incomplete.summary.status === "UNKNOWN", "incomplete run status is UNKNOWN, never inferred as RUNNING");
assert(incomplete.summary.statusSource === "unavailable", "status source is unavailable");

// 8. Missing Run → safe 404
const missingRes = await app.inject({
  method: "GET",
  url: "/control-center/runs/run.missing_proof_run",
  headers: loopbackHeaders,
});
assert(missingRes.statusCode === 404, "missing run returns 404");
assert(missingRes.json().error.code === "INSPECTION_NOT_FOUND", "missing run returns INSPECTION_NOT_FOUND");
assert(!missingRes.body.includes("at "), "no stack trace in missing run response");

// 9. Foreign Host/Origin → refused
const foreignHostRes = await app.inject({
  method: "GET",
  url: "/control-center/runs/run.northstar.cr.001",
  headers: { host: "evil.example" },
});
assert(foreignHostRes.statusCode === 403, "foreign host refused with 403");

const foreignOriginRes = await app.inject({
  method: "GET",
  url: "/control-center/runs/run.northstar.cr.001",
  headers: { ...loopbackHeaders, origin: "https://evil.example" },
});
assert(foreignOriginRes.statusCode === 403, "foreign origin refused with 403");

// 10. Inspection → zero model, Tool, Approval and business mutations
for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
  const mutRes = await app.inject({
    method,
    url: "/control-center/runs/run.northstar.cr.001",
    headers: loopbackHeaders,
  });
  assert(mutRes.statusCode === 405, `Mutating method ${method} must return 405`);
}

await app.close();

// Deterministic output check
const second = await createOperatorInspectionService(await createCanonicalDemoInspectionSource()).getOverview();
assert(JSON.stringify(second) === JSON.stringify(overview), "deterministic output");

process.stdout.write("SPRINT_27_OPERATOR_INSPECTION_SMOKE_OK\n");
