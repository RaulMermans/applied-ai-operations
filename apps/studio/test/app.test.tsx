// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App";
import type { StudioPackDetail, StudioReadinessReport } from "../src/api";
import { failure, project, runDetail, session, stubFetch } from "./support";

beforeEach(() => { window.location.hash = "#/runs/run.1"; });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.location.hash = ""; });

const readiness: StudioReadinessReport = {
  companyId: "northstar", packIdentity: "aao.research@1.0.0", workflowId: "research", workflowVersion: "1.0.0", status: "NOT_VERIFIED",
  requirements: [{ category: "tool", name: "Search", requiredRef: "web.search@1.0.0", status: "MISSING", remediation: "Register the Tool." }],
  diagnostics: [], nextSteps: ["Supply registration evidence."],
};

const pack: StudioPackDetail = {
  summary: {
    id: "aao.research", version: "1.0.0", identity: "aao.research@1.0.0", name: "Research", description: "d", category: "research", tags: [], outcomeClass: "read_only",
    workflow: { id: "research", version: "1.0.0", planFingerprint: "b".repeat(64) },
    requirements: { toolRefs: [], modelPolicyRefs: [], modelCapabilities: [], integrationSlots: [], preliminaryPermissions: [], approval: { required: false } },
    evalProfileRef: "research.evals@1.0.0",
  },
  businessPurpose: "Research a company", limitations: [], adoption: [],
  compatibility: { status: "NOT_VERIFIED", verified: false, diagnostic: "No evidence.", requirements: [] },
};

describe("App", () => {
  it("shows Studio unavailable, not a failed login, when the control plane is down, and recovers on retry", async () => {
    let down = true;
    stubFetch({
      "GET /session": () => { if (down) throw new TypeError("Failed to fetch"); return session(); },
      "GET /project": project,
      "GET /runs/run.1": runDetail(),
    });
    render(<App />);
    expect(await screen.findByRole("heading", { name: "Studio unavailable" })).toBeTruthy();
    expect(screen.getByText("Failed to fetch")).toBeTruthy();
    expect(screen.queryByText("Local operator sign-in")).toBeNull();
    down = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("heading", { name: "Run inspector" })).toBeTruthy();
  });

  it("asks for a token on 401, reports a refused one, then opens the requested Run", async () => {
    let signedIn = false;
    const calls = stubFetch({
      "GET /session": () => failure(401, "STUDIO_UNAUTHENTICATED", "Sign in"),
      "POST /session": (init?: RequestInit) => (JSON.parse(String(init!.body)).token === "good" ? (signedIn = true, session()) : failure(401, "STUDIO_UNAUTHENTICATED", "Token was refused")),
      "GET /project": project,
      "GET /runs/run.1": runDetail(),
    });
    render(<App />);
    const field = await screen.findByLabelText("Host-issued token");
    fireEvent.change(field, { target: { value: "bad" } });
    fireEvent.click(screen.getByRole("button", { name: "Open Studio" }));
    expect(await screen.findByText("Token was refused")).toBeTruthy();
    expect(signedIn).toBe(false);
    fireEvent.change(field, { target: { value: "good" } });
    fireEvent.click(screen.getByRole("button", { name: "Open Studio" }));
    expect(await screen.findByRole("region", { name: "Execution summary" })).toBeTruthy();
    expect(calls.every((call) => !call.key.includes("good"))).toBe(true);
    expect(window.location.href).not.toContain("good");
  });

  it("keeps the shell and explains when only the project source fails", async () => {
    stubFetch({ "GET /session": session(), "GET /project": () => failure(503, "INSPECTION_SOURCE_UNAVAILABLE", "Project store is locked"), "GET /runs/run.1": runDetail() });
    render(<App />);
    expect(await screen.findByText("Project source unavailable: Project store is locked")).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "Studio" })).toBeTruthy();
  });

  it("opens a company readiness link redirected from the old Control Center", async () => {
    window.location.hash = "#/packs/aao.research%401.0.0/northstar";
    stubFetch({
      "GET /session": session(), "GET /project": project,
      "GET /packs": { packs: [] },
      "GET /packs/aao.research%401.0.0": { pack },
      "GET /companies": { companies: [], compatibility: [{ companyId: "northstar", packIdentity: "aao.research@1.0.0", status: "NOT_VERIFIED", verified: false }] },
      "GET /companies/northstar/packs/aao.research%401.0.0/readiness": { report: readiness },
    });
    render(<App />);
    expect(await screen.findByText("Supply registration evidence.")).toBeTruthy();
    expect(screen.getByText("Register the Tool.")).toBeTruthy();
    expect(screen.getByText("MISSING")).toBeTruthy();
  });

  it.each([["#/runs/run%3A7", "GET /runs/run%3A7"], ["#/runs/run%ZZ", "GET /runs/run%25ZZ"]])("decodes %s once and survives malformed escapes", async (hash, key) => {
    window.location.hash = hash;
    const calls = stubFetch({ "GET /session": session(), "GET /project": project, [key]: runDetail() });
    render(<App />);
    expect(await screen.findByRole("region", { name: "Execution summary" })).toBeTruthy();
    expect(calls.map((call) => call.key)).toContain(key);
  });

  it("renders hostile evidence as text, and gives an inspection session no usable mutation control", async () => {
    const hostile = '<img src=x onerror="alert(1)"><script>alert(2)</script>';
    const base = runDetail();
    stubFetch({
      "GET /session": session(), "GET /project": project,
      "GET /runs/run.1": runDetail({
        summary: { ...base.summary, status: "WAITING_FOR_APPROVAL", companyId: hostile },
        advanced: { ...base.advanced!, diagnostics: [{ code: "X", severity: "info", observed: hostile, explanation: "", suggestedCheck: hostile }] },
      }),
    });
    render(<App />);
    const main = await screen.findByRole("main");
    await screen.findByRole("region", { name: "Run diagnostics" });
    expect(main.textContent).toContain(hostile);
    expect(main.querySelector("script, img")).toBeNull();
    expect(main.querySelector("form")).toBeNull();
    const mutations = [...main.querySelectorAll("button")].filter((item) => /^\s*(resume|approve|reject|cancel|run|start)\b/i.test(item.textContent ?? ""));
    expect(mutations.map((item) => item.textContent)).toEqual(["Resume"]);
    expect(mutations.every((item) => item.disabled)).toBe(true);
  });

  it("links every listed Run to its inspector", async () => {
    window.location.hash = "#/runs";
    stubFetch({ "GET /session": session(), "GET /project": project, "GET /runs": { runs: [{ ...runDetail().summary, status: "UNKNOWN", statusSource: "unavailable" }] }, "GET /runs/run.1": runDetail() });
    render(<App />);
    const cell = await screen.findByText("run.1");
    expect(cell.closest("tr")!.textContent).toContain("UNKNOWN");
    fireEvent.click(cell);
    expect(await screen.findByRole("region", { name: "Execution summary" })).toBeTruthy();
  });
});
