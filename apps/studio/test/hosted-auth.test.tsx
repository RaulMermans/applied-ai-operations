// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App";
import type { StudioSession } from "../src/api";
import { approval, failure, project, runDetail, session, stubFetch } from "./support";

beforeEach(() => { window.location.hash = "#/runs/run.1"; });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.location.hash = ""; });

const member = (roles: NonNullable<StudioSession["member"]>["roles"], over: Partial<StudioSession> = {}) => session({
  boundHost: "hosted-oidc", identity: { id: "user.a", type: "user", authority: "execute" },
  capabilities: { inspect: true, execute: roles.includes("requester"), resolveApprovals: roles.includes("reviewer") },
  member: { tenant: { id: "acme", name: "Acme" }, roles, displayName: "Alex" }, ...over,
});
const signedOut = () => failure(401, "AUTH_REQUIRED", "Sign in to continue.");
const enabled = { ...project, operations: { enabled: true, reason: "" } };
const owned = (id: string) => runDetail({ durable: { requester: { id }, checkpoint: { checkpointId: "c", sequence: 1, createdAt: "T" } } });

describe("hosted sign-in", () => {
  it("offers the identity provider, never a token field, and returns to the same page", async () => {
    stubFetch({ "GET /session": signedOut });
    render(<App />);
    const link = await screen.findByRole("link", { name: "Sign in" });
    expect(link.getAttribute("href")).toBe("/auth/login?returnTo=%2Fstudio%23%2Fruns%2Frun.1");
    expect(screen.queryByLabelText("Host-issued token")).toBeNull();
  });

  it("shows the person, the tenant, and every role, and signs out on the server", async () => {
    const calls = stubFetch({ "GET /session": member(["requester", "reviewer"]), "GET /project": enabled, "GET /runs/run.1": owned("user.a"), "POST /auth/logout": () => new Response(null, { status: 200 }) });
    render(<App />);
    expect(await screen.findByText("Alex")).toBeTruthy();
    expect(screen.getByText("Tenant: Acme")).toBeTruthy();
    expect([screen.getByText("requester"), screen.getByText("reviewer")]).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: /Sign out/ }));
    expect(await screen.findByRole("link", { name: "Sign in" })).toBeTruthy();
    expect(new Headers(calls.find((call) => call.key === "POST /auth/logout")!.init!.headers).get("x-aao-studio-csrf")).toBe("csrf-1");
  });

  it("does not claim a sign-out that failed", async () => {
    stubFetch({ "GET /session": member(["viewer"]), "GET /project": enabled, "GET /runs/run.1": owned("user.b"), "POST /auth/logout": failure(503, "HOSTED_UNAVAILABLE", "x") });
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: /Sign out/ }));
    expect(await screen.findByText(/You are still signed in/)).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Sign in" })).toBeNull();
  });

  it("removes loaded data as soon as any request answers that the session ended", async () => {
    let open = true;
    stubFetch({ "GET /session": () => (open ? member(["requester"]) : signedOut()), "GET /project": enabled, "GET /runs/run.1": owned("user.a"), "POST /runs/run.1/resume": signedOut });
    render(<App />);
    const resume = await screen.findByRole("button", { name: "Resume" });
    open = false;
    fireEvent.click(resume);
    expect(await screen.findByRole("link", { name: "Sign in" })).toBeTruthy();
    expect(screen.queryByText("Execution summary")).toBeNull();
    expect(screen.queryByText("Alex")).toBeNull();
  });

  it("shows no earlier data when a refresh is forbidden", async () => {
    let allowed = true;
    stubFetch({ "GET /session": () => (allowed ? member(["viewer"]) : failure(403, "STUDIO_FORBIDDEN", "No access.")), "GET /project": enabled, "GET /runs/run.1": owned("user.b") });
    render(<App />);
    await screen.findByText("Execution summary");
    allowed = false;
    fireEvent.click(screen.getByRole("button", { name: /Refresh/ }));
    expect(await screen.findByText("No access.")).toBeTruthy();
    expect(screen.queryByText("Execution summary")).toBeNull();
  });
});

describe("hosted roles", () => {
  it("lets only the requester of a Run resume it", async () => {
    stubFetch({ "GET /session": member(["requester"]), "GET /project": enabled, "GET /runs/run.1": owned("user.b") });
    render(<App />);
    expect((await screen.findByRole("button", { name: "Resume" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Only the requester of this Run can resume or retry it.")).toBeTruthy();
  });

  it("explains that a requester who is also a reviewer cannot decide on their own change", async () => {
    window.location.hash = "#/approvals/approval.1";
    const own = approval({ requestedBy: { id: "user.a" } });
    stubFetch({ "GET /session": member(["requester", "reviewer"]), "GET /project": enabled, "GET /approvals": { approvals: [own] }, "GET /approvals/approval.1": { approval: own } });
    render(<App />);
    expect((await screen.findAllByText(/Self-approval is not permitted/)).length).toBeGreaterThan(0);
  });

  it("gives an admin the members and keys, and shows a new key once", async () => {
    window.location.hash = "#/settings";
    const settings = { project: { id: "p1", name: "P", frameworkVersion: "1", readiness: "READY", executionMode: "fixture", durabilityBackend: "postgres", durabilityRoot: null }, operations: { enabled: true, reason: "" }, liveProviderVerification: "NOT_VERIFIED", evidenceSources: [], permissionClasses: [], governance: { selfApproval: "", studioAuthority: "" }, limitations: [] };
    const people = [{ actorId: "user.a", roles: ["admin"], status: "active", displayName: "Alex", lastSignInAt: "2026-01-01T00:00:00Z" }, { actorId: "user.b", roles: ["requester"], status: "active", displayName: "Bo", lastSignInAt: "2026-01-01T00:00:00Z" }];
    const calls = stubFetch({
      "GET /session": member(["admin"]), "GET /project": enabled, "GET /settings": settings, "GET /admin/members": { members: people }, "GET /admin/api-keys": { apiKeys: [] },
      "POST /admin/api-keys": { key: "aaok.acme.1.secret" }, "POST /admin/members/user.b/status": {},
    });
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Disable" }));
    await waitFor(() => expect(JSON.parse(String(calls.find((call) => call.key === "POST /admin/members/user.b/status")?.init?.body))).toEqual({ status: "disabled" }));
    fireEvent.change(screen.getByLabelText("Name of the new key"), { target: { value: "nightly" } });
    fireEvent.click(screen.getByRole("button", { name: /Create key/ }));
    expect(await screen.findByText("aaok.acme.1.secret")).toBeTruthy();
  });

  it("shows no administration to anyone else", async () => {
    window.location.hash = "#/settings";
    stubFetch({ "GET /session": member(["reviewer"]), "GET /project": enabled, "GET /settings": failure(503, "X", "down") });
    render(<App />);
    await screen.findByText("down");
    expect(screen.queryByText("API keys")).toBeNull();
  });
});
