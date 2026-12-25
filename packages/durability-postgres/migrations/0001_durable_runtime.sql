-- AAO durable runtime (ADR-051). Applied once, in order, by `aao-postgres migrate`.
-- Never edit an applied migration: its checksum is stored and verified. Add a new file instead.
--
-- Contract records are stored as `json`, not `jsonb`, so the stored text is
-- exactly what AAO validated and hashed. The columns beside them exist for
-- keys, ordering, and locking. `project_id` scopes every query today.
-- `tenant_id` is a hook for Sprint 44 and isolates nothing yet.

CREATE TABLE aao.runs (
  project_id text NOT NULL,
  tenant_id  text NOT NULL DEFAULT 'default',
  run_id     text NOT NULL,
  manifest   json NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (project_id, run_id)
);

CREATE TABLE aao.checkpoints (
  project_id text NOT NULL,
  tenant_id  text NOT NULL DEFAULT 'default',
  run_id     text NOT NULL,
  sequence   integer NOT NULL CHECK (sequence >= 0),
  checkpoint json NOT NULL,
  stored_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (project_id, run_id, sequence),
  FOREIGN KEY (project_id, run_id) REFERENCES aao.runs (project_id, run_id)
);

CREATE TABLE aao.operations (
  project_id   text NOT NULL,
  tenant_id    text NOT NULL DEFAULT 'default',
  run_id       text NOT NULL,
  step         integer NOT NULL CHECK (step >= 1),
  attempt      integer NOT NULL CHECK (attempt >= 1),
  status       text NOT NULL CHECK (status IN ('STARTED', 'OUTCOME_RECORDED')),
  replay_count integer NOT NULL DEFAULT 0 CHECK (replay_count >= 0),
  operation    json NOT NULL,
  PRIMARY KEY (project_id, run_id, step, attempt),
  FOREIGN KEY (project_id, run_id) REFERENCES aao.runs (project_id, run_id)
);

CREATE TABLE aao.cancellations (
  project_id   text NOT NULL,
  tenant_id    text NOT NULL DEFAULT 'default',
  run_id       text NOT NULL,
  cancellation json NOT NULL,
  PRIMARY KEY (project_id, run_id),
  FOREIGN KEY (project_id, run_id) REFERENCES aao.runs (project_id, run_id)
);

-- The external execution ledger. `invocation_state = 'called'` is committed before the provider is called.
CREATE TABLE aao.external_actions (
  project_id        text NOT NULL,
  tenant_id         text NOT NULL DEFAULT 'default',
  run_id            text NOT NULL,
  tool_execution_id text NOT NULL,
  invocation_state  text NOT NULL,
  action            json NOT NULL,
  updated_at        timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (project_id, run_id, tool_execution_id),
  FOREIGN KEY (project_id, run_id) REFERENCES aao.runs (project_id, run_id)
);

-- The approval waitpoint, with the exact edited payload and its fingerprints inside `approval`.
CREATE TABLE aao.approvals (
  project_id  text NOT NULL,
  tenant_id   text NOT NULL DEFAULT 'default',
  approval_id text NOT NULL,
  run_id      text NOT NULL,
  status      text NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'expired', 'cancelled')),
  approval    json NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (project_id, approval_id),
  FOREIGN KEY (project_id, run_id) REFERENCES aao.runs (project_id, run_id)
);
CREATE INDEX approvals_by_run ON aao.approvals (project_id, run_id);

CREATE TABLE aao.audit_events (
  project_id text NOT NULL,
  tenant_id  text NOT NULL DEFAULT 'default',
  stream_id  text NOT NULL,
  sequence   integer NOT NULL CHECK (sequence >= 0),
  event_id   text NOT NULL,
  event      json NOT NULL,
  PRIMARY KEY (project_id, stream_id, sequence),
  UNIQUE (project_id, stream_id, event_id)
);

CREATE TABLE aao.trace_events (
  project_id text NOT NULL,
  tenant_id  text NOT NULL DEFAULT 'default',
  run_id     text NOT NULL,
  sequence   integer NOT NULL CHECK (sequence >= 0),
  event_id   text NOT NULL,
  event      json NOT NULL,
  PRIMARY KEY (project_id, run_id, sequence),
  UNIQUE (project_id, run_id, event_id)
);

CREATE TABLE aao.jobs (
  job_id                     bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  project_id                 text NOT NULL,
  tenant_id                  text NOT NULL DEFAULT 'default',
  run_id                     text NOT NULL,
  workflow_id                text NOT NULL,
  workflow_version           text NOT NULL,
  kind                       text NOT NULL CHECK (kind IN ('start', 'resume', 'retry')),
  payload                    json NOT NULL,
  state                      text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'leased', 'done', 'parked')),
  attempt                    integer NOT NULL DEFAULT 0,
  retry_count                integer NOT NULL DEFAULT 0,
  lease_epoch                bigint NOT NULL DEFAULT 0,
  worker_id                  text,
  lease_expires_at           timestamptz,
  reclaimed_from_worker_id   text,
  available_at               timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_error_code            text,
  created_at                 timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at                 timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((state = 'leased') = (lease_expires_at IS NOT NULL)),
  CHECK (state <> 'leased' OR worker_id IS NOT NULL)
);
CREATE INDEX jobs_runnable ON aao.jobs (project_id, available_at, job_id) WHERE state IN ('queued', 'leased');
CREATE INDEX jobs_by_run ON aao.jobs (project_id, run_id, job_id);
-- Two workers can never lease one Run, whatever a query does.
CREATE UNIQUE INDEX jobs_one_lease_per_run ON aao.jobs (project_id, run_id) WHERE state = 'leased';
-- A Run is started once.
CREATE UNIQUE INDEX jobs_one_start_per_run ON aao.jobs (project_id, run_id) WHERE kind = 'start';

-- Every claim, takeover, and settlement. Written in the same transaction as the job change.
CREATE TABLE aao.job_events (
  job_event_id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job_id                   bigint NOT NULL REFERENCES aao.jobs (job_id),
  project_id               text NOT NULL,
  tenant_id                text NOT NULL DEFAULT 'default',
  run_id                   text NOT NULL,
  type                     text NOT NULL CHECK (type IN ('enqueued', 'claimed', 'reclaimed', 'retry', 'released', 'done', 'parked')),
  worker_id                text,
  attempt                  integer NOT NULL,
  lease_epoch              bigint NOT NULL,
  reclaimed_from_worker_id text,
  code                     text,
  occurred_at              timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX job_events_by_job ON aao.job_events (job_id, job_event_id);

CREATE TABLE aao.remote_tokens (
  project_id text NOT NULL,
  tenant_id  text NOT NULL DEFAULT 'default',
  token_id   text NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (project_id, token_id)
);

CREATE TABLE aao.remote_deliveries (
  project_id  text NOT NULL,
  tenant_id   text NOT NULL DEFAULT 'default',
  approval_id text NOT NULL,
  delivery    json NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (project_id, approval_id)
);

-- Checkpoints and evidence are append-only, also for someone with a SQL prompt.
CREATE FUNCTION aao.refuse_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'aao.% is append-only', TG_TABLE_NAME;
END $$;
CREATE TRIGGER checkpoints_append_only BEFORE UPDATE OR DELETE ON aao.checkpoints FOR EACH ROW EXECUTE FUNCTION aao.refuse_change();
CREATE TRIGGER audit_append_only BEFORE UPDATE OR DELETE ON aao.audit_events FOR EACH ROW EXECUTE FUNCTION aao.refuse_change();
CREATE TRIGGER trace_append_only BEFORE UPDATE OR DELETE ON aao.trace_events FOR EACH ROW EXECUTE FUNCTION aao.refuse_change();
