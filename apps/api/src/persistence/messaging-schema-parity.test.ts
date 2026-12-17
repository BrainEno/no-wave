/**
 * The two messaging schemas must declare the same thing (ADR 0070).
 *
 * The messaging extensions of ADR 0070 — reply/quote columns, revocation,
 * participant-level deletion, the account status, the block table, the
 * receiving preferences and the delivery rows — were written twice, once for
 * SQLite and once for PostgreSQL. The behavioural contract test
 * (`persistence-adapter-contract.test.ts`) runs the same checks against both
 * engines, but only where an engine is available: without a PostgreSQL
 * database the second half is skipped, and a skipped test says nothing about
 * the schema.
 *
 * This file closes that gap for the schema itself, in the same shape as
 * `moderation-schema-parity.test.ts`: the two migration files are compared
 * statement by statement, so a column added to one side and forgotten on the
 * other fails here, in every run, on every provider.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const PG_MIGRATION = new URL("./migrations/0043_production_messaging_semantics.sql", import.meta.url);
const SQLITE_MIGRATION = new URL("./migrations/sqlite/0029_production_messaging_semantics.sql", import.meta.url);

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

test("the two messaging migrations declare the same statements", async () => {
  const [pg, sqlite] = await Promise.all([statementsOf(PG_MIGRATION), statementsOf(SQLITE_MIGRATION)]);
  assert.deepEqual(sqlite, pg);
});

test("the messaging schema keeps the constraints the store depends on", async () => {
  const [pg, sqlite] = await Promise.all([statementsOf(PG_MIGRATION), statementsOf(SQLITE_MIGRATION)]);
  const schema = pg.join("\n");
  const sqliteSchema = sqlite.join("\n");

  // A block is never a block of oneself, and one pair has one row: a second
  // row for the same pair would be a second decision about the same fact.
  assert.match(schema, /CHECK \(blocker_id <> blocked_id\)/);
  assert.match(schema, /PRIMARY KEY \(blocker_id, blocked_id\)/);
  assert.match(schema, /CREATE INDEX message_blocks_blocked_idx ON message_blocks \(blocked_id\)/);

  // The three receiving modes are a closed set. A fourth mode must not appear
  // in one provider only, and the mode is checked by the schema itself.
  assert.match(schema, /CHECK \(mode IN \('all', 'following_only', 'none'\)\)/);

  // The delivery state is a closed set too, and it is the record of the
  // decision that was made at write time.
  assert.match(schema, /CHECK \(state IN \('delivered', 'suppressed'\)\)/);
  assert.match(schema, /PRIMARY KEY \(message_id, user_id\)/);

  // The account status is explicit. `active` is the default, so an existing
  // account keeps working after the migration without a backfill.
  assert.match(schema, /ADD COLUMN status text NOT NULL DEFAULT 'active'/);
  assert.match(schema, /CHECK \(status IN \('active', 'deactivated'\)\)/);

  // Participant-level deletion is a state on the participant row.
  assert.match(schema, /ADD COLUMN deleted_at text/);

  // Revocation keeps the row; only the body changes.
  assert.match(schema, /ADD COLUMN revoked_at text/);

  // Every table the store writes to exists in both schemas.
  for (const table of [
    "message_blocks",
    "message_receiving_preferences",
    "message_deliveries",
  ]) {
    assert.match(sqliteSchema, new RegExp(`CREATE TABLE ${table} \\(`), `SQLite is missing ${table}`);
    assert.match(schema, new RegExp(`CREATE TABLE ${table} \\(`), `PostgreSQL is missing ${table}`);
  }
});
