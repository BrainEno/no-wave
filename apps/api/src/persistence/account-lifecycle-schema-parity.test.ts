/**
 * The two lifecycle schemas must declare the same thing (ADR 0071).
 *
 * The lifecycle audit was written twice, once for SQLite and once for
 * PostgreSQL. The behavioural contract test (`account-lifecycle-contract.test.ts`)
 * runs the same checks against both engines, but only where an engine is
 * available: without a PostgreSQL database the second half is skipped, and a
 * skipped test says nothing about the schema.
 *
 * This file closes that gap for the schema itself, in the same shape as
 * `messaging-schema-parity.test.ts`: the two migration files are compared
 * statement by statement, so a column added to one side and forgotten on the
 * other fails here, in every run, on every provider.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const PG_MIGRATION = new URL("./migrations/0044_account_lifecycle_audit.sql", import.meta.url);
const SQLITE_MIGRATION = new URL("./migrations/sqlite/0030_account_lifecycle_audit.sql", import.meta.url);

/**
 * The statements of a migration, without the comments.
 *
 * Comments are dropped because the two files explain themselves slightly
 * differently — the PostgreSQL one mentions the byte-identical counterpart,
 * the SQLite one mentions the equivalent — but the *statements* have to be the
 * same, down to the CHECK constraints and the indexes.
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

test("the two lifecycle migrations declare the same statements", async () => {
  const [pg, sqlite] = await Promise.all([statementsOf(PG_MIGRATION), statementsOf(SQLITE_MIGRATION)]);
  assert.deepEqual(sqlite, pg);
});

test("the lifecycle schema keeps the constraints the store depends on", async () => {
  const [pg, sqlite] = await Promise.all([statementsOf(PG_MIGRATION), statementsOf(SQLITE_MIGRATION)]);
  const schema = pg.join("\n");
  const sqliteSchema = sqlite.join("\n");

  // The audit row has no foreign key: a governance case is deleted with its
  // evidence, and an account transition must not be deleted with somebody
  // else's content (ADR 0071 §1).
  assert.equal(/REFERENCES/i.test(schema), false, "the lifecycle audit must not reference another table");

  // What happened is a closed set, and so is what happened to the receipt.
  assert.match(schema, /CHECK \(action IN \('deactivated', 'reactivated'\)\)/);
  assert.match(schema, /CHECK \(receipt_status IN \('pending', 'sent', 'failed', 'skipped'\)\)/);

  // The attempt counter starts at zero and cannot go negative.
  assert.match(schema, /receipt_attempts integer NOT NULL DEFAULT 0 CHECK \(receipt_attempts >= 0\)/);

  // One receipt per outbox event: the receipt index is unique, because two
  // rows claiming the same letter would be two stories about one delivery.
  assert.match(schema, /CREATE UNIQUE INDEX account_lifecycle_audit_receipt_idx ON account_lifecycle_audit \(receipt_outbox_id\)/);

  // The two read paths an operator uses are indexed: one account's history,
  // and the whole timeline.
  assert.match(schema, /CREATE INDEX account_lifecycle_audit_subject_idx ON account_lifecycle_audit \(subject_id, occurred_at, id\)/);
  assert.match(schema, /CREATE INDEX account_lifecycle_audit_time_idx ON account_lifecycle_audit \(occurred_at, id\)/);

  // The table exists in both schemas.
  assert.match(sqliteSchema, /CREATE TABLE account_lifecycle_audit \(/);
  assert.match(schema, /CREATE TABLE account_lifecycle_audit \(/);
});

test("the lifecycle table carries no address, no IP and no token", async () => {
  const [pg] = await Promise.all([statementsOf(PG_MIGRATION)]);
  const schema = pg.join("\n");
  for (const forbidden of ["email", "password", "token", "ip_address", "user_agent"]) {
    assert.equal(schema.includes(forbidden), false, `the lifecycle audit must not carry ${forbidden}`);
  }
});
