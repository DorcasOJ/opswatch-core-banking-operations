-- Core Banking Operations & Transaction Monitoring: PostgreSQL 14+
-- Money is stored in kobo (integer) to avoid rounding errors.
DROP TABLE IF EXISTS audit_log, alerts, health_samples, reversals, recon_exceptions,
  provider_records, api_calls, txn_events, transactions CASCADE;

CREATE TABLE transactions (
  id               text PRIMARY KEY,
  reference        text NOT NULL UNIQUE,
  account_ref      text NOT NULL,                       -- masked, never a full account number
  amount_kobo      bigint NOT NULL CHECK (amount_kobo > 0),
  type             text NOT NULL CHECK (type IN ('NIP_TRANSFER','ATM_ON_US','ATM_NOT_ON_US','CARD_PURCHASE','BILL_PAYMENT','AIRTIME')),
  status           text NOT NULL CHECK (status IN ('SUCCESSFUL','PENDING','FAILED')),
  customer_debited boolean NOT NULL,
  reversal_status  text NOT NULL CHECK (reversal_status IN ('NOT_REQUIRED','REQUIRED','AWAITING_APPROVAL','COMPLETED')),
  provider         text NOT NULL,
  failure_code     text,
  failure_reason   text,
  created_at       timestamptz NOT NULL,
  updated_at       timestamptz NOT NULL
);
CREATE INDEX transactions_created_idx ON transactions (created_at DESC);
CREATE INDEX transactions_status_idx  ON transactions (status, created_at DESC);

CREATE TABLE txn_events (
  id             text PRIMARY KEY,
  transaction_id text NOT NULL REFERENCES transactions(id),
  at             timestamptz NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('STATUS','API','ERROR','REVERSAL','NOTE')),
  from_status    text,
  to_status      text,
  message        text NOT NULL,
  actor          text NOT NULL
);
CREATE INDEX txn_events_txn_idx ON txn_events (transaction_id, at);

CREATE TABLE api_calls (
  id             text PRIMARY KEY,
  transaction_id text REFERENCES transactions(id),
  service        text NOT NULL,
  method         text NOT NULL,
  endpoint       text NOT NULL,
  http_status    integer,
  response_code  text,
  latency_ms     integer NOT NULL,
  at             timestamptz NOT NULL,
  response_body  jsonb,                                 -- store masked payloads only
  error          text
);
CREATE INDEX api_calls_txn_idx ON api_calls (transaction_id);
CREATE INDEX api_calls_at_idx  ON api_calls (at DESC);

-- The provider's view. No foreign key: a provider may report something we never recorded.
CREATE TABLE provider_records (
  id           text PRIMARY KEY,
  reference    text NOT NULL UNIQUE,
  provider     text NOT NULL,
  provider_ref text NOT NULL,
  status       text NOT NULL CHECK (status IN ('SUCCESSFUL','PENDING','FAILED')),
  amount_kobo  bigint NOT NULL,
  received_at  timestamptz NOT NULL
);

CREATE TABLE recon_exceptions (
  id                    text PRIMARY KEY,
  reference             text NOT NULL,
  type                  text NOT NULL CHECK (type IN ('STATUS_MISMATCH','AMOUNT_MISMATCH','MISSING_AT_PROVIDER','MISSING_INTERNALLY')),
  state                 text NOT NULL CHECK (state IN ('OPEN','AWAITING_APPROVAL','ESCALATED','RESOLVED')),
  internal_status       text,
  provider_status       text,
  internal_amount_kobo  bigint,
  provider_amount_kobo  bigint,
  proposed_resolution   text CHECK (proposed_resolution IN ('ACCEPT_PROVIDER_STATUS','ESCALATE_TO_PROVIDER','CLOSE_WITH_NOTE')),
  proposal_note         text,
  proposed_by           text,
  decided_by            text,
  created_at            timestamptz NOT NULL,
  resolved_at           timestamptz,
  CHECK (decided_by IS NULL OR decided_by = 'system' OR decided_by IS DISTINCT FROM proposed_by)
);
-- At most one unresolved exception per reference.
CREATE UNIQUE INDEX recon_one_open_idx ON recon_exceptions (reference) WHERE state <> 'RESOLVED';

CREATE TABLE reversals (
  id             text PRIMARY KEY,
  transaction_id text NOT NULL REFERENCES transactions(id),
  state          text NOT NULL CHECK (state IN ('AWAITING_APPROVAL','COMPLETED','REJECTED')),
  reason         text NOT NULL,
  requested_by   text NOT NULL,
  requested_at   timestamptz NOT NULL,
  decided_by     text,
  decided_at     timestamptz,
  -- Four-eyes rule, enforced by the database as well as the service.
  CHECK (decided_by IS NULL OR decided_by = 'system' OR decided_by <> requested_by)
);
-- A transaction can never have two live reversals: no double refunds.
CREATE UNIQUE INDEX reversals_one_live_idx ON reversals (transaction_id) WHERE state <> 'REJECTED';

CREATE TABLE health_samples (
  id       text PRIMARY KEY,
  service  text NOT NULL,
  at       timestamptz NOT NULL,
  requests integer NOT NULL,
  errors   integer NOT NULL CHECK (errors <= requests),
  p95_ms   integer NOT NULL,
  up       boolean NOT NULL
);
CREATE INDEX health_samples_idx ON health_samples (at, service);

CREATE TABLE alerts (
  id              text PRIMARY KEY,
  type            text NOT NULL CHECK (type IN ('UNREVERSED_FAILURE','FAILURE_SPIKE','DELAYED_TRANSACTION','RECON_MISMATCH','API_FAILURE')),
  severity        text NOT NULL CHECK (severity IN ('CRITICAL','WARNING')),
  dedupe_key      text NOT NULL,
  entity_id       text NOT NULL,
  message         text NOT NULL,
  state           text NOT NULL CHECK (state IN ('OPEN','ACKNOWLEDGED','RESOLVED')),
  created_at      timestamptz NOT NULL,
  acknowledged_by text,
  acknowledged_at timestamptz,
  resolved_at     timestamptz,
  notified_at     timestamptz
);
CREATE UNIQUE INDEX alerts_one_active_idx ON alerts (dedupe_key) WHERE state <> 'RESOLVED';

CREATE TABLE audit_log (
  id          text PRIMARY KEY,
  at          timestamptz NOT NULL,
  actor_id    text NOT NULL,
  actor_role  text NOT NULL,
  action      text NOT NULL,
  entity_type text NOT NULL,
  entity_id   text NOT NULL,
  before      jsonb,
  after       jsonb,
  reason      text
);
CREATE INDEX audit_log_at_idx     ON audit_log (at DESC);
CREATE INDEX audit_log_entity_idx ON audit_log (entity_id, at DESC);

-- The audit log is append-only. In production, also revoke these rights from the application role.
CREATE OR REPLACE FUNCTION audit_log_is_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only';
END $$;
CREATE TRIGGER audit_log_no_change BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_is_append_only();
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION audit_log_is_append_only();
