/**
 * The two moderation schemas must declare the same thing (ADR 0026).
 *
 * The moderation tables were written twice — once for SQLite and once for
 * PostgreSQL — and the two files drifted apart the first time they were
 * edited. The behavioural contract test
 * (`moderation-store-contract.test.ts`) runs the same checks against both
 * engines, but only where an engine is available: without a PostgreSQL
 * database the second half is skipped, and a skipped test says nothing about
 * the schema.
 *
 * This file closes that gap for the schema itself. It compares the two
 * migration files statement by statement, so a column added to one side and
 * forgotten on the other fails here, in every run, on every provider.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const PG_MIGRATION = new URL("./migrations/0041_moderation.sql", import.meta.url);
const SQLITE_MIGRATION = new URL("./migrations/sqlite/0028_moderation.sql", import.meta.url);

/**
 * The statements of a migration, without the comments.
 *
 * Comments are dropped because the two files explain themselves differently —
 * the PostgreSQL one mentions `bigint` and the SQLite one mentions the
 * equivalent — but the *statements* have to be the same, down to the CHECK
 * constraints and the partial indexes.
 */
async function statementsOf(url: URL): Promise<string[]> {
  const source = await readFile(url, "utf8");
  const body = source
    .split("\n")
    .filter((line) => line.trim().length > 0 && !line.trim().startsWith("--"))
    .join("\n");
  // Split on the semicolon that ends a statement, so a statement that spans
  // several lines is compared as one thing.
  return body
    .split(";")
    .map((statement) => statement.replace(/\s+/g, " ").trim())
    .filter((statement) => statement.length > 0)
    .map((statement) => `${statement};`);
}

test("the two moderation migrations declare the same statements", async () => {
  const [pg, sqlite] = await Promise.all([statementsOf(PG_MIGRATION), statementsOf(SQLITE_MIGRATION)]);
  assert.deepEqual(sqlite, pg);
});

test("the moderation schema keeps the constraints the store depends on", async () => {
  const [pg, sqlite] = await Promise.all([statementsOf(PG_MIGRATION), statementsOf(SQLITE_MIGRATION)]);
  const schema = pg.join("\n");

  // The case lifecycle: a case is closed exactly when it has a closing time,
  // and the open-case index is partial so a closed case does not block a
  // later report about the same target.
  assert.match(schema, /CHECK \(\(status = 'closed'\) = \(closed_at IS NOT NULL\)\)/);
  assert.match(schema, /moderation_cases_open_target_idx ON moderation_cases \(target_type, target_id\) WHERE status IN \('open', 'decided', 'appealed'\)/);

  // One allegation per reporter, target and reason; and one appeal per
  // decision. Both are enforced by the schema, not only by the store.
  assert.match(schema, /UNIQUE \(reporter_id, target_type, target_id, reason\)/);
  assert.match(schema, /CREATE UNIQUE INDEX moderation_appeals_decision_idx ON moderation_appeals \(decision_id\)/);

  // One decision per case: a second decision would overwrite the record of
  // what was done, and the appeal would have nothing to appeal.
  assert.match(schema, /CREATE UNIQUE INDEX moderation_decisions_case_idx ON moderation_decisions \(case_id\)/);

  // The hold is released exactly when it is inactive, and the appeal is
  // resolved exactly when it is no longer pending.
  assert.match(schema, /CHECK \(\(active = 1\) = \(released_at IS NULL\)\)/);
  assert.match(schema, /CHECK \(\(status = 'pending'\) = \(resolved_at IS NULL\)\)/);

  // The audit trail never carries evidence text: the table itself has no
  // column for a report's free text.
  const auditTable = pg.find((statement) => statement.startsWith("CREATE TABLE moderation_audit"));
  assert.ok(auditTable, "the audit table is missing");
  assert.match(auditTable, /action text NOT NULL CHECK \(length\(action\) BETWEEN 1 AND 100\)/);
  assert.doesNotMatch(auditTable, /evidence/, "the audit table must not carry evidence");
  assert.doesNotMatch(auditTable, /note/, "the audit table must not carry a report's note");

  // Every table the store writes to exists in both schemas.
  for (const table of [
    "moderation_cases",
    "moderation_reports",
    "moderation_decisions",
    "moderation_holds",
    "moderation_appeals",
    "moderation_audit",
  ]) {
    assert.match(sqlite.join("\n"), new RegExp(`CREATE TABLE ${table} \\(`), `SQLite is missing ${table}`);
    assert.match(schema, new RegExp(`CREATE TABLE ${table} \\(`), `PostgreSQL is missing ${table}`);
  }
});
