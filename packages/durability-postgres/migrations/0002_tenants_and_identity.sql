-- Tenants, requesters, and hosted identity (ADR-052). Applied once by `aao-postgres migrate`.
-- Never edit an applied migration: its checksum is stored and verified. Add a new file instead.
--
-- Every key now starts with `tenant_id`, so two tenants can never collide or
-- reference each other, whatever a query does. Row-level security repeats the
-- same rule for reads and writes. It compares `app.current_tenant`, which AAO
-- sets per transaction. Without it, no row is visible.
--
-- Existing rows keep the tenant 'default', which only local mode uses.
-- A later migration that must read or change rows has to set
-- `app.current_tenant` itself, because the rules below also bind the owner.

ALTER TABLE aao.checkpoints DROP CONSTRAINT checkpoints_project_id_run_id_fkey;
ALTER TABLE aao.operations DROP CONSTRAINT operations_project_id_run_id_fkey;
ALTER TABLE aao.cancellations DROP CONSTRAINT cancellations_project_id_run_id_fkey;
ALTER TABLE aao.external_actions DROP CONSTRAINT external_actions_project_id_run_id_fkey;
ALTER TABLE aao.approvals DROP CONSTRAINT approvals_project_id_run_id_fkey;
ALTER TABLE aao.job_events DROP CONSTRAINT job_events_job_id_fkey;

ALTER TABLE aao.runs DROP CONSTRAINT runs_pkey, ADD PRIMARY KEY (tenant_id, project_id, run_id);
ALTER TABLE aao.checkpoints DROP CONSTRAINT checkpoints_pkey, ADD PRIMARY KEY (tenant_id, project_id, run_id, sequence),
  ADD FOREIGN KEY (tenant_id, project_id, run_id) REFERENCES aao.runs (tenant_id, project_id, run_id);
ALTER TABLE aao.operations DROP CONSTRAINT operations_pkey, ADD PRIMARY KEY (tenant_id, project_id, run_id, step, attempt),
  ADD FOREIGN KEY (tenant_id, project_id, run_id) REFERENCES aao.runs (tenant_id, project_id, run_id);
ALTER TABLE aao.cancellations DROP CONSTRAINT cancellations_pkey, ADD PRIMARY KEY (tenant_id, project_id, run_id),
  ADD FOREIGN KEY (tenant_id, project_id, run_id) REFERENCES aao.runs (tenant_id, project_id, run_id);
ALTER TABLE aao.external_actions DROP CONSTRAINT external_actions_pkey, ADD PRIMARY KEY (tenant_id, project_id, run_id, tool_execution_id),
  ADD FOREIGN KEY (tenant_id, project_id, run_id) REFERENCES aao.runs (tenant_id, project_id, run_id);
ALTER TABLE aao.approvals DROP CONSTRAINT approvals_pkey, ADD PRIMARY KEY (tenant_id, project_id, approval_id),
  ADD FOREIGN KEY (tenant_id, project_id, run_id) REFERENCES aao.runs (tenant_id, project_id, run_id);
ALTER TABLE aao.audit_events DROP CONSTRAINT audit_events_pkey, ADD PRIMARY KEY (tenant_id, project_id, stream_id, sequence),
  DROP CONSTRAINT audit_events_project_id_stream_id_event_id_key, ADD UNIQUE (tenant_id, project_id, stream_id, event_id);
ALTER TABLE aao.trace_events DROP CONSTRAINT trace_events_pkey, ADD PRIMARY KEY (tenant_id, project_id, run_id, sequence),
  DROP CONSTRAINT trace_events_project_id_run_id_event_id_key, ADD UNIQUE (tenant_id, project_id, run_id, event_id);
ALTER TABLE aao.jobs ADD UNIQUE (tenant_id, job_id);
ALTER TABLE aao.job_events ADD FOREIGN KEY (tenant_id, job_id) REFERENCES aao.jobs (tenant_id, job_id);
ALTER TABLE aao.remote_tokens DROP CONSTRAINT remote_tokens_pkey, ADD PRIMARY KEY (tenant_id, project_id, token_id);

DROP INDEX aao.approvals_by_run, aao.jobs_runnable, aao.jobs_by_run, aao.jobs_one_lease_per_run, aao.jobs_one_start_per_run, aao.job_events_by_job;
CREATE INDEX approvals_by_run ON aao.approvals (tenant_id, project_id, run_id);
CREATE INDEX jobs_runnable ON aao.jobs (tenant_id, project_id, available_at, job_id) WHERE state IN ('queued', 'leased');
CREATE INDEX jobs_by_run ON aao.jobs (tenant_id, project_id, run_id, job_id);
CREATE UNIQUE INDEX jobs_one_lease_per_run ON aao.jobs (tenant_id, project_id, run_id) WHERE state = 'leased';
CREATE UNIQUE INDEX jobs_one_start_per_run ON aao.jobs (tenant_id, project_id, run_id) WHERE kind = 'start';
CREATE INDEX job_events_by_job ON aao.job_events (tenant_id, job_id, job_event_id);

-- The human or key a Run belongs to. The contract records hold it too; a column can be checked and queried.
-- A checkpoint, and the workspace inside it, belongs to its Run through the foreign key.
ALTER TABLE aao.runs ADD COLUMN requester_id text;
UPDATE aao.runs SET requester_id = manifest -> 'requester' ->> 'id';
ALTER TABLE aao.approvals ADD COLUMN requester_id text;
UPDATE aao.approvals SET requester_id = approval -> 'requestedBy' ->> 'id';
ALTER TABLE aao.jobs ADD COLUMN requester_id text, ADD COLUMN requester_type text, ADD CHECK ((requester_id IS NULL) = (requester_type IS NULL));
UPDATE aao.jobs AS job SET requester_id = run.manifest -> 'requester' ->> 'id', requester_type = run.manifest -> 'requester' ->> 'type'
  FROM aao.runs AS run WHERE run.project_id = job.project_id AND run.run_id = job.run_id;

-- An Approval can be sent to several reviewers.
ALTER TABLE aao.remote_deliveries ADD COLUMN reviewer_id text;
UPDATE aao.remote_deliveries SET reviewer_id = delivery ->> 'reviewerId';
ALTER TABLE aao.remote_deliveries DROP CONSTRAINT remote_deliveries_pkey, ADD PRIMARY KEY (tenant_id, project_id, approval_id, reviewer_id);

CREATE TABLE aao.members (
  tenant_id       text NOT NULL,
  project_id      text NOT NULL,
  actor_id        text NOT NULL,
  roles           text[] NOT NULL CHECK (roles <@ ARRAY['viewer', 'requester', 'reviewer', 'admin'] AND cardinality(roles) > 0),
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  display_name    text,
  email           text,
  last_sign_in_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, project_id, actor_id)
);

-- Only a hash of the cookie's session ID is stored.
CREATE TABLE aao.sessions (
  tenant_id  text NOT NULL,
  project_id text NOT NULL,
  id_hash    text NOT NULL CHECK (id_hash ~ '^[a-f0-9]{64}$'),
  actor_id   text NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, project_id, id_hash),
  FOREIGN KEY (tenant_id, project_id, actor_id) REFERENCES aao.members (tenant_id, project_id, actor_id)
);

-- Only a hash of the secret is stored.
CREATE TABLE aao.api_keys (
  tenant_id   text NOT NULL,
  project_id  text NOT NULL,
  key_id      text NOT NULL,
  secret_hash text NOT NULL CHECK (secret_hash ~ '^[a-f0-9]{64}$'),
  name        text NOT NULL,
  role        text NOT NULL DEFAULT 'requester' CHECK (role = 'requester'),
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at  timestamptz,
  revoked_at  timestamptz,
  PRIMARY KEY (tenant_id, project_id, key_id),
  FOREIGN KEY (tenant_id, project_id, created_by) REFERENCES aao.members (tenant_id, project_id, actor_id)
);

-- Which Run a requester's own Idempotency-Key started.
CREATE TABLE aao.run_requests (
  tenant_id    text NOT NULL,
  project_id   text NOT NULL,
  requester_id text NOT NULL,
  key_hash     text NOT NULL,
  digest       text NOT NULL,
  run_id       text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, project_id, requester_id, key_hash)
);

-- Who changed members and keys. Run decisions are in `audit_events`.
CREATE TABLE aao.admin_events (
  admin_event_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id      text NOT NULL,
  project_id     text NOT NULL,
  type           text NOT NULL CHECK (type IN ('member.disabled', 'member.enabled', 'api_key.created', 'api_key.revoked')),
  actor_id       text NOT NULL,
  subject_id     text NOT NULL,
  occurred_at    timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX admin_events_by_tenant ON aao.admin_events (tenant_id, project_id, admin_event_id);
CREATE TRIGGER admin_events_append_only BEFORE UPDATE OR DELETE ON aao.admin_events FOR EACH ROW EXECUTE FUNCTION aao.refuse_change();

-- A sign-in before its tenant is known. It is the only table without a tenant, and it holds no customer data.
CREATE TABLE aao.login_attempts (
  project_id text NOT NULL,
  id_hash    text NOT NULL CHECK (id_hash ~ '^[a-f0-9]{64}$'),
  data       json NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (project_id, id_hash)
);

DO $$
DECLARE item text;
BEGIN
  FOR item IN SELECT table_name FROM information_schema.columns WHERE table_schema = 'aao' AND column_name = 'tenant_id' LOOP
    EXECUTE format('ALTER TABLE aao.%I ALTER COLUMN tenant_id DROP DEFAULT', item);
    EXECUTE format('ALTER TABLE aao.%I ADD CONSTRAINT %I CHECK (tenant_id ~ ''^[a-z][a-z0-9]*(-[a-z0-9]+)*$'')', item, item || '_tenant_name');
    EXECUTE format('ALTER TABLE aao.%I ENABLE ROW LEVEL SECURITY', item);
    EXECUTE format('ALTER TABLE aao.%I FORCE ROW LEVEL SECURITY', item);
    EXECUTE format('CREATE POLICY tenant_only ON aao.%I USING (tenant_id = current_setting(''app.current_tenant'', true)) WITH CHECK (tenant_id = current_setting(''app.current_tenant'', true))', item);
  END LOOP;
END $$;
