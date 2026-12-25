import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, type StudioApiKey, type StudioMember } from "./api";

const KEY_DAYS = 90;
const day = (value: string | undefined) => value?.slice(0, 10) ?? "—";

/** Members and API keys of the admin's own tenant. The server checks the role again for every call. */
export function AdminPanel({ ownId }: { ownId: string }) {
  const [members, setMembers] = useState<StudioMember[]>([]);
  const [keys, setKeys] = useState<StudioApiKey[]>([]);
  const [name, setName] = useState("");
  const [created, setCreated] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [people, stored] = await Promise.all([api.members(), api.apiKeys()]);
      setMembers(people.members);
      setKeys(stored.apiKeys);
    } catch (err) {
      setMembers([]);
      setKeys([]);
      setError(err instanceof Error ? err.message : "Members and keys are not available.");
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const act = async (change: () => Promise<unknown>) => {
    setError(null);
    try { await change(); } catch (err) { setError(err instanceof Error ? err.message : "The change failed."); }
    await load();
  };
  const create = (event: FormEvent) => {
    event.preventDefault();
    void act(async () => { setCreated((await api.createApiKey(name.trim(), KEY_DAYS)).key); setName(""); });
  };

  return (
    <section aria-label="Tenant administration">
      <h3>Members</h3>
      <table className="data">
        <thead><tr><th>Member</th><th>Roles</th><th>Last sign-in</th><th>Access</th></tr></thead>
        <tbody>
          {members.map((item) => (
            <tr key={item.actorId}>
              <td title={item.actorId}>{item.displayName ?? item.email ?? item.actorId}</td>
              <td>{item.roles.join(", ")}</td>
              <td>{day(item.lastSignInAt)}</td>
              <td>{item.actorId === ownId ? "You" : (
                <button className="btn" type="button" onClick={() => void act(() => api.setMemberStatus(item.actorId, item.status === "active" ? "disabled" : "active"))}>{item.status === "active" ? "Disable" : "Enable"}</button>
              )}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <h3>API keys</h3>
      <p className="hint">A key can start Runs and read the Runs it started. It can never approve, and neither can you approve a Run that your key started.</p>
      <table className="data">
        <thead><tr><th>Name</th><th>Key</th><th>Expires</th><th>Access</th></tr></thead>
        <tbody>
          {keys.map((item) => (
            <tr key={item.keyId}>
              <td>{item.name}</td>
              <td className="mono">{item.prefix}…</td>
              <td>{day(item.expiresAt)}</td>
              <td>{item.revokedAt ? "Revoked" : <button className="btn" type="button" onClick={() => void act(() => api.revokeApiKey(item.keyId))}>Revoke</button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <form className="row-actions" onSubmit={create}>
        <input className="input" aria-label="Name of the new key" maxLength={100} value={name} onChange={(event) => setName(event.target.value)} />
        <button className="btn" type="submit" disabled={!name.trim()}>Create key for {KEY_DAYS} days</button>
      </form>
      {created ? <div className="banner">Copy this key now. It is not shown again.<br /><code className="mono">{created}</code></div> : null}
      {error ? <div className="error">{error}</div> : null}
    </section>
  );
}
