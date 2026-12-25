import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  Activity, Boxes, ClipboardCheck, Gauge, LayoutDashboard, LogOut, Plug, RefreshCw, ScrollText, Settings, Shield,
} from "lucide-react";
import { api, onSessionEnded, StudioApiError, type StudioProject, type StudioSession } from "./api";
import { ApprovalsPage } from "./pages/ApprovalsPage";
import { AuditPage } from "./pages/AuditPage";
import { EvaluationsPage } from "./pages/EvaluationsPage";
import { IntegrationsPage } from "./pages/IntegrationsPage";
import { OverviewPage } from "./pages/OverviewPage";
import { PacksPage } from "./pages/PacksPage";
import { RunDetailPage } from "./pages/RunDetailPage";
import { RunsPage } from "./pages/RunsPage";
import { SettingsPage } from "./pages/SettingsPage";
import { WorkflowsPage } from "./pages/WorkflowsPage";

type Route =
  | { name: "overview" }
  | { name: "workflows"; id?: string }
  | { name: "runs"; id?: string }
  | { name: "approvals"; id?: string }
  | { name: "integrations"; id?: string }
  | { name: "packs"; id?: string; companyId?: string }
  | { name: "evaluations"; id?: string; caseId?: string }
  | { name: "audit" }
  | { name: "settings" };

/** Identifiers arrive percent-encoded, also from redirected Control Center links. A malformed one is kept as typed. */
function segment(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function parseRoute(hash: string): Route {
  const [head, ...rest] = hash.replace(/^#\/?/, "").split("/");
  const [id, extra] = rest.map(segment);
  if (head === "workflows") return { name: "workflows", id };
  if (head === "runs") return { name: "runs", id };
  if (head === "approvals") return { name: "approvals", id };
  if (head === "integrations") return { name: "integrations", id };
  if (head === "packs") return { name: "packs", id, companyId: extra };
  if (head === "evaluations") return { name: "evaluations", id, caseId: extra };
  if (head === "audit") return { name: "audit" };
  if (head === "settings") return { name: "settings" };
  return { name: "overview" };
}

const NAV = [
  { href: "#/", name: "overview", label: "Overview", icon: LayoutDashboard },
  { href: "#/workflows", name: "workflows", label: "Workflows", icon: Boxes },
  { href: "#/runs", name: "runs", label: "Runs", icon: Activity },
  { href: "#/approvals", name: "approvals", label: "Approvals", icon: ClipboardCheck },
  { href: "#/integrations", name: "integrations", label: "Integrations", icon: Plug },
  { href: "#/packs", name: "packs", label: "Capability Packs", icon: Gauge },
  { href: "#/evaluations", name: "evaluations", label: "Evaluations", icon: Shield },
  { href: "#/audit", name: "audit", label: "Audit", icon: ScrollText },
  { href: "#/settings", name: "settings", label: "Settings", icon: Settings },
] as const;

export function App() {
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.hash));
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [session, setSession] = useState<StudioSession | null>(null);
  const [token, setToken] = useState("");
  const [loginError, setLoginError] = useState<string | null>(null);
  const [project, setProject] = useState<StudioProject | null>(null);
  const [projectError, setProjectError] = useState<string | null>(null);
  const [controlError, setControlError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [hosted, setHosted] = useState(false);

  const forget = useCallback((error?: unknown) => {
    // Everything on screen came from the old session, so it goes with it.
    if (error instanceof StudioApiError) setHosted(error.code === "AUTH_REQUIRED");
    setAuthed(false);
    setSession(null);
    setProject(null);
    setProjectError(null);
    setControlError(null);
  }, []);
  useEffect(() => {
    // A refused local token is not the end of a session. It has its own message.
    onSessionEnded((error) => { if (error.code === "AUTH_REQUIRED") forget(error); });
    return () => onSessionEnded(undefined);
  }, [forget]);

  useEffect(() => {
    const onHash = () => setRoute(parseRoute(window.location.hash));
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const loadSession = useCallback(async () => {
    try {
      const next = await api.session();
      setSession(next);
      setAuthed(true);
      setControlError(null);
      try {
        setProject(await api.project());
        setProjectError(null);
      } catch (error) {
        if (error instanceof StudioApiError && error.status === 401) {
          forget(error);
          return;
        }
        if (error instanceof StudioApiError && error.status === 403) setProject(null);
        setProjectError(error instanceof Error ? error.message : "Project unavailable");
      }
    } catch (error) {
      if (error instanceof StudioApiError && error.status === 401) {
        forget(error);
        return;
      }
      if (error instanceof StudioApiError && error.status === 403) {
        setAuthed(null);
        setSession(null);
        setProject(null);
      }
      setControlError(error instanceof Error ? error.message : "Control plane unavailable");
    }
  }, [forget]);

  useEffect(() => { void loadSession(); }, [loadSession, refreshKey]);

  const login = async (event: FormEvent) => {
    event.preventDefault();
    setLoginError(null);
    try {
      const next = await api.login(token.trim());
      setToken("");
      setSession(next);
      setAuthed(true);
      setProject(await api.project());
    } catch (error) {
      setLoginError(error instanceof Error ? error.message : "Authentication failed");
    }
  };

  const signOut = async () => {
    if (session?.boundHost !== "hosted-oidc") {
      await api.logout().catch(() => undefined);
      forget();
      return;
    }
    try {
      await api.signOut();
      setHosted(true);
      forget();
    } catch (error) {
      if (error instanceof StudioApiError && error.status === 401) return;
      // The cookie may still be valid, so do not claim that the person is signed out.
      setProjectError("Sign out failed. You are still signed in. Try again.");
    }
  };

  const title = useMemo(() => {
    switch (route.name) {
      case "overview": return "Overview";
      case "workflows": return route.id ? "Workflow explorer" : "Workflows";
      case "runs": return route.id ? "Run inspector" : "Runs";
      case "approvals": return "Approvals";
      case "integrations": return "Integration Hub";
      case "packs": return "Capability Library";
      case "evaluations": return "Evaluation Lab";
      case "audit": return "Audit";
      case "settings": return "Project";
    }
  }, [route]);

  if (controlError && authed !== true) {
    return (
      <div className="login">
        <div className="login-card">
          <h1>Studio unavailable</h1>
          <p>The control plane did not accept this inspection request. This is not treated as a failed login.</p>
          <div className="error">{controlError}</div>
          <button className="btn" type="button" onClick={() => { setControlError(null); void loadSession(); }}>Retry</button>
        </div>
      </div>
    );
  }

  if (authed === false && hosted) {
    return (
      <div className="login">
        <div className="login-card">
          <div className="wordmark" style={{ padding: 0 }}>
            <img className="mark-icon" src={`${import.meta.env.BASE_URL}aao-icon.png`} alt="" aria-hidden="true" />
            <div><strong>AAO</strong><small>STUDIO</small></div>
          </div>
          <h1>Sign in</h1>
          <p>Use your organization account. Your organization decides your tenant and roles.</p>
          <a className="btn btn-primary" href={`/auth/login?returnTo=${encodeURIComponent(`/studio${window.location.hash}`)}`}>Sign in</a>
        </div>
      </div>
    );
  }

  if (authed === false) {
    return (
      <div className="login">
        <div className="login-card">
          <div className="wordmark" style={{ padding: 0 }}>
            <img className="mark-icon" src={`${import.meta.env.BASE_URL}aao-icon.png`} alt="" aria-hidden="true" />
            <div><strong>AAO</strong><small>STUDIO</small></div>
          </div>
          <h1>Local operator sign-in</h1>
          <p>Paste a process-issued viewer, requester, or reviewer token. Login does not grant mutation authority by itself.</p>
          <form onSubmit={login}>
            <label>
              Host-issued token
              <input className="input" type="password" autoComplete="off" value={token} onChange={(event) => setToken(event.target.value)} />
            </label>
            {loginError ? <div className="error">{loginError}</div> : null}
            <button className="btn btn-primary" type="submit">Open Studio</button>
          </form>
        </div>
      </div>
    );
  }

  if (authed === null) return <div className="loading">Connecting to the control plane…</div>;

  return (
    <div className="app">
      <aside className="sidebar">
        <a className="wordmark" href="#/">
          <img className="mark-icon" src={`${import.meta.env.BASE_URL}aao-icon.png`} alt="" aria-hidden="true" />
          <div><strong>AAO</strong><small>STUDIO</small></div>
        </a>
        <nav className="nav" aria-label="Studio">
          {NAV.map((item) => {
            const Icon = item.icon;
            const active = route.name === item.name;
            return (
              <a key={item.name} href={item.href} className={active ? "active" : undefined} aria-current={active ? "page" : undefined}>
                <Icon /> {item.label}
              </a>
            );
          })}
        </nav>
      </aside>
      <div className="shell">
        <header className="topbar">
          <div className="topbar-meta">
            <span className="workspace">{project?.name ?? "AAO"}</span>
            {session?.member ? (
              <>
                <span className="crumb" title={session.identity.id}>{session.member.displayName ?? session.identity.id}</span>
                <span className="crumb">Tenant: {session.member.tenant.name}</span>
                {session.member.roles.map((role) => <span className="badge badge-neutral" key={role}>{role}</span>)}
              </>
            ) : <span className="crumb">{session?.identity.id} · {session?.identity.authority}</span>}
            <span className="banner"><strong>{project?.provenance.label}</strong></span>
          </div>
          <div className="topbar-actions">
            <span className={project && !projectError ? "dot" : "dot off"} title={projectError ? `Project unavailable: ${projectError}` : project ? "Project source attached" : "No project source"} />
            <span className="crumb">{project?.dataClass.replaceAll("_", " ")}</span>
            <button className="btn" type="button" onClick={() => setRefreshKey((value) => value + 1)}>
              <RefreshCw size={14} /> Refresh
            </button>
            {session?.boundHost === "hosted-demo" ? <span className="crumb">Public demo · read only</span> : (
              <button className="btn" type="button" onClick={() => void signOut()}>
                <LogOut size={14} /> Sign out
              </button>
            )}
          </div>
        </header>
        <main className="main">
          <div className="page-head">
            <div>
              <h1>{title}</h1>
              {route.name === "overview" ? (
                <p>{session?.boundHost === "hosted-demo" ? "Explore synthetic workflow, execution and governance evidence. This hosted demonstration cannot execute or approve operations." : project?.operations.enabled ? session?.member ? "Workers run each Workflow for the person who started it." : "Canonical Framework execution through the trusted project host." : "Inspection session. Mutations require a host-attested requester or reviewer token."}</p>
              ) : null}
            </div>
          </div>
          {projectError ? <div className="error">Project source unavailable: {projectError}</div> : null}
          {route.name === "overview" ? <OverviewPage key={refreshKey} /> : null}
          {route.name === "workflows" ? <WorkflowsPage key={refreshKey} selectedId={route.id} project={project} hosted={Boolean(session?.member)} canExecute={session?.capabilities.execute === true} /> : null}
          {route.name === "runs" && !route.id ? <RunsPage key={refreshKey} /> : null}
          {route.name === "runs" && route.id ? <RunDetailPage key={refreshKey} runId={route.id} canExecute={session?.capabilities.execute === true} ownerOnly={session?.member ? session.identity.id : undefined} refreshKey={refreshKey} /> : null}
          {route.name === "approvals" ? <ApprovalsPage key={refreshKey} selectedId={route.id} canExecute={session?.capabilities.execute === true} canReview={session?.capabilities.resolveApprovals === true} sessionId={session?.identity.id} hosted={Boolean(session?.member)} /> : null}
          {route.name === "integrations" ? <IntegrationsPage key={refreshKey} selectedId={route.id} /> : null}
          {route.name === "packs" ? <PacksPage key={refreshKey} selectedId={route.id} companyId={route.companyId} /> : null}
          {route.name === "evaluations" ? <EvaluationsPage key={refreshKey} selectedId={route.id} caseId={route.caseId} canExecute={session?.capabilities.execute === true && !session.member} /> : null}
          {route.name === "audit" ? <AuditPage key={refreshKey} /> : null}
          {route.name === "settings" ? <SettingsPage key={refreshKey} session={session} /> : null}
        </main>
      </div>
    </div>
  );
}
