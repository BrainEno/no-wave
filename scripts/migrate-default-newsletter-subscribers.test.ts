import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createSqliteClient,
  runSqliteMigrations,
} from "../apps/api/src/persistence/sqlite.ts";
import {
  migrateDefaultSubscribersSqlite,
  parseCliArgs,
} from "./migrate-default-newsletter-subscribers.ts";

test("parseCliArgs enforces explicit non-default target publication and defaults to dry-run", () => {
  const parsed = parseCliArgs([
    "--target-publication",
    "pub-main",
    "--sqlite",
    "/tmp/test.db",
  ]);
  assert.equal(parsed.targetPublicationId, "pub-main");
  assert.equal(parsed.dryRun, true);
  assert.equal(parsed.sqlitePath, "/tmp/test.db");

  const applied = parseCliArgs(["--target-publication=pub-main", "--apply"]);
  assert.equal(applied.dryRun, false);

  assert.throws(
    () => parseCliArgs(["--target-publication", "default"]),
    /distinct from 'default'/,
  );
  assert.throws(() => parseCliArgs([]), /non-empty publication ID/);
});

test("migrateDefaultSubscribersSqlite supports dry-run, conflict detection, ambiguity preservation, and idempotent apply", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nw-default-mig-"));
  const dbPath = join(dir, "newsletter.sqlite");
  const db = createSqliteClient({ filename: dbPath });
  try {
    await runSqliteMigrations(db);
    const now = "2026-12-25T10:00:00.000Z";

    // Seed target publication and another publication
    db.prepare(
      `INSERT INTO newsletter_publications (id, owner_user_id, title, subtitle, from_name, default_locale, created_at, updated_at)
       VALUES ('pub-target', 'owner-1', 'Target Pub', '', 'Target', 'zh-CN', ?, ?)`,
    ).run(now, now);
    db.prepare(
      `INSERT INTO newsletter_publications (id, owner_user_id, title, subtitle, from_name, default_locale, created_at, updated_at)
       VALUES ('pub-other', 'owner-2', 'Other Pub', '', 'Other', 'en', ?, ?)`,
    ).run(now, now);

    // 1. Clean legacy default subscriber (eligible)
    db.prepare(
      `INSERT INTO newsletter_subscribers (id, publication_id, email, locale, tier, segments_json, status, created_at, confirmed_at, updated_at)
       VALUES ('sub-clean', 'default', 'clean@example.com', 'zh-CN', 'free', '["all"]', 'active', ?, ?, ?)`,
    ).run(now, now, now);
    db.prepare(
      `INSERT INTO newsletter_subscription_tokens (id, subscriber_id, publication_id, token_hash, purpose, expires_at, consumed_at, created_at)
       VALUES ('tok-clean', 'sub-clean', 'default', ?, 'unsubscribe', '2027-01-01T00:00:00.000Z', NULL, ?)`,
    ).run("a".repeat(64), now);

    // 2. Conflicting legacy default subscriber (email already exists in pub-target)
    db.prepare(
      `INSERT INTO newsletter_subscribers (id, publication_id, email, locale, tier, segments_json, status, created_at, confirmed_at, updated_at)
       VALUES ('sub-conflict-default', 'default', 'conflict@example.com', 'zh-CN', 'free', '["all"]', 'active', ?, ?, ?)`,
    ).run(now, now, now);
    db.prepare(
      `INSERT INTO newsletter_subscribers (id, publication_id, email, locale, tier, segments_json, status, created_at, confirmed_at, updated_at)
       VALUES ('sub-conflict-target', 'pub-target', 'conflict@example.com', 'zh-CN', 'patron', '["all"]', 'active', ?, ?, ?)`,
    ).run(now, now, now);

    // 3. Ambiguous legacy default subscriber (email also subscribed to pub-other)
    db.prepare(
      `INSERT INTO newsletter_subscribers (id, publication_id, email, locale, tier, segments_json, status, created_at, confirmed_at, updated_at)
       VALUES ('sub-ambig-default', 'default', 'ambig@example.com', 'en', 'free', '["all"]', 'active', ?, ?, ?)`,
    ).run(now, now, now);
    db.prepare(
      `INSERT INTO newsletter_subscribers (id, publication_id, email, locale, tier, segments_json, status, created_at, confirmed_at, updated_at)
       VALUES ('sub-ambig-other', 'pub-other', 'ambig@example.com', 'en', 'free', '["all"]', 'active', ?, ?, ?)`,
    ).run(now, now, now);

    // Non-existent target publication fails closed
    assert.throws(
      () =>
        migrateDefaultSubscribersSqlite(db, {
          targetPublicationId: "pub-missing",
          dryRun: true,
        }),
      /does not exist/,
    );

    // Dry-run classifies all 3 without mutating anything
    const dryReport = migrateDefaultSubscribersSqlite(db, {
      targetPublicationId: "pub-target",
      dryRun: true,
      nowIso: "2026-12-25T11:00:00.000Z",
    });
    assert.equal(dryReport.scannedCount, 3);
    assert.equal(dryReport.wouldMigrateCount, 1);
    assert.equal(dryReport.migratedCount, 0);
    assert.equal(dryReport.conflictCount, 1);
    assert.equal(dryReport.ambiguousCount, 1);

    const stillDefault = db
      .prepare(
        "SELECT publication_id FROM newsletter_subscribers WHERE id = 'sub-clean'",
      )
      .get() as { publication_id: string };
    assert.equal(stillDefault.publication_id, "default");

    // Apply migrates ONLY clean subscriber + its tokens; leaves conflict & ambiguous untouched
    const applyReport = migrateDefaultSubscribersSqlite(db, {
      targetPublicationId: "pub-target",
      dryRun: false,
      nowIso: "2026-12-25T11:05:00.000Z",
    });
    assert.equal(applyReport.scannedCount, 3);
    assert.equal(applyReport.migratedCount, 1);
    assert.equal(applyReport.conflictCount, 1);
    assert.equal(applyReport.ambiguousCount, 1);

    const migratedSub = db
      .prepare(
        "SELECT publication_id FROM newsletter_subscribers WHERE id = 'sub-clean'",
      )
      .get() as { publication_id: string };
    assert.equal(migratedSub.publication_id, "pub-target");

    const migratedTok = db
      .prepare(
        "SELECT publication_id FROM newsletter_subscription_tokens WHERE id = 'tok-clean'",
      )
      .get() as { publication_id: string };
    assert.equal(migratedTok.publication_id, "pub-target");

    const preservedConflict = db
      .prepare(
        "SELECT publication_id FROM newsletter_subscribers WHERE id = 'sub-conflict-default'",
      )
      .get() as { publication_id: string };
    assert.equal(preservedConflict.publication_id, "default");

    const preservedAmbig = db
      .prepare(
        "SELECT publication_id FROM newsletter_subscribers WHERE id = 'sub-ambig-default'",
      )
      .get() as { publication_id: string };
    assert.equal(preservedAmbig.publication_id, "default");

    // Idempotent second apply: 0 migrated, 1 conflict, 1 ambiguous
    const secondApply = migrateDefaultSubscribersSqlite(db, {
      targetPublicationId: "pub-target",
      dryRun: false,
      nowIso: "2026-12-25T11:10:00.000Z",
    });
    assert.equal(secondApply.scannedCount, 2);
    assert.equal(secondApply.migratedCount, 0);
    assert.equal(secondApply.conflictCount, 1);
    assert.equal(secondApply.ambiguousCount, 1);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
