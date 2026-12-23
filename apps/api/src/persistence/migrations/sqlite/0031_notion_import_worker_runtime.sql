-- Durable Notion import worker runtime metadata: bounded retries, backoff,
-- lease recovery tracking, and dead-letter queue support.
CREATE TABLE notion_import_jobs_next (
  id TEXT PRIMARY KEY CHECK (length(id) = 36),
  owner_id TEXT NOT NULL CHECK (length(owner_id) BETWEEN 1 AND 200),
  request_key_hash TEXT NOT NULL CHECK (length(request_key_hash) = 64),
  fingerprint TEXT NOT NULL CHECK (length(fingerprint) = 64),
  state TEXT NOT NULL CHECK (state IN ('queued', 'running', 'succeeded', 'failed', 'cancelled', 'interrupted', 'expired', 'dead_letter')),
  total INTEGER NOT NULL CHECK (total BETWEEN 0 AND 200),
  completed INTEGER NOT NULL DEFAULT 0 CHECK (completed BETWEEN 0 AND total),
  payload TEXT,
  stored_bytes INTEGER NOT NULL CHECK (stored_bytes BETWEEN 0 AND 12582912),
  report TEXT CHECK (report IS NULL OR (json_valid(report) AND length(CAST(report AS BLOB)) <= 131072)),
  lease_token TEXT,
  lease_expires_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  retain_until INTEGER NOT NULL,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  max_attempts INTEGER NOT NULL DEFAULT 1 CHECK (max_attempts BETWEEN 1 AND 10),
  next_attempt_at INTEGER NOT NULL DEFAULT 0 CHECK (next_attempt_at >= 0),
  recovered_count INTEGER NOT NULL DEFAULT 0 CHECK (recovered_count >= 0),
  last_error_code TEXT CHECK (last_error_code IS NULL OR length(last_error_code) <= 64),
  dead_lettered_at INTEGER,
  UNIQUE (owner_id, request_key_hash),
  CHECK (
    (state IN ('queued', 'running') AND payload IS NOT NULL AND stored_bytes = length(CAST(payload AS BLOB)))
    OR (state = 'dead_letter' AND ((payload IS NOT NULL AND stored_bytes = length(CAST(payload AS BLOB))) OR (payload IS NULL AND stored_bytes = 0)))
    OR (state NOT IN ('queued', 'running', 'dead_letter') AND payload IS NULL AND stored_bytes = 0)
  ),
  CHECK ((state = 'running' AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)
    OR (state <> 'running' AND lease_token IS NULL AND lease_expires_at IS NULL)),
  CHECK (state <> 'succeeded' OR completed = total)
);

INSERT INTO notion_import_jobs_next (
  id, owner_id, request_key_hash, fingerprint, state, total, completed,
  payload, stored_bytes, report, lease_token, lease_expires_at,
  created_at, updated_at, expires_at, retain_until
)
SELECT
  id, owner_id, request_key_hash, fingerprint, state, total, completed,
  payload, stored_bytes, report, lease_token, lease_expires_at,
  created_at, updated_at, expires_at, retain_until
FROM notion_import_jobs;

DROP TABLE notion_import_jobs;
ALTER TABLE notion_import_jobs_next RENAME TO notion_import_jobs;

CREATE INDEX notion_import_jobs_owner_idx ON notion_import_jobs(owner_id, created_at DESC, id);
CREATE INDEX notion_import_jobs_queue_idx ON notion_import_jobs(created_at, id) WHERE state = 'queued';
CREATE INDEX notion_import_jobs_expiry_idx ON notion_import_jobs(expires_at) WHERE state IN ('queued', 'running');
CREATE INDEX notion_import_jobs_claimable_idx ON notion_import_jobs(next_attempt_at, created_at, id) WHERE state = 'queued';
CREATE INDEX notion_import_jobs_dlq_idx ON notion_import_jobs(dead_lettered_at DESC, id) WHERE state = 'dead_letter';
