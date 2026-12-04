import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  Activity, Boxes, ClipboardCheck, Gauge, LayoutDashboard, LogOut, Plug, RefreshCw, ScrollText, Settings, Shield,
} from "lucide-react";
import { api, StudioApiError, type StudioProject } from "./api";
import { ApprovalsPage } from "./pages/ApprovalsPage";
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
  | { name: "approvals" }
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
  if (head === "approvals") return { name: "approvals" };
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
  { href: "#/audit", name: "audit", label: "Audit", icon: ScrollText, ready: false },
  { href: "#/settings", name: "settings", label: "Settings", icon: Settings, ready: false },
] as const;

export function App() {
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.hash));
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [token, setToken] = useState("");
  const [loginError, setLoginError] = useState<string | null>(null);
  const [project, setProject] = useState<StudioProject | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onHash = () => setRoute(parseRoute(window.location.hash));
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const loadSession = useCallback(async () => {
    try {
      await api.session();
      setAuthed(true);
      setProject(await api.project());
    } catch (error) {
      if (error instanceof StudioApiError && error.status === 401) setAuthed(false);
      else setAuthed(false);
    }
  }, []);

  useEffect(() => { void loadSession(); }, [loadSession, refreshKey]);

  const login = async (event: FormEvent) => {
    event.preventDefault();
    setLoginError(null);
    try {
      await api.login(token.trim());
      setToken("");
      setAuthed(true);
      setProject(await api.project());
    } catch (error) {
      setLoginError(error instanceof Error ? error.message : "Authentication failed");
    }
  };

  const title = useMemo(() => {
    switch (route.name) {
      case "overview": return "Overview";
      case "workflows": return route.id ? "Workflow" : "Workflows";
      case "runs": return route.id ? "Run" : "Runs";
      case "approvals": return "Approvals";
      case "integrations": return "Integrations";
      case "packs": return "Capability Packs";
      case "evaluations": return "Evaluations";
      case "audit": return "Audit";
      case "settings": return "Settings";
    }
  }, [route]);

  if (authed === false) {
    return (
      <div className="login">
        <div className="login-card">
          <div className="wordmark" style={{ padding: 0 }}>
            <div className="mark" aria-hidden="true"><span /><span /><span /><span /></div>
            <div><strong>AAO</strong><small>STUDIO</small></div>
          </div>
          <h1>Local operator sign-in</h1>
          <p>Paste the operator token printed by this Studio process. The token is not stored in the browser.</p>
          <form onSubmit={login}>
            <label>
              Operator token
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
            <span className="crumb">{project?.projectId}</span>
            <span className="banner"><strong>{project?.provenance.label}</strong></span>
          </div>
          <div className="topbar-actions">
            <span className="dot" title="Loopback connected" />
            <span className="crumb">{project?.dataClass.replaceAll("_", " ")}</span>
            <button className="btn" type="button" onClick={() => { setBusy(true); setRefreshKey((value) => value + 1); setBusy(false); }}>
              <RefreshCw size={14} /> {busy ? "Refreshing" : "Refresh"}
            </button>
            <button className="btn" type="button" onClick={() => { void api.logout().finally(() => setAuthed(false)); }}>
              <LogOut size={14} /> Sign out
            </button>
          </div>
        </header>
        <main className="main">
          <div className="page-head">
            <div>
              <h1>{title}</h1>
              <p>Read-only inspection. Execution and Approvals stay on the CLI.</p>
            </div>
          </div>
          {route.name === "overview" ? <OverviewPage key={refreshKey} /> : null}
          {route.name === "workflows" ? <WorkflowsPage key={refreshKey} selectedId={route.id} /> : null}
          {route.name === "runs" && !route.id ? <RunsPage key={refreshKey} /> : null}
          {route.name === "runs" && route.id ? <RunDetailPage key={refreshKey} runId={route.id} /> : null}
          {route.name === "approvals" ? <ApprovalsPage key={refreshKey} /> : null}
          {route.name === "integrations" ? <IntegrationsPage key={refreshKey} /> : null}
          {route.name === "packs" ? <UnavailablePage title="Capability Packs" sprint="38" /> : null}
          {route.name === "evaluations" ? <UnavailablePage title="Evaluations" sprint="38" /> : null}
          {route.name === "audit" ? <UnavailablePage title="Audit" sprint="37" /> : null}
          {route.name === "settings" ? <UnavailablePage title="Settings" sprint="38" /> : null}
        </main>
      </div>
    </div>
  );
}
