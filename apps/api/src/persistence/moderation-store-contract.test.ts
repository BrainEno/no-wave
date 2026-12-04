/**
 * The moderation store contract, run against both providers (ADR 0026).
 *
 * One body, two engines. The moderation tables and their transitions were
 * written twice — once for SQLite and once for PostgreSQL — and two
 * implementations of one rule are two implementations of one bug. This file
 * is the single statement of what the moderation store does, and it is run
 * against whichever providers are available:
 *
 * - SQLite always, in memory;
 * - PostgreSQL when `TEST_DATABASE_URL` is set.
 *
 * The PostgreSQL half is skipped, not passed, when there is no database. A
 * skipped test says nothing about the provider it would have run against, and
 * the release gate for parity is closed by running it with a database.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { IdempotencyConflictError } from "../domain/errors.ts";
import { ModerationConflictError, ModerationNotFoundError } from "../domain/errors.ts";
import type { ModerationPersistencePort } from "../application/persistence-ports.ts";
import { createSqliteClient, runSqliteMigrations } from "./sqlite.ts";
import { createSqliteModerationStore } from "./sqlite-moderation-store.ts";

/**
 * The store under test, plus the fixtures it needs.
 *
 * The two providers disagree about how a row is created, so the fixture
 * seeds the target a report needs: a published article with an owner. The
 * contract test is about the moderation tables, not about the article store.
 */
type ModerationFixture = {
  readonly store: ModerationPersistencePort;
  /** Seed a published article and return its id and its author. */
  seedArticle(input: { slug: string; authorId: string }): Promise<{ id: string; authorId: string }>;
  /**
   * The status of a work, so the contract can say what a released hold did
   * to it. A hold hides a work; a release leaves it as a draft.
   */
  articleStatus(articleId: string): Promise<string | null>;
  /** Move the clock the store reads, in epoch milliseconds. */
  setNow(epochMs: number): void;
  /** The clock the store reads, in epoch milliseconds. */
  nowMs(): number;
  cleanup(): Promise<void>;
};

type ModerationStoreFactory = (options: { now: () => number }) => Promise<ModerationFixture>;

/** The keys the store hashes. The test does not care what the hash is. */
/**
 * The keys and the request hashes are 64-character digests.
 *
 * The store does not check their shape; the column does. A test that passed
 * `hash-1` would fail on a constraint rather than on a rule, so the fixtures
 * use the same shape the service produces.
 */
const KEY = (name: string): string => `${name}`.padEnd(64, "0");
const REQUEST = (name: string): string => `${name}`.padEnd(64, "1");

async function sqliteFixture(options: { now: () => number }): Promise<ModerationFixture> {
  const db = createSqliteClient({ filename: ":memory:", enableWal: false });
  await runSqliteMigrations(db);
  const store = createSqliteModerationStore(db, { now: () => options.now() });
  let counter = 0;
  // The moderation tables keep their timestamps as epoch milliseconds; the
  // article tables keep theirs as ISO strings. Both are read by the same
  // fixture, so the two shapes are spelled out here rather than assumed.
  return {
    store: store as unknown as ModerationPersistencePort,
    async seedArticle({ slug, authorId }) {
      const id = `article-${slug}-${counter++}`;
      const at = new Date(options.now()).toISOString();
      db.prepare(
        "INSERT INTO articles (id, author_id, slug, status, created_at, updated_at, published_at) VALUES (?, ?, ?, 'published', ?, ?, ?)",
      ).run(id, authorId, slug, at, at, at);
      db.prepare(
        "INSERT INTO article_translations (article_id, locale, title, summary, content_blocks, created_at, updated_at) VALUES (?, 'zh-CN', ?, 's', '[]', ?, ?)",
      ).run(id, slug, at, at);
      return { id, authorId };
    },
    async articleStatus(articleId) {
      const row = db.prepare("SELECT status FROM articles WHERE id = ?").get(articleId) as { status?: string } | undefined;
      return row?.status ?? null;
    },
    setNow(epochMs) {
      options.now = () => epochMs;
    },
    nowMs() {
      return options.now();
    },
    async cleanup() {
      db.close();
    },
  };
}

/**
 * The whole contract, as a list of named checks.
 *
 * Every check gets a fresh fixture, so one check cannot leave a hold behind
 * for the next one.
 */
const contractChecks: readonly { name: string; run: (fixture: ModerationFixture) => Promise<void> }[] = [
  {
    name: "a report creates a case and nothing else",
    async run(fixture) {
      const { store } = fixture;
      const article = await fixture.seedArticle({ slug: "reported", authorId: "subject-1" });
      const created = await store.createModerationReport({
        reporterId: "reporter-1",
        targetType: "article",
        targetId: article.id,
        reason: "harassment",
        note: "rude",
        evidence: null,
        idempotencyKeyHash: KEY("r1"),
        requestHash: REQUEST("r1"),
      });
      assert.equal(created.duplicate, false);
      assert.equal(created.case.status, "open");
      assert.equal(created.case.version, 1);
      assert.equal(created.case.subjectId, "subject-1");
      assert.equal(created.case.targetId, article.id);
      // The report has no effect on the target: no hold exists yet.
      assert.deepEqual(await store.listActiveModerationHolds({ targetType: "article" }), []);
      // And the reporter may read their own report, and nobody else's.
      assert.equal((await store.getModerationReport({ reportId: created.report.id, reporterId: "reporter-1" }))?.id, created.report.id);
      assert.equal(await store.getModerationReport({ reportId: created.report.id, reporterId: "reporter-2" }), null);
    },
  },
  {
    name: "the same key and the same intent replays; a different intent conflicts",
    async run(fixture) {
      const { store } = fixture;
      const article = await fixture.seedArticle({ slug: "replayed", authorId: "subject-1" });
      const input = {
        reporterId: "reporter-1",
        targetType: "article" as const,
        targetId: article.id,
        reason: "harassment" as const,
        note: null,
        evidence: null,
        idempotencyKeyHash: KEY("same"),
        requestHash: REQUEST("same"),
      };
      const first = await store.createModerationReport(input);
      const replay = await store.createModerationReport(input);
      assert.equal(replay.duplicate, true);
      assert.equal(replay.report.id, first.report.id);
      assert.equal(replay.case.id, first.case.id);

      await assert.rejects(
        async () => {
          await store.createModerationReport({ ...input, requestHash: REQUEST("other") });
        },
        (error: unknown) => error instanceof IdempotencyConflictError,
      );
    },
  },
  {
    name: "the same actor reporting the same target for the same reason is one allegation",
    async run(fixture) {
      const { store } = fixture;
      const article = await fixture.seedArticle({ slug: "twice", authorId: "subject-1" });
      const base = {
        reporterId: "reporter-1",
        targetType: "article" as const,
        targetId: article.id,
        reason: "harassment" as const,
        note: null,
        evidence: null,
      };
      const first = await store.createModerationReport({ ...base, idempotencyKeyHash: KEY("a"), requestHash: REQUEST("a") });
      const second = await store.createModerationReport({ ...base, idempotencyKeyHash: KEY("b"), requestHash: REQUEST("b") });
      assert.equal(second.duplicate, true);
      assert.equal(second.report.id, first.report.id);
      // One case, not two.
      assert.equal((await store.listModerationCases({ limit: 50, offset: 0, status: null })).length, 1);
    },
  },
  {
    name: "a report for a target that is not there is not found",
    async run(fixture) {
      const { store } = fixture;
      await assert.rejects(
        async () => {
          await store.createModerationReport({
            reporterId: "reporter-1",
            targetType: "article",
            targetId: "no-such-article",
            reason: "harassment",
            note: null,
            evidence: null,
            idempotencyKeyHash: KEY("missing"),
            requestHash: REQUEST("missing"),
          });
        },
        (error: unknown) => error instanceof ModerationNotFoundError,
      );
    },
  },
  {
    name: "a decision commits with its hold, and the case moves on",
    async run(fixture) {
      const { store } = fixture;
      const article = await fixture.seedArticle({ slug: "held", authorId: "subject-1" });
      const report = await store.createModerationReport({
        reporterId: "reporter-1",
        targetType: "article",
        targetId: article.id,
        reason: "harassment",
        note: null,
        evidence: null,
        idempotencyKeyHash: KEY("d1"),
        requestHash: REQUEST("d1"),
      });
      const decision = await store.createModerationDecision({
        caseId: report.case.id,
        reviewerId: "reviewer-1",
        action: "visibility_hold",
        reasonCategory: "harassment",
        expectedVersion: 1,
        idempotencyKeyHash: KEY("dec1"),
        requestHash: REQUEST("dec1"),
        subjectId: "subject-1",
      });
      assert.equal(decision.hold?.active, true);
      assert.equal(decision.hold?.targetId, article.id);
      assert.deepEqual(await store.listActiveModerationHolds({ targetType: "article" }), [article.id]);
      const after = await store.getModerationCase({ caseId: report.case.id });
      assert.equal(after?.case.status, "decided");
      assert.equal(after?.case.version, 2);
      assert.equal(after?.decision?.id, decision.decision.id);
      // The audit trail records what was done.
      const audit = await store.listModerationAudit({ caseId: report.case.id });
      assert.ok(audit.some((entry) => entry.action === "case.decided:visibility_hold"));
    },
  },
  {
    name: "a stale reviewer is refused rather than overwriting",
    async run(fixture) {
      const { store } = fixture;
      const article = await fixture.seedArticle({ slug: "raced", authorId: "subject-1" });
      const report = await store.createModerationReport({
        reporterId: "reporter-1",
        targetType: "article",
        targetId: article.id,
        reason: "harassment",
        note: null,
        evidence: null,
        idempotencyKeyHash: KEY("v1"),
        requestHash: REQUEST("v1"),
      });
      await store.createModerationDecision({
        caseId: report.case.id,
        reviewerId: "reviewer-1",
        action: "no_action",
        reasonCategory: "no_action",
        expectedVersion: 1,
        idempotencyKeyHash: KEY("vdec1"),
        requestHash: REQUEST("vdec1"),
        subjectId: "subject-1",
      });
      // The second reviewer read the case at version 1 and is out of date.
      await assert.rejects(
        async () => {
          await store.createModerationDecision({
            caseId: report.case.id,
            reviewerId: "reviewer-2",
            action: "no_action",
            reasonCategory: "no_action",
            expectedVersion: 1,
            idempotencyKeyHash: KEY("vdec2"),
            requestHash: REQUEST("vdec2"),
            subjectId: "subject-1",
          });
        },
        (error: unknown) => error instanceof ModerationConflictError,
      );
      // And a case that is already decided cannot be decided again.
      await assert.rejects(
        async () => {
          await store.createModerationDecision({
            caseId: report.case.id,
            reviewerId: "reviewer-2",
            action: "no_action",
            reasonCategory: "no_action",
            expectedVersion: 2,
            idempotencyKeyHash: KEY("vdec3"),
            requestHash: REQUEST("vdec3"),
            subjectId: "subject-1",
          });
        },
        (error: unknown) => error instanceof ModerationConflictError,
      );
    },
  },
  {
    name: "the appeal window opens only when the subject was told",
    async run(fixture) {
      const { store } = fixture;
      const article = await fixture.seedArticle({ slug: "appealed", authorId: "subject-1" });
      const report = await store.createModerationReport({
        reporterId: "reporter-1",
        targetType: "article",
        targetId: article.id,
        reason: "harassment",
        note: null,
        evidence: null,
        idempotencyKeyHash: KEY("a1"),
        requestHash: REQUEST("a1"),
      });
      const decision = await store.createModerationDecision({
        caseId: report.case.id,
        reviewerId: "reviewer-1",
        action: "visibility_hold",
        reasonCategory: "harassment",
        expectedVersion: 1,
        idempotencyKeyHash: KEY("adec"),
        requestHash: REQUEST("adec"),
        subjectId: "subject-1",
      });
      // Without a notice there is no deadline, and no appeal.
      await assert.rejects(
        async () => {
          await store.createModerationAppeal({
            decisionId: decision.decision.id,
            subjectId: "subject-1",
            note: null,
            idempotencyKeyHash: KEY("ap1"),
            requestHash: REQUEST("ap1"),
          });
        },
        (error: unknown) => error instanceof ModerationConflictError,
      );
      await store.markModerationDecisionNoticed({
        decisionId: decision.decision.id,
        noticeSentAt: new Date(fixture.nowMs()).toISOString(),
        appealDeadline: new Date(fixture.nowMs() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      });
      const appeal = await store.createModerationAppeal({
        decisionId: decision.decision.id,
        subjectId: "subject-1",
        note: "please look again",
        idempotencyKeyHash: KEY("ap2"),
        requestHash: REQUEST("ap2"),
      });
      assert.equal(appeal.status, "pending");
      assert.equal((await store.getModerationCase({ caseId: report.case.id }))?.case.status, "appealed");
    },
  },
  {
    name: "a reversal releases the hold this case created, and an upholding does not",
    async run(fixture) {
      const { store } = fixture;
      const article = await fixture.seedArticle({ slug: "reversed", authorId: "subject-1" });
      const report = await store.createModerationReport({
        reporterId: "reporter-1",
        targetType: "article",
        targetId: article.id,
        reason: "harassment",
        note: null,
        evidence: null,
        idempotencyKeyHash: KEY("rv1"),
        requestHash: REQUEST("rv1"),
      });
      const decision = await store.createModerationDecision({
        caseId: report.case.id,
        reviewerId: "reviewer-1",
        action: "visibility_hold",
        reasonCategory: "harassment",
        expectedVersion: 1,
        idempotencyKeyHash: KEY("rvdec"),
        requestHash: REQUEST("rvdec"),
        subjectId: "subject-1",
      });
      await store.markModerationDecisionNoticed({
        decisionId: decision.decision.id,
        noticeSentAt: new Date(fixture.nowMs()).toISOString(),
        appealDeadline: new Date(fixture.nowMs() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      });
      const appeal = await store.createModerationAppeal({
        decisionId: decision.decision.id,
        subjectId: "subject-1",
        note: null,
        idempotencyKeyHash: KEY("rvap"),
        requestHash: REQUEST("rvap"),
      });
      const resolved = await store.resolveModerationAppeal({
        appealId: appeal.id,
        resolverId: "reviewer-2",
        outcome: "reversed",
        expectedStatus: "pending",
        idempotencyKeyHash: KEY("rvres"),
        requestHash: REQUEST("rvres"),
      });
      assert.equal(resolved.status, "reversed");
      assert.ok(resolved.resolvedAt);
      // The hold is gone: the content is visible again.
      assert.deepEqual(await store.listActiveModerationHolds({ targetType: "article" }), []);
      assert.equal((await store.getModerationCase({ caseId: report.case.id }))?.case.status, "closed");
      // And it cannot be resolved twice.
      await assert.rejects(
        async () => {
          await store.resolveModerationAppeal({
            appealId: appeal.id,
            resolverId: "reviewer-3",
            outcome: "upheld",
            expectedStatus: "pending",
            idempotencyKeyHash: KEY("rvres2"),
            requestHash: REQUEST("rvres2"),
          });
        },
        (error: unknown) => error instanceof ModerationConflictError,
      );
    },
  },
  {
    name: "a released work is left as a draft, and the author republishes it",
    async run(fixture) {
      const { store } = fixture;
      const article = await fixture.seedArticle({ slug: "drafted", authorId: "subject-1" });
      assert.equal(await fixture.articleStatus(article.id), "published");
      const report = await store.createModerationReport({
        reporterId: "reporter-1",
        targetType: "article",
        targetId: article.id,
        reason: "harassment",
        note: null,
        evidence: null,
        idempotencyKeyHash: KEY("dr1"),
        requestHash: REQUEST("dr1"),
      });
      const decision = await store.createModerationDecision({
        caseId: report.case.id,
        reviewerId: "reviewer-1",
        action: "visibility_hold",
        reasonCategory: "harassment",
        expectedVersion: 1,
        idempotencyKeyHash: KEY("drdec"),
        requestHash: REQUEST("drdec"),
        subjectId: "subject-1",
      });
      await store.markModerationDecisionNoticed({
        decisionId: decision.decision.id,
        noticeSentAt: new Date(fixture.nowMs()).toISOString(),
        appealDeadline: new Date(fixture.nowMs() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      });
      const appeal = await store.createModerationAppeal({
        decisionId: decision.decision.id,
        subjectId: "subject-1",
        note: null,
        idempotencyKeyHash: KEY("drap"),
        requestHash: REQUEST("drap"),
      });
      await store.resolveModerationAppeal({
        appealId: appeal.id,
        resolverId: "reviewer-2",
        outcome: "reversed",
        expectedStatus: "pending",
        idempotencyKeyHash: KEY("drres"),
        requestHash: REQUEST("drres"),
      });
      // The hold is gone and the work is extant — as a draft, not as a
      // deletion (ADR 0026 §4, Article row).
      assert.deepEqual(await store.listActiveModerationHolds({ targetType: "article" }), []);
      assert.equal(await fixture.articleStatus(article.id), "draft");
    },
  },
  {
    name: "a second hold keeps the work published when the first one is released",
    async run(fixture) {
      const { store } = fixture;
      const article = await fixture.seedArticle({ slug: "twice-held", authorId: "subject-1" });

      // The first case is upheld: its hold stays, and its case closes.
      const first = await store.createModerationReport({
        reporterId: "reporter-1",
        targetType: "article",
        targetId: article.id,
        reason: "harassment",
        note: null,
        evidence: null,
        idempotencyKeyHash: KEY("mh1"),
        requestHash: REQUEST("mh1"),
      });
      const firstDecision = await store.createModerationDecision({
        caseId: first.case.id,
        reviewerId: "reviewer-1",
        action: "visibility_hold",
        reasonCategory: "harassment",
        expectedVersion: 1,
        idempotencyKeyHash: KEY("mhdec"),
        requestHash: REQUEST("mhdec"),
        subjectId: "subject-1",
      });
      await store.markModerationDecisionNoticed({
        decisionId: firstDecision.decision.id,
        noticeSentAt: new Date(fixture.nowMs()).toISOString(),
        appealDeadline: new Date(fixture.nowMs() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      });
      const firstAppeal = await store.createModerationAppeal({
        decisionId: firstDecision.decision.id,
        subjectId: "subject-1",
        note: null,
        idempotencyKeyHash: KEY("mhap"),
        requestHash: REQUEST("mhap"),
      });
      await store.resolveModerationAppeal({
        appealId: firstAppeal.id,
        resolverId: "reviewer-2",
        outcome: "upheld",
        expectedStatus: "pending",
        idempotencyKeyHash: KEY("mhres"),
        requestHash: REQUEST("mhres"),
      });
      assert.deepEqual(await store.listActiveModerationHolds({ targetType: "article" }), [article.id]);

      // A later case adds a second hold on the same work.
      const second = await store.createModerationReport({
        reporterId: "reporter-2",
        targetType: "article",
        targetId: article.id,
        reason: "spam",
        note: null,
        evidence: null,
        idempotencyKeyHash: KEY("mh2"),
        requestHash: REQUEST("mh2"),
      });
      const secondDecision = await store.createModerationDecision({
        caseId: second.case.id,
        reviewerId: "reviewer-1",
        action: "visibility_hold",
        reasonCategory: "spam",
        expectedVersion: 1,
        idempotencyKeyHash: KEY("mh2dec"),
        requestHash: REQUEST("mh2dec"),
        subjectId: "subject-1",
      });
      await store.markModerationDecisionNoticed({
        decisionId: secondDecision.decision.id,
        noticeSentAt: new Date(fixture.nowMs()).toISOString(),
        appealDeadline: new Date(fixture.nowMs() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      });
      const secondAppeal = await store.createModerationAppeal({
        decisionId: secondDecision.decision.id,
        subjectId: "subject-1",
        note: null,
        idempotencyKeyHash: KEY("mh2ap"),
        requestHash: REQUEST("mh2ap"),
      });
      await store.resolveModerationAppeal({
        appealId: secondAppeal.id,
        resolverId: "reviewer-2",
        outcome: "reversed",
        expectedStatus: "pending",
        idempotencyKeyHash: KEY("mh2res"),
        requestHash: REQUEST("mh2res"),
      });

      // The second hold is gone; the first one is not. Releasing one hold
      // cannot override another case's hold, so the work is not a draft yet
      // — and it is not public either, because a hold still covers it.
      assert.deepEqual(await store.listActiveModerationHolds({ targetType: "article" }), [article.id]);
      assert.equal(await fixture.articleStatus(article.id), "published");
    },
  },
  {
    name: "a resolution that fails leaves the work published and held",
    async run(fixture) {
      const { store } = fixture;
      const article = await fixture.seedArticle({ slug: "refused", authorId: "subject-1" });
      const report = await store.createModerationReport({
        reporterId: "reporter-1",
        targetType: "article",
        targetId: article.id,
        reason: "harassment",
        note: null,
        evidence: null,
        idempotencyKeyHash: KEY("fr1"),
        requestHash: REQUEST("fr1"),
      });
      const decision = await store.createModerationDecision({
        caseId: report.case.id,
        reviewerId: "reviewer-1",
        action: "visibility_hold",
        reasonCategory: "harassment",
        expectedVersion: 1,
        idempotencyKeyHash: KEY("frdec"),
        requestHash: REQUEST("frdec"),
        subjectId: "subject-1",
      });
      await store.markModerationDecisionNoticed({
        decisionId: decision.decision.id,
        noticeSentAt: new Date(fixture.nowMs()).toISOString(),
        appealDeadline: new Date(fixture.nowMs() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      });
      const appeal = await store.createModerationAppeal({
        decisionId: decision.decision.id,
        subjectId: "subject-1",
        note: null,
        idempotencyKeyHash: KEY("frap"),
        requestHash: REQUEST("frap"),
      });
      // A resolution that expects the wrong state is refused.
      await assert.rejects(
        async () => {
          await store.resolveModerationAppeal({
            appealId: appeal.id,
            resolverId: "reviewer-2",
            outcome: "reversed",
            expectedStatus: "resolved",
            idempotencyKeyHash: KEY("frres"),
            requestHash: REQUEST("frres"),
          });
        },
        (error: unknown) => error instanceof ModerationConflictError,
      );
      // The work is untouched: still published, still held. A refused
      // resolution releases nothing, so it must not unpublish anything
      // either.
      assert.equal(await fixture.articleStatus(article.id), "published");
      assert.deepEqual(await store.listActiveModerationHolds({ targetType: "article" }), [article.id]);
    },
  },
  {
    name: "the retention sweep deletes the evidence that has outlived its clock",
    async run(fixture) {
      const { store } = fixture;
      const article = await fixture.seedArticle({ slug: "retained", authorId: "subject-1" });
      const report = await store.createModerationReport({
        reporterId: "reporter-1",
        targetType: "article",
        targetId: article.id,
        reason: "harassment",
        note: null,
        evidence: null,
        idempotencyKeyHash: KEY("rt1"),
        requestHash: REQUEST("rt1"),
      });
      const decision = await store.createModerationDecision({
        caseId: report.case.id,
        reviewerId: "reviewer-1",
        action: "visibility_hold",
        reasonCategory: "harassment",
        expectedVersion: 1,
        idempotencyKeyHash: KEY("rtdec"),
        requestHash: REQUEST("rtdec"),
        subjectId: "subject-1",
      });
      await store.markModerationDecisionNoticed({
        decisionId: decision.decision.id,
        noticeSentAt: new Date(fixture.nowMs()).toISOString(),
        appealDeadline: new Date(fixture.nowMs() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      });
      const appeal = await store.createModerationAppeal({
        decisionId: decision.decision.id,
        subjectId: "subject-1",
        note: null,
        idempotencyKeyHash: KEY("rtap"),
        requestHash: REQUEST("rtap"),
      });
      await store.resolveModerationAppeal({
        appealId: appeal.id,
        resolverId: "reviewer-2",
        outcome: "upheld",
        expectedStatus: "pending",
        idempotencyKeyHash: KEY("rtres"),
        requestHash: REQUEST("rtres"),
      });

      // Nothing is due yet.
      const early = await store.purgeExpiredModerationRecords({ now: new Date(fixture.nowMs()).toISOString() });
      assert.equal(early.reports, 0);
      assert.equal(early.cases, 0);

      // A year later the case, its evidence and its audit rows are gone.
      const later = new Date(fixture.nowMs() + 400 * 24 * 60 * 60 * 1000).toISOString();
      const swept = await store.purgeExpiredModerationRecords({ now: later });
      assert.ok(swept.reports >= 1, "the report is swept once its clock has run");
      assert.ok(swept.auditEntries >= 1, "the audit trail is swept too");
      assert.ok(swept.cases >= 1, "the case goes once its evidence is gone");
      assert.equal(await store.getModerationCase({ caseId: report.case.id }), null);
    },
  },
];

/** Run every check against one provider. */
async function runContract(
  provider: string,
  factory: ModerationStoreFactory,
): Promise<void> {
  for (const check of contractChecks) {
    const options = { now: () => Date.UTC(2026, 0, 15) };
    const fixture = await factory(options);
    try {
      await check.run(fixture);
    } catch (error: unknown) {
      throw new Error(`${provider}: ${check.name} failed: ${(error as Error).message}`);
    } finally {
      await fixture.cleanup();
    }
  }
}

test("the moderation store keeps its contract on SQLite", async () => {
  await runContract("sqlite", sqliteFixture);
});

test("the moderation store keeps its contract on PostgreSQL", { skip: !process.env.TEST_DATABASE_URL && "Set TEST_DATABASE_URL to run the PostgreSQL moderation contract." }, async () => {
  const { createIsolatedPostgresTestSchema } = await import("./test-support/isolated-postgres-schema.ts");
  const { createPostgresStoreContext } = await import("./postgres-shared.ts");
  const { createPostgresModerationStore } = await import("./postgres-moderation-store.ts");
  const connectionString = process.env.TEST_DATABASE_URL as string;
  // One disposable schema for the whole contract, and the moderation tables
  // emptied between the checks. The SQLite fixture gets the same isolation
  // from a fresh in-memory database; without it a check would see the holds
  // and cases the checks before it left behind.
  const isolated = await createIsolatedPostgresTestSchema(connectionString);
  try {
    for (const check of contractChecks) {
      const options = { now: () => Date.UTC(2026, 0, 15) };
      // The store takes a store context, not the driver itself: the context is
      // what carries the migration capture alongside the executor.
      const store = createPostgresModerationStore(createPostgresStoreContext(isolated.sql), { now: () => options.now() });
      let counter = 0;
      const seededArticleIds: string[] = [];
      const fixture: ModerationFixture = {
        store: store as unknown as ModerationPersistencePort,
        async seedArticle({ slug, authorId }) {
          // This engine keys articles by uuid, and its translation locales are
          // `zh-TW` and `en`. The moderation tables key their targets by text,
          // so the uuid travels as the target id.
          const id = randomUUID();
          const at = new Date(options.now()).toISOString();
          await isolated.sql.unsafe(
            "INSERT INTO articles (id, author_id, slug, status, created_at, updated_at, published_at) VALUES ($1, $2, $3, 'published', $4, $4, $4)",
            [id, authorId, `${slug}-${counter++}`, at],
          );
          await isolated.sql.unsafe(
            "INSERT INTO article_translations (article_id, locale, title, summary, content_blocks, created_at, updated_at) VALUES ($1, 'en', $2, 's', '[]'::jsonb, $3, $3)",
            [id, slug, at],
          );
          seededArticleIds.push(id);
          return { id, authorId };
        },
        async articleStatus(articleId) {
          const rows = await isolated.sql.unsafe("SELECT status FROM articles WHERE id::text = $1", [articleId]);
          return rows[0] ? String(rows[0].status) : null;
        },
        setNow(epochMs) {
          options.now = () => epochMs;
        },
        nowMs() {
          return options.now();
        },
        async cleanup() {
          // The next check starts from an empty queue: the cases first (their
          // reports, decisions, holds and audit rows cascade), then the
          // articles this check seeded.
          await isolated.sql.unsafe("DELETE FROM moderation_audit");
          await isolated.sql.unsafe("DELETE FROM moderation_cases");
          for (const articleId of seededArticleIds) {
            await isolated.sql.unsafe("DELETE FROM articles WHERE id::text = $1", [articleId]);
          }
        },
      };
      try {
        await check.run(fixture);
      } catch (error: unknown) {
        throw new Error(`postgres: ${check.name} failed: ${(error as Error).message}`);
      } finally {
        await fixture.cleanup();
      }
    }
  } finally {
    await isolated.cleanup();
  }
});
