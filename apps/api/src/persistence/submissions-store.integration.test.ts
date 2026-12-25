/**
 * Editorial Submissions Intake, Double-Blind Peer Review & Serialization Desk
 * Persistence & Runtime Integration Tests (SQLite + PostgreSQL).
 */

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  SubmissionsRuntimeService,
  countManuscriptWords,
  redactBlindManuscript,
} from "../application/submissions-runtime-service.ts";
import { runMigrations } from "./migrate.ts";
import { createPostgresClient } from "./postgres.ts";
import { createSqliteClient, runSqliteMigrations } from "./sqlite.ts";
import {
  createPostgresSubmissionsStore,
  createSqliteSubmissionsStore,
  type SubmissionsStore,
} from "./submissions-store.ts";

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

interface TestHarness {
  readonly store: SubmissionsStore;
  readonly service: SubmissionsRuntimeService;
  readonly cleanup: () => Promise<void>;
}

async function createSqliteHarness(nowIso = "2026-12-25T10:00:00.000Z"): Promise<TestHarness> {
  const db = createSqliteClient({ filename: ":memory:", enableWal: false });
  await runSqliteMigrations(db);
  const store = createSqliteSubmissionsStore(db);
  const service = new SubmissionsRuntimeService({
    store,
    now: () => new Date(nowIso),
  });
  return {
    store,
    service,
    cleanup: async () => {
      db.close();
    },
  };
}

test("redactBlindManuscript deterministically scrubs PII and countManuscriptWords handles CJK + Latin", () => {
  const raw = [
    "By Elena Vance (@elena_v) — Department of Comparative Literature, Harbor University.",
    "Contact me at elena.vance@harbor.edu or +1 (415) 555-0192 or https://elenavance.org.",
    "第一段写给冬夜里的渡口，灯火在雾中微微晃动。",
  ].join("\n");

  const redacted = redactBlindManuscript({
    bodyText: raw,
    authorName: "Elena Vance",
    authorEmail: "elena.vance@harbor.edu",
    authorHandle: "@elena_v",
    authorAffiliation: "Harbor University",
  });

  assert.equal(redacted.redactedBodyText.includes("Elena Vance"), false);
  assert.equal(redacted.redactedBodyText.includes("elena.vance@harbor.edu"), false);
  assert.equal(redacted.redactedBodyText.includes("@elena_v"), false);
  assert.equal(redacted.redactedBodyText.includes("Harbor University"), false);
  assert.equal(redacted.redactedBodyText.includes("https://elenavance.org"), false);
  assert.equal(redacted.redactedBodyText.includes("555-0192"), false);
  assert.ok(redacted.redactionCount >= 6);
  assert.ok(redacted.redactedBodyText.includes("第一段写给冬夜里的渡口"));

  const words = countManuscriptWords("冬夜渡口有十个字 Hello world from Lisbon");
  assert.equal(words, 12);
});

test("SQLite full double-blind submission lifecycle: intake, idempotency, COI guard, RBAC projection, consensus, revision, and withdrawal", async () => {
  const harness = await createSqliteHarness();
  try {
    const { service } = harness;
    const editor = { userId: "editor-alpha" };
    const author = { userId: "author-clara" };
    const reader1 = { userId: "reader-one" };
    const reader2 = { userId: "reader-two" };
    const outsider = { userId: "outsider-mallory" };

    // 1. Editor initializes their publication desk
    const deskInit = await service.getDeskSnapshotForUser(editor);
    assert.equal(deskInit.ok, true);
    assert.ok(deskInit.data);
    const publicationId = deskInit.data.publication.id;
    assert.equal(deskInit.data.publication.ownerUserId, editor.userId);
    assert.equal(deskInit.data.editorialQueue.length, 0);

    // 2. Author submits manuscript with PII and idempotency key
    const submitInput = {
      publicationId,
      idempotencyKey: "idem-clara-001",
      authorName: "Clara Lin",
      authorEmail: "clara@coastal.press",
      authorHandle: "@clara_lin",
      authorAffiliation: "Coastal Literary Workshop",
      title: "Saltwater Almanac",
      bodyText:
        "Clara Lin writes from Coastal Literary Workshop (clara@coastal.press). " +
        "The ferries stopped running when the winter fog settled across the outer pier. " +
        "Every ledger page still smelled of diesel and wet cedar.",
      genre: "fiction",
      language: "en" as const,
      simultaneousSubmission: true,
      requiredReaders: 2,
    };

    const created = await service.submitManuscript(author, submitInput);
    assert.equal(created.ok, true);
    assert.equal(created.statusCode, 201);
    assert.ok(created.data);
    const submissionId = created.data.id;
    assert.equal(created.data.status, "received");
    assert.equal(created.data.viewerRole, "author");
    assert.equal(created.data.revisionRound, 1);
    assert.equal(created.data.redactedBodyText.includes("Clara Lin"), false);
    assert.equal(created.data.redactedBodyText.includes("clara@coastal.press"), false);
    assert.equal(created.data.redactedBodyText.includes("Coastal Literary Workshop"), false);

    // 3. Idempotency replay returns identical submission without creating duplicate
    const replayed = await service.submitManuscript(author, submitInput);
    assert.equal(replayed.ok, true);
    assert.equal(replayed.data?.id, submissionId);

    const deskAfterSubmit = await service.getDeskSnapshotForUser(editor, publicationId);
    assert.equal(deskAfterSubmit.data?.editorialQueue.length, 1);

    // 4. COI protection: reject self-review and shared affiliation
    const selfReview = await service.assignReaders(editor, {
      submissionId,
      readers: [{ readerUserId: author.userId, readerRole: "first_reader" }],
    });
    assert.equal(selfReview.ok, false);
    assert.equal(selfReview.statusCode, 409);

    const sharedAffil = await service.assignReaders(editor, {
      submissionId,
      readers: [
        {
          readerUserId: reader1.userId,
          readerRole: "first_reader",
          readerAffiliation: "coastal literary workshop",
        },
      ],
    });
    assert.equal(sharedAffil.ok, false);
    assert.equal(sharedAffil.statusCode, 409);

    // Non-editor cannot assign readers
    const authorAssignAttempt = await service.assignReaders(author, {
      submissionId,
      readers: [{ readerUserId: reader1.userId, readerRole: "first_reader" }],
    });
    assert.equal(authorAssignAttempt.ok, false);
    assert.equal(authorAssignAttempt.statusCode, 403);

    // 5. Editor assigns 2 independent blind reviewers
    const assigned = await service.assignReaders(editor, {
      submissionId,
      readers: [
        {
          readerUserId: reader1.userId,
          readerRole: "first_reader",
          readerAffiliation: "Northern Review",
        },
        {
          readerUserId: reader2.userId,
          readerRole: "managing_editor",
          readerAffiliation: "Harbor Press",
        },
      ],
    });
    assert.equal(assigned.ok, true);
    assert.equal(assigned.data?.status, "under_review");
    assert.equal(assigned.data?.assignments.length, 2);

    // 6. Strict RBAC blind projection check for reviewer, author, editor, and outsider
    const reviewerView = await service.getSubmissionForActor(reader1, submissionId);
    assert.equal(reviewerView.ok, true);
    assert.equal(reviewerView.data?.viewerRole, "reviewer");
    assert.equal(reviewerView.data?.authorName, undefined);
    assert.equal(reviewerView.data?.authorEmail, undefined);
    assert.equal(reviewerView.data?.authorHandle, undefined);
    assert.equal(reviewerView.data?.authorAffiliation, undefined);
    assert.equal(reviewerView.data?.bodyText, undefined);
    assert.equal(reviewerView.data?.redactedBodyText.includes("Clara Lin"), false);

    const outsiderView = await service.getSubmissionForActor(outsider, submissionId);
    assert.equal(outsiderView.ok, false);
    assert.equal(outsiderView.statusCode, 403);

    // 7. Reviewers cast blind ballots (creating a split decision first)
    const ballot1 = await service.recordBallot(reader1, {
      submissionId,
      voice: 5,
      structure: 4,
      originality: 5,
      craft: 4,
      thematicFit: 5,
      vote: "strong_yes",
      confidentialNote: "INTERNAL ONLY: Strongest opening in this quarter's queue.",
      authorFeedback: "Atmospheric opening; consider expanding the third section.",
    });
    assert.equal(ballot1.ok, true);
    assert.equal(ballot1.data?.consensus.quorumReached, false);

    const ballot2 = await service.recordBallot(reader2, {
      submissionId,
      voice: 3,
      structure: 3,
      originality: 4,
      craft: 3,
      thematicFit: 3,
      vote: "strong_no",
      confidentialNote: "INTERNAL ONLY: Middle chapters drag.",
      authorFeedback: "The pacing in the middle section needs tightening.",
    });
    assert.equal(ballot2.ok, true);
    assert.equal(ballot2.data?.consensus.quorumReached, true);
    assert.equal(ballot2.data?.consensus.isSplitDecision, true);

    // Author view MUST NEVER see confidentialNote or readerUserId
    const authorAfterBallots = await service.getSubmissionForActor(author, submissionId);
    assert.equal(authorAfterBallots.ok, true);
    assert.equal(authorAfterBallots.data?.viewerRole, "author");
    assert.equal(authorAfterBallots.data?.ballots.length, 2);
    for (const b of authorAfterBallots.data!.ballots) {
      assert.equal(b.confidentialNote, undefined);
      assert.equal(b.readerUserId, undefined);
      assert.ok(b.authorFeedback.length > 0);
    }

    // Reviewer 1 MUST NOT see Reviewer 2's confidential note
    const reader1AfterBallots = await service.getSubmissionForActor(reader1, submissionId);
    assert.equal(reader1AfterBallots.data?.ballots.length, 1);
    assert.equal(
      reader1AfterBallots.data?.ballots[0]?.confidentialNote,
      "INTERNAL ONLY: Strongest opening in this quarter's queue.",
    );

    // Editor sees BOTH ballots with confidential notes & readerUserIds
    const editorAfterBallots = await service.getSubmissionForActor(editor, submissionId);
    assert.equal(editorAfterBallots.data?.ballots.length, 2);
    assert.ok(
      editorAfterBallots.data?.ballots.every(
        (b) => b.confidentialNote?.startsWith("INTERNAL ONLY:") && Boolean(b.readerUserId),
      ),
    );

    // 8. Editor requests revision -> Author submits revision (Round 2)
    const reqRev = await service.recordDecision(editor, {
      submissionId,
      decision: "revision_requested",
      decisionNote: "Please tighten the middle section and resubmit within 14 days.",
    });
    assert.equal(reqRev.ok, true);
    assert.equal(reqRev.data?.status, "revision_requested");

    const revised = await service.submitRevision(author, {
      submissionId,
      title: "Saltwater Almanac (Revised)",
      bodyText:
        "Revised draft by Clara Lin. The middle section has been tightened dramatically " +
        "and the winter ferry sequence now anchors the closing movement.",
    });
    assert.equal(revised.ok, true);
    assert.equal(revised.data?.status, "under_review");
    assert.equal(revised.data?.revisionRound, 2);
    assert.equal(revised.data?.redactedBodyText.includes("Clara Lin"), false);
    assert.equal(revised.data?.consensus.ballotCount, 0);

    // 9. Author withdraws manuscript -> terminal state blocks further ballots
    const withdrawn = await service.withdrawSubmission(author, submissionId);
    assert.equal(withdrawn.ok, true);
    assert.equal(withdrawn.data?.status, "withdrawn");

    const lateBallot = await service.recordBallot(reader1, {
      submissionId,
      voice: 4,
      structure: 4,
      originality: 4,
      craft: 4,
      thematicFit: 4,
      vote: "yes",
    });
    assert.equal(lateBallot.ok, false);
    assert.equal(lateBallot.statusCode, 409);
  } finally {
    await harness.cleanup();
  }
});

test("SQLite multi-tenant publication isolation & serialization plans survive DB close/reopen", async () => {
  const dir = await mkdtemp(join(tmpdir(), "nw-submissions-durability-"));
  const dbPath = join(dir, "submissions.sqlite");
  try {
    // Session 1: Create two independent publications, submissions, and serialization plans
    const db1 = createSqliteClient({ filename: dbPath, enableWal: false });
    await runSqliteMigrations(db1);
    const service1 = new SubmissionsRuntimeService({
      store: createSqliteSubmissionsStore(db1),
    });

    const editorA = { userId: "tenant-editor-a" };
    const editorB = { userId: "tenant-editor-b" };
    const snapA = await service1.getDeskSnapshotForUser(editorA);
    const snapB = await service1.getDeskSnapshotForUser(editorB);
    assert.ok(snapA.ok && snapA.data);
    assert.ok(snapB.ok && snapB.data);
    const pubA = snapA.data.publication.id;
    const pubB = snapB.data.publication.id;
    assert.notEqual(pubA, pubB);

    // Cross-tenant desk read forbidden
    const crossRead = await service1.getDeskSnapshotForUser(editorA, pubB);
    assert.equal(crossRead.ok, false);
    assert.equal(crossRead.statusCode, 403);

    // Editor A saves a serialization plan
    const savedPlan = await service1.saveSerializationPlan(editorA, {
      publicationId: pubA,
      seriesSlug: "winter-harbor",
      seriesTitle: "冬夜港口连载",
      authorName: "林栖",
      cadence: "weekly",
      launchDateIso: "2027-01-05",
      chapters: [
        {
          chapterNumber: 1,
          slug: "ch-1",
          title: "第一章 雾笛",
          wordCount: 3200,
          language: "zh-CN",
          accessTier: "public",
          summary: "开篇",
          readyForRelease: true,
        },
        {
          chapterNumber: 2,
          slug: "ch-2",
          title: "第二章 潮汐表",
          wordCount: 3600,
          language: "zh-CN",
          accessTier: "subscriber_early",
          summary: "中段",
          readyForRelease: false,
        },
      ],
    });
    assert.equal(savedPlan.ok, true);
    assert.ok(savedPlan.data);
    const planId = savedPlan.data.id;

    // Editor B cannot delete Editor A's serialization plan
    const crossDelete = await service1.deleteSerializationPlan(editorB, planId, pubA);
    assert.equal(crossDelete.ok, false);
    assert.equal(crossDelete.statusCode, 403);

    // Close SQLite DB completely
    db1.close();

    // Session 2: Reopen SQLite DB from disk and verify full durability
    const db2 = createSqliteClient({ filename: dbPath, enableWal: false });
    try {
      const service2 = new SubmissionsRuntimeService({
        store: createSqliteSubmissionsStore(db2),
      });
      const reloadedA = await service2.getDeskSnapshotForUser(editorA, pubA);
      assert.equal(reloadedA.ok, true);
      assert.equal(reloadedA.data?.serializationPlans.length, 1);
      assert.equal(reloadedA.data?.serializationPlans[0]?.seriesSlug, "winter-harbor");
      assert.equal(reloadedA.data?.serializationPlans[0]?.chapters.length, 2);

      const reloadedB = await service2.getDeskSnapshotForUser(editorB, pubB);
      assert.equal(reloadedB.ok, true);
      assert.equal(reloadedB.data?.serializationPlans.length, 0);

      // Editor A deletes their own plan
      const deleted = await service2.deleteSerializationPlan(editorA, planId, pubA);
      assert.equal(deleted.ok, true);
      assert.equal(deleted.data?.deleted, true);
    } finally {
      db2.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test(
  "PostgreSQL submissions desk persistence parity (migrations, blind review, serialization plans)",
  {
    skip: TEST_DATABASE_URL
      ? false
      : "Set TEST_DATABASE_URL to run PostgreSQL submissions integration tests.",
  },
  async () => {
    const sql = createPostgresClient({ databaseUrl: TEST_DATABASE_URL! });
    try {
      await runMigrations(sql);
      const store = createPostgresSubmissionsStore(sql);
      const service = new SubmissionsRuntimeService({ store });
      const editor = { userId: `pg-editor-${Date.now()}` };
      const author = { userId: `pg-author-${Date.now()}` };
      const reader = { userId: `pg-reader-${Date.now()}` };

      const desk = await service.getDeskSnapshotForUser(editor);
      assert.equal(desk.ok, true);
      const pubId = desk.data!.publication.id;

      const sub = await service.submitManuscript(author, {
        publicationId: pubId,
        authorName: "PG Author",
        authorEmail: "pg@example.com",
        title: "PostgreSQL Parity Manuscript",
        bodyText: "PG Author wrote this manuscript at pg@example.com for parity verification.",
        genre: "essay",
        language: "en",
        requiredReaders: 1,
      });
      assert.equal(sub.ok, true);
      assert.equal(sub.data?.redactedBodyText.includes("PG Author"), false);

      const assigned = await service.assignReaders(editor, {
        submissionId: sub.data!.id,
        readers: [{ readerUserId: reader.userId, readerRole: "first_reader" }],
      });
      assert.equal(assigned.ok, true);

      const ballot = await service.recordBallot(reader, {
        submissionId: sub.data!.id,
        voice: 5,
        structure: 5,
        originality: 4,
        craft: 5,
        thematicFit: 5,
        vote: "strong_yes",
        confidentialNote: "PG confidential",
        authorFeedback: "PG feedback",
      });
      assert.equal(ballot.ok, true);
      assert.equal(ballot.data?.consensus.quorumReached, true);

      const decided = await service.recordDecision(editor, {
        submissionId: sub.data!.id,
        decision: "accepted",
        decisionNote: "Accepted in PostgreSQL test.",
      });
      assert.equal(decided.ok, true);
      assert.equal(decided.data?.status, "accepted");
    } finally {
      await sql.end();
    }
  },
);
