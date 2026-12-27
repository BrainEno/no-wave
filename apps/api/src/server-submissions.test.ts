/**
 * Full HTTP Server Integration Tests for Editorial Submissions,
 * Double-Blind Peer Review, and Serialization Desk (`/api/v1/me/submissions/*`).
 */

import assert from "node:assert/strict";
import test from "node:test";
import { SubmissionsRuntimeService } from "./application/submissions-runtime-service.ts";
import { attachSubmissionsDesk } from "./infrastructure/submissions-desk-runtime.ts";
import { createSqliteStore } from "./persistence/sqlite-store.ts";
import { createSqliteClient, runSqliteMigrations } from "./persistence/sqlite.ts";
import { createSqliteSubmissionsStore } from "./persistence/submissions-store.ts";
import { createApiServer } from "./server.ts";
import { authEnv, signedToken } from "./test-support/rest-server-harness.ts";

async function withSubmissionsApiServer(
  fn: (ctx: { baseUrl: string }) => Promise<void>,
): Promise<void> {
  const db = createSqliteClient({ filename: ":memory:", enableWal: false });
  await runSqliteMigrations(db);
  const store = createSqliteStore(db);
  const env: NodeJS.ProcessEnv = { ...authEnv };
  const desk = new SubmissionsRuntimeService({
    store: createSqliteSubmissionsStore(db),
  });
  attachSubmissionsDesk(env, desk);
  const server = createApiServer({ env, store });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await fn({ baseUrl });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  }
}

test("Submissions HTTP API enforces auth, blind PII isolation, full review workflow, and serialization CRUD", async () => {
  await withSubmissionsApiServer(async ({ baseUrl }) => {
    const editorToken = signedToken("http-editor-1");
    const authorToken = signedToken("http-author-1");
    const readerToken = signedToken("http-reader-1");
    const outsiderToken = signedToken("http-outsider-1");

    // 1. Unauthenticated requests return 401
    const unauthDesk = await fetch(`${baseUrl}/api/v1/me/submissions/desk`);
    assert.equal(unauthDesk.status, 401);

    const unauthCreate = await fetch(`${baseUrl}/api/v1/me/submissions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Nope" }),
    });
    assert.equal(unauthCreate.status, 401);

    // 2. Editor loads desk -> 200 with provisioned publication
    const deskRes = await fetch(`${baseUrl}/api/v1/me/submissions/desk`, {
      headers: { authorization: `Bearer ${editorToken}` },
    });
    assert.equal(deskRes.status, 200);
    assert.ok((deskRes.headers.get("cache-control") ?? "").includes("no-store"));
    const deskJson = (await deskRes.json()) as {
      data: { publication: { id: string }; editorialQueue: unknown[] };
    };
    const publicationId = deskJson.data.publication.id;
    assert.equal(deskJson.data.editorialQueue.length, 0);

    // 3. Author submits manuscript via POST /api/v1/me/submissions
    const createRes = await fetch(`${baseUrl}/api/v1/me/submissions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${authorToken}`,
        "content-type": "application/json",
        "idempotency-key": "http-idem-1",
      },
      body: JSON.stringify({
        publicationId,
        authorName: "Lin Zhao",
        authorEmail: "lin.zhao@harbor.org",
        authorHandle: "@linzhao",
        authorAffiliation: "Blue Pier Studio",
        title: "Nocturne for Two Ferries",
        bodyText:
          "Written by Lin Zhao (lin.zhao@harbor.org, @linzhao) at Blue Pier Studio. " +
          "Two ferries crossed the winter channel without sounding their horns.",
        genre: "fiction",
        language: "en",
        requiredReaders: 1,
      }),
    });
    assert.equal(createRes.status, 201);
    const createdJson = (await createRes.json()) as {
      data: { id: string; redactedBodyText: string; status: string };
    };
    const submissionId = createdJson.data.id;
    assert.equal(createdJson.data.status, "received");
    assert.equal(createdJson.data.redactedBodyText.includes("Lin Zhao"), false);

    // 4. Editor assigns reader via POST /api/v1/me/submissions/:id/assign
    const assignRes = await fetch(`${baseUrl}/api/v1/me/submissions/${submissionId}/assign`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${editorToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        readers: [
          {
            readerUserId: "http-reader-1",
            readerRole: "first_reader",
            readerAffiliation: "North Quay",
          },
        ],
      }),
    });
    assert.equal(assignRes.status, 200);

    // 5. Blind reader fetches GET /api/v1/me/submissions/:id -> zero author PII
    const readerGet = await fetch(`${baseUrl}/api/v1/me/submissions/${submissionId}`, {
      headers: { authorization: `Bearer ${readerToken}` },
    });
    assert.equal(readerGet.status, 200);
    const readerText = await readerGet.text();
    assert.equal(readerText.includes("Lin Zhao"), false);
    assert.equal(readerText.includes("lin.zhao@harbor.org"), false);
    assert.equal(readerText.includes("Blue Pier Studio"), false);

    // 6. Outsider gets 403
    const outsiderGet = await fetch(`${baseUrl}/api/v1/me/submissions/${submissionId}`, {
      headers: { authorization: `Bearer ${outsiderToken}` },
    });
    assert.equal(outsiderGet.status, 403);

    // 7. Blind reader casts ballot -> 200
    const ballotRes = await fetch(`${baseUrl}/api/v1/me/submissions/${submissionId}/ballots`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${readerToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        voice: 5,
        structure: 4,
        originality: 5,
        craft: 4,
        thematicFit: 5,
        vote: "strong_yes",
        confidentialNote: "SECRET_EDITOR_MEMO_991",
        authorFeedback: "Sharp imagery throughout.",
      }),
    });
    assert.equal(ballotRes.status, 200);

    // 8. Author fetches submission -> NEVER sees SECRET_EDITOR_MEMO_991
    const authorGet = await fetch(`${baseUrl}/api/v1/me/submissions/${submissionId}`, {
      headers: { authorization: `Bearer ${authorToken}` },
    });
    assert.equal(authorGet.status, 200);
    const authorText = await authorGet.text();
    assert.equal(authorText.includes("SECRET_EDITOR_MEMO_991"), false);
    assert.equal(authorText.includes("Sharp imagery throughout."), true);

    // 9. Editor records decision -> 200 accepted
    const decisionRes = await fetch(`${baseUrl}/api/v1/me/submissions/${submissionId}/decision`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${editorToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        decision: "accepted",
        decisionNote: "Delighted to accept this story for Issue 12.",
      }),
    });
    assert.equal(decisionRes.status, 200);
    const decisionJson = (await decisionRes.json()) as { data: { status: string } };
    assert.equal(decisionJson.data.status, "accepted");

    // 10. Editor saves and deletes a serialization plan
    const savePlanRes = await fetch(`${baseUrl}/api/v1/me/submissions/serializations`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${editorToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        publicationId,
        seriesSlug: "ferry-chronicles",
        seriesTitle: "Ferry Chronicles",
        authorName: "Lin Zhao",
        cadence: "biweekly",
        launchDateIso: "2027-02-01",
        chapters: [
          {
            chapterNumber: 1,
            slug: "ch-01",
            title: "Chapter 1",
            wordCount: 2800,
            language: "en",
            accessTier: "public",
            summary: "Opening crossing",
            readyForRelease: true,
          },
        ],
      }),
    });
    assert.equal(savePlanRes.status, 200);
    const savedPlanJson = (await savePlanRes.json()) as { data: { id: string } };
    const planId = savedPlanJson.data.id;

    // Outsider cannot delete plan
    const outsiderDel = await fetch(
      `${baseUrl}/api/v1/me/submissions/serializations/${planId}?publicationId=${encodeURIComponent(publicationId)}`,
      {
        method: "DELETE",
        headers: { authorization: `Bearer ${outsiderToken}` },
      },
    );
    assert.equal(outsiderDel.status, 403);

    // Editor deletes plan -> 200
    const delPlanRes = await fetch(
      `${baseUrl}/api/v1/me/submissions/serializations/${planId}?publicationId=${encodeURIComponent(publicationId)}`,
      {
        method: "DELETE",
        headers: { authorization: `Bearer ${editorToken}` },
      },
    );
    assert.equal(delPlanRes.status, 200);
  });
});

test("Submissions HTTP API enforces editor self-review COI, terminal decision immutability, and revision round-trip", async () => {
  await withSubmissionsApiServer(async ({ baseUrl }) => {
    const editorToken = signedToken("coi-editor-1");
    const authorToken = signedToken("coi-author-1");
    const outsiderToken = signedToken("coi-outsider-1");

    // 1. Provision editor publication
    const deskRes = await fetch(`${baseUrl}/api/v1/me/submissions/desk`, {
      headers: { authorization: `Bearer ${editorToken}` },
    });
    assert.equal(deskRes.status, 200);
    const deskJson = (await deskRes.json()) as { data: { publication: { id: string } } };
    const publicationId = deskJson.data.publication.id;

    // 2. Editor submits own manuscript -> cannot cast a review ballot on own work (409 COI_SELF_REVIEW)
    const selfSubRes = await fetch(`${baseUrl}/api/v1/me/submissions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${editorToken}`,
        "content-type": "application/json",
        "idempotency-key": "coi-self-1",
      },
      body: JSON.stringify({
        publicationId,
        authorName: "Editor Author",
        title: "Self-Submitted Essay",
        bodyText: "An essay submitted by the publication owner to verify self-review COI blocking.",
        genre: "essay",
        language: "en",
      }),
    });
    assert.equal(selfSubRes.status, 201);
    const selfSubId = ((await selfSubRes.json()) as { data: { id: string } }).data.id;

    const selfBallotRes = await fetch(`${baseUrl}/api/v1/me/submissions/${selfSubId}/ballots`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${editorToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        voice: 5,
        structure: 5,
        originality: 5,
        craft: 5,
        thematicFit: 5,
        vote: "strong_yes",
      }),
    });
    assert.equal(selfBallotRes.status, 409);
    const selfBallotJson = (await selfBallotRes.json()) as { error: { code: string } };
    assert.equal(selfBallotJson.error.code, "COI_SELF_REVIEW");

    // 3. External author submits -> editor requests revision -> author resubmits -> editor accepts -> second decision rejected (409 SUBMISSION_TERMINAL)
    const extSubRes = await fetch(`${baseUrl}/api/v1/me/submissions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${authorToken}`,
        "content-type": "application/json",
        "idempotency-key": "coi-ext-1",
      },
      body: JSON.stringify({
        publicationId,
        authorName: "Su Qing",
        authorEmail: "su.qing@example.org",
        title: "Winter Ferry",
        bodyText: "Draft one by Su Qing (su.qing@example.org) crossing the fogged harbor.",
        genre: "fiction",
        language: "en",
      }),
    });
    assert.equal(extSubRes.status, 201);
    const extSubId = ((await extSubRes.json()) as { data: { id: string } }).data.id;

    const reqRevRes = await fetch(`${baseUrl}/api/v1/me/submissions/${extSubId}/decision`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${editorToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        decision: "revision_requested",
        decisionNote: "Please tighten the closing stanza.",
      }),
    });
    assert.equal(reqRevRes.status, 200);

    // Outsider cannot submit revision
    const outsiderRev = await fetch(`${baseUrl}/api/v1/me/submissions/${extSubId}/revisions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${outsiderToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        bodyText: "Unauthorized revision attempt that must be rejected with 403.",
      }),
    });
    assert.equal(outsiderRev.status, 403);

    // Author submits revision -> revisionRound becomes 2, status returns to under_review, PII redacted
    const revRes = await fetch(`${baseUrl}/api/v1/me/submissions/${extSubId}/revisions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${authorToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        bodyText: "Revised manuscript by Su Qing (su.qing@example.org) with a sharper ending.",
      }),
    });
    assert.equal(revRes.status, 200);
    const revJson = (await revRes.json()) as {
      data: { revisionRound: number; status: string; redactedBodyText: string };
    };
    assert.equal(revJson.data.revisionRound, 2);
    assert.equal(revJson.data.status, "under_review");
    assert.equal(revJson.data.redactedBodyText.includes("Su Qing"), false);
    assert.equal(revJson.data.redactedBodyText.includes("su.qing@example.org"), false);

    // Editor accepts -> 200
    const acceptRes = await fetch(`${baseUrl}/api/v1/me/submissions/${extSubId}/decision`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${editorToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        decision: "accepted",
        decisionNote: "Accepted for the spring issue.",
      }),
    });
    assert.equal(acceptRes.status, 200);

    // Attempting to overwrite finalized accepted decision -> 409 SUBMISSION_TERMINAL
    const overwriteRes = await fetch(`${baseUrl}/api/v1/me/submissions/${extSubId}/decision`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${editorToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        decision: "declined",
        decisionNote: "Should not overwrite an accepted decision.",
      }),
    });
    assert.equal(overwriteRes.status, 409);
    const overwriteJson = (await overwriteRes.json()) as { error: { code: string } };
    assert.equal(overwriteJson.error.code, "SUBMISSION_TERMINAL");
  });
});
