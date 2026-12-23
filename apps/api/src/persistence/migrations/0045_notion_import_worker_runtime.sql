-- Durable Notion import worker runtime metadata: bounded retries, backoff,
-- lease recovery tracking, and dead-letter queue support.
ALTER TABLE notion_import_jobs
  ADD COLUMN attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  ADD COLUMN max_attempts integer NOT NULL DEFAULT 1 CHECK (max_attempts BETWEEN 1 AND 10),
  ADD COLUMN next_attempt_at bigint NOT NULL DEFAULT 0 CHECK (next_attempt_at >= 0),
  ADD COLUMN recovered_count integer NOT NULL DEFAULT 0 CHECK (recovered_count >= 0),
  ADD COLUMN last_error_code text CHECK (last_error_code IS NULL OR length(last_error_code) <= 64),
  ADD COLUMN dead_lettered_at bigint;

DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'notion_import_jobs'::regclass
      AND contype = 'c'
      AND (
        pg_get_constraintdef(oid) LIKE '%interrupted%expired%'
        OR pg_get_constraintdef(oid) LIKE '%octet_length(payload)%'
      )
  LOOP
    EXECUTE format('ALTER TABLE notion_import_jobs DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE notion_import_jobs
  ADD CONSTRAINT notion_import_jobs_state_check
    CHECK (state IN ('queued', 'running', 'succeeded', 'failed', 'cancelled', 'interrupted', 'expired', 'dead_letter')),
  ADD CONSTRAINT notion_import_jobs_payload_check
    CHECK (
      (state IN ('queued', 'running') AND payload IS NOT NULL AND stored_bytes = octet_length(payload))
      OR (state = 'dead_letter' AND ((payload IS NOT NULL AND stored_bytes = octet_length(payload)) OR (payload IS NULL AND stored_bytes = 0)))
      OR (state NOT IN ('queued', 'running', 'dead_letter') AND payload IS NULL AND stored_bytes = 0)
    );

CREATE INDEX notion_import_jobs_claimable_idx
  ON notion_import_jobs(next_attempt_at, created_at, id)
  WHERE state = 'queued';

CREATE INDEX notion_import_jobs_dlq_idx
  ON notion_import_jobs(dead_lettered_at DESC, id)
  WHERE state = 'dead_letter';
