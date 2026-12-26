-- Platform Governance Closed-Loop (Round 12):
--   1. Hold reassessments & release lifecycle (ADR 0026 P9)
--   2. SLA & single-admin deadlock escalations (ADR 0026 P3 / T06)
--   3. Versioned governance rubric & SLA policies
--   4. Zero-PII public transparency report snapshots

CREATE TABLE governance_hold_reassessments (
  id text PRIMARY KEY CHECK (length(id) = 36),
  hold_id text NOT NULL REFERENCES moderation_holds(id) ON DELETE RESTRICT,
  case_id text NOT NULL REFERENCES moderation_cases(id) ON DELETE RESTRICT,
  reviewer_id text NOT NULL CHECK (length(reviewer_id) BETWEEN 1 AND 300),
  outcome text NOT NULL CHECK (outcome IN ('renewed', 'released')),
  rationale text NOT NULL CHECK (length(rationale) BETWEEN 1 AND 2000),
  next_review_at bigint,
  idempotency_key_hash text NOT NULL CHECK (length(idempotency_key_hash) = 64),
  request_hash text NOT NULL CHECK (length(request_hash) = 64),
  created_at bigint NOT NULL,
  UNIQUE (reviewer_id, idempotency_key_hash),
  CHECK ((outcome = 'renewed') = (next_review_at IS NOT NULL))
);
CREATE INDEX governance_hold_reassessments_hold_idx
  ON governance_hold_reassessments (hold_id, created_at DESC, id);
CREATE INDEX governance_hold_reassessments_case_idx
  ON governance_hold_reassessments (case_id, created_at DESC, id);

CREATE TABLE governance_escalations (
  id text PRIMARY KEY CHECK (length(id) = 36),
  case_id text REFERENCES moderation_cases(id) ON DELETE SET NULL,
  hold_id text REFERENCES moderation_holds(id) ON DELETE SET NULL,
  appeal_id text REFERENCES moderation_appeals(id) ON DELETE SET NULL,
  kind text NOT NULL CHECK (kind IN (
    'case_sla_warning',
    'case_180d_overdue',
    'appeal_no_independent_reviewer',
    'hold_reassessment_due'
  )),
  severity text NOT NULL CHECK (severity IN ('warning', 'critical')),
  status text NOT NULL CHECK (status IN ('open', 'acknowledged', 'resolved')),
  dedupe_key text NOT NULL CHECK (length(dedupe_key) BETWEEN 1 AND 200),
  summary text NOT NULL CHECK (length(summary) BETWEEN 1 AND 1000),
  acknowledged_by text CHECK (acknowledged_by IS NULL OR length(acknowledged_by) BETWEEN 1 AND 300),
  acknowledged_at bigint,
  resolved_by text CHECK (resolved_by IS NULL OR length(resolved_by) BETWEEN 1 AND 300),
  resolved_at bigint,
  resolution_note text CHECK (resolution_note IS NULL OR length(resolution_note) <= 2000),
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL,
  CHECK ((status = 'resolved') = (resolved_at IS NOT NULL))
);
CREATE UNIQUE INDEX governance_escalations_active_dedupe_idx
  ON governance_escalations (dedupe_key) WHERE status IN ('open', 'acknowledged');
CREATE INDEX governance_escalations_status_idx
  ON governance_escalations (status, severity, created_at DESC, id);

CREATE TABLE governance_policies (
  id text PRIMARY KEY CHECK (length(id) = 36),
  version integer NOT NULL UNIQUE CHECK (version >= 1),
  hold_reassessment_interval_days integer NOT NULL CHECK (hold_reassessment_interval_days BETWEEN 7 AND 180),
  case_sla_warning_days integer NOT NULL CHECK (case_sla_warning_days BETWEEN 1 AND 90),
  case_escalation_days integer NOT NULL CHECK (case_escalation_days BETWEEN 14 AND 365),
  appeal_window_days integer NOT NULL CHECK (appeal_window_days BETWEEN 7 AND 90),
  evidence_retention_days integer NOT NULL CHECK (evidence_retention_days BETWEEN 30 AND 365),
  audit_retention_days integer NOT NULL CHECK (audit_retention_days BETWEEN 90 AND 1825),
  rubric_summary text NOT NULL CHECK (length(rubric_summary) BETWEEN 1 AND 4000),
  bright_lines_json text NOT NULL CHECK (length(bright_lines_json) BETWEEN 2 AND 16000),
  updated_by text NOT NULL CHECK (length(updated_by) BETWEEN 1 AND 300),
  created_at bigint NOT NULL
);
CREATE INDEX governance_policies_version_idx
  ON governance_policies (version DESC);

CREATE TABLE governance_transparency_snapshots (
  id text PRIMARY KEY CHECK (length(id) = 36),
  period_label text NOT NULL UNIQUE CHECK (length(period_label) BETWEEN 1 AND 64),
  period_start bigint NOT NULL,
  period_end bigint NOT NULL,
  metrics_json text NOT NULL CHECK (length(metrics_json) BETWEEN 2 AND 32000),
  published_by text NOT NULL CHECK (length(published_by) BETWEEN 1 AND 300),
  created_at bigint NOT NULL,
  CHECK (period_end >= period_start)
);
CREATE INDEX governance_transparency_snapshots_period_idx
  ON governance_transparency_snapshots (period_end DESC, created_at DESC);
