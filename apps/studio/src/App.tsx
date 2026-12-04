import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  Activity, Boxes, ClipboardCheck, Gauge, LayoutDashboard, LogOut, Plug, RefreshCw, ScrollText, Settings, Shield,
} from "lucide-react";
import { api, StudioApiError, type StudioProject, type StudioSession } from "./api";
import { ApprovalsPage } from "./pages/ApprovalsPage";
import { AuditPage } from "./pages/AuditPage";
import { IntegrationsPage } from "./pages/IntegrationsPage";
import { OverviewPage } from "./pages/OverviewPage";
import { RunDetailPage } from "./pages/RunDetailPage";
import { RunsPage } from "./pages/RunsPage";
import { UnavailablePage } from "./pages/UnavailablePage";
import { WorkflowsPage } from "./pages/WorkflowsPage";

type Route =
  | { name: "overview" }
  | { name: "workflows"; id?: string }
  | { name: "runs"; id?: string }
  | { name: "approvals"; id?: string }
  | { name: "integrations" }
  | { name: "packs" }
  | { name: "evaluations" }
  | { name: "audit" }
  | { name: "settings" };

function parseRoute(hash: string): Route {
  const path = hash.replace(/^#\/?/, "");
  const [head, id] = path.split("/");
  if (head === "workflows") return { name: "workflows", id: id || undefined };
  if (head === "runs") return { name: "runs", id: id || undefined };
  if (head === "approvals") return { name: "approvals", id: id || undefined };
  if (head === "integrations") return { name: "integrations" };
  if (head === "packs") return { name: "packs" };
  if (head === "evaluations") return { name: "evaluations" };
  if (head === "audit") return { name: "audit" };
  if (head === "settings") return { name: "settings" };
  return { name: "overview" };
}

const NAV = [
  { href: "#/", name: "overview", label: "Overview", icon: LayoutDashboard, ready: true },
  { href: "#/workflows", name: "workflows", label: "Workflows", icon: Boxes, ready: true },
  { href: "#/runs", name: "runs", label: "Runs", icon: Activity, ready: true },
  { href: "#/approvals", name: "approvals", label: "Approvals", icon: ClipboardCheck, ready: true },
  { href: "#/integrations", name: "integrations", label: "Integrations", icon: Plug, ready: true },
  { href: "#/packs", name: "packs", label: "Capability Packs", icon: Gauge, ready: false },
  { href: "#/evaluations", name: "evaluations", label: "Evaluations", icon: Shield, ready: false },
  { href: "#/audit", name: "audit", label: "Audit", icon: ScrollText, ready: true },
  { href: "#/settings", name: "settings", label: "Settings", icon: Settings, ready: false },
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
          setAuthed(false);
          setSession(null);
          return;
        }
        setProjectError(error instanceof Error ? error.message : "Project unavailable");
      }
    } catch (error) {
      if (error instanceof StudioApiError && error.status === 401) {
        setAuthed(false);
        setSession(null);
        setControlError(null);
        return;
      }
      setControlError(error instanceof Error ? error.message : "Control plane unavailable");
    }
  }, []);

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

  const title = useMemo(() => {
    switch (route.name) {
      case "overview": return "Overview";
      case "workflows": return route.id ? "Workflow explorer" : "Workflows";
      case "runs": return route.id ? "Run inspector" : "Runs";
      case "approvals": return "Approvals";
      case "integrations": return "Integrations";
      case "packs": return "Capability Packs";
      case "evaluations": return "Evaluations";
      case "audit": return "Audit";
      case "settings": return "Settings";
    }
  }, [route]);

  if (controlError && authed !== true) {
    return (
      <div className="login">
        <div className="login-card">
          <h1>Studio unavailable</h1>
          <p>The local control plane did not accept this inspection request. This is not treated as a failed login.</p>
          <div className="error">{controlError}</div>
          <button className="btn" type="button" onClick={() => { setControlError(null); void loadSession(); }}>Retry</button>
        </div>
      </div>
    );
  }

  if (authed === false) {
    return (
      <div className="login">
        <div className="login-card">
          <div className="wordmark" style={{ padding: 0 }}>
            <div className="mark" aria-hidden="true"><span /><span /><span /><span /></div>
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

  if (authed === null) return <div className="loading">Connecting to the local control plane…</div>;

  return (
    <div className="app">
      <aside className="sidebar">
        <a className="wordmark" href="#/">
          <div className="mark" aria-hidden="true"><span /><span /><span /><span /></div>
          <div><strong>AAO</strong><small>STUDIO</small></div>
        </a>
        <nav className="nav" aria-label="Studio">
          {NAV.map((item) => {
            const Icon = item.icon;
            const active = route.name === item.name;
            if (!item.ready) {
              return (
                <a key={item.name} href={item.href} className={active ? "active deferred" : "deferred"}>
                  <Icon /> {item.label}
                </a>
              );
            }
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
            <span className="crumb">{session?.identity.id} · {session?.identity.authority}</span>
            <span className="banner"><strong>{project?.provenance.label}</strong></span>
          </div>
          <div className="topbar-actions">
            <span className={project && !projectError ? "dot" : "dot off"} title={projectError ? `Project unavailable: ${projectError}` : project ? "Project source attached" : "No project source"} />
            <span className="crumb">{project?.dataClass.replaceAll("_", " ")}</span>
            <button className="btn" type="button" onClick={() => setRefreshKey((value) => value + 1)}>
              <RefreshCw size={14} /> Refresh
            </button>
            <button className="btn" type="button" onClick={() => { void api.logout().finally(() => { setAuthed(false); setSession(null); }); }}>
              <LogOut size={14} /> Sign out
            </button>
          </div>
        </header>
        <main className="main">
          <div className="page-head">
            <div>
              <h1>{title}</h1>
              <p>{project?.operations.enabled ? "Canonical Framework execution through the trusted project host." : "Inspection session. Mutations require a host-attested requester or reviewer token."}</p>
            </div>
          </div>
          {projectError ? <div className="error">Project source unavailable: {projectError}</div> : null}
          {route.name === "overview" ? <OverviewPage key={refreshKey} /> : null}
          {route.name === "workflows" ? <WorkflowsPage key={refreshKey} selectedId={route.id} project={project} canExecute={session?.capabilities.execute === true} /> : null}
          {route.name === "runs" && !route.id ? <RunsPage key={refreshKey} /> : null}
          {route.name === "runs" && route.id ? <RunDetailPage key={refreshKey} runId={route.id} canExecute={session?.capabilities.execute === true} refreshKey={refreshKey} /> : null}
          {route.name === "approvals" ? <ApprovalsPage key={refreshKey} selectedId={route.id} canReview={session?.capabilities.resolveApprovals === true} /> : null}
          {route.name === "integrations" ? <IntegrationsPage key={refreshKey} /> : null}
          {route.name === "packs" ? <UnavailablePage title="Capability Packs" sprint="38" /> : null}
          {route.name === "evaluations" ? <UnavailablePage title="Evaluations" sprint="38" /> : null}
          {route.name === "audit" ? <AuditPage key={refreshKey} /> : null}
          {route.name === "settings" ? <UnavailablePage title="Settings" sprint="38" /> : null}
        </main>
      </div>
    </div>
  );
}
