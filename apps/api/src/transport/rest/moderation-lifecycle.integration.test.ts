import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createApiServer } from "../../server.ts";
import { signAccessToken } from "../../security/authentication.ts";
import { createSqliteClient, runSqliteMigrations } from "../../persistence/sqlite.ts";
import { createSqliteStore } from "../../persistence/sqlite-store.ts";

/**
 * Full-lifecycle moderation integration test backed by a real SQLite database
 * (real migrations including 0028_moderation.sql + real createSqliteStore +
 * real createApiServer).
 *
 * Proves:
 * 1. Default-off (`MODERATION_ENABLED=false`) refuses moderation endpoints with
 *    503 MODERATION_UNAVAILABLE and never interferes with public reads.
 * 2. Enabled mode (`MODERATION_ENABLED=true`) runs the complete end-to-end flow:
 *    publish -> report -> no auto-sanction -> admin visibility_hold ->
 *    public read hidden while author still sees own work -> subject notice &
 *    appeal -> original reviewer blocked (403) -> independent reviewer reverses
 *    -> hold released in SQLite.
 */

const editorState = (text: string) => ({
  root: {
    children: [
      {
        children: [{ detail: 0, format: 0, mode: "normal", style: "", text, type: "text", version: 1 }],
        direction: null,
        format: "",
        indent: 0,
        type: "paragraph",
        version: 1,
      },
    ],
    direction: null,
    format: "",
    indent: 0,
    type: "root",
    version: 1,
  },
});

async function withRealSqliteApi(
  envOverrides: Record<string, string>,
  run: (ctx: {
    baseUrl: string;
    headers(subject: string, idempotencyKey?: string): Record<string, string>;
    call(
      path: string,
      init?: RequestInit,
    ): Promise<{ status: number; body: Record<string, unknown>; cacheControl: string }>;
  }) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "no-wave-mod-lifecycle-"));
  const dbPath = join(dir, "test.sqlite");
  const secret = randomBytes(32).toString("hex");
  const env: Record<string, string> = {
    AUTH_JWT_SECRET: secret,
    AUTH_JWT_ISSUER: "https://auth.example.test",
    AUTH_JWT_AUDIENCE: "no-wave-api",
    ...envOverrides,
  };

  const client = await createSqliteClient({ filename: dbPath });
  await runSqliteMigrations(client);
  const store = createSqliteStore(client);

  const server = createApiServer({
    store: {
      ...store,
      consumeRateLimit: async () => ({
        allowed: true,
        resetAt: new Date(Date.now() + 60_000).toISOString(),
      }),
    },
    env,
    logger: () => {},
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const baseUrl = `http://127.0.0.1:${address.port}/api/v1`;

  const headers = (subject: string, idempotencyKey?: string): Record<string, string> => {
    const now = Math.floor(Date.now() / 1000);
    return {
      authorization: `Bearer ${signAccessToken({
        subject,
        tokenId: randomUUID(),
        sessionId: randomUUID(),
        issuedAt: now,
        expiresAt: now + 300,
        env,
      })}`,
      "content-type": "application/json",
      ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
    };
  };

  const call = async (path: string, init: RequestInit = {}) => {
    const response = await fetch(baseUrl + path, init);
    const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    return {
      status: response.status,
      body,
      cacheControl: response.headers.get("cache-control") ?? "",
    };
  };

  try {
    await run({ baseUrl, headers, call });
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test("real SQLite moderation stays strictly off by default (503) and leaves public reads intact", async () => {
  const author = `author-${randomUUID()}`;
  const reporter = `reporter-${randomUUID()}`;
  const slug = `default-off-${randomUUID().slice(0, 8)}`;

  await withRealSqliteApi({ MODERATION_ENABLED: "false" }, async ({ headers, call }) => {
    const created = await call("/articles", {
      method: "POST",
      headers: headers(author),
      body: JSON.stringify({
        slug,
        title: "默认关闭审核测试文稿",
        locale: "zh-CN",
        workType: "other",
        publish: true,
        editorState: editorState("正文内容。"),
      }),
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const articleId = String((created.body.data as Record<string, unknown>).id);

    const report = await call("/reports", {
      method: "POST",
      headers: headers(reporter, "off-report-1"),
      body: JSON.stringify({ targetType: "article", targetId: articleId, reason: "harassment" }),
    });
    assert.equal(report.status, 503);
    assert.equal((report.body.error as Record<string, unknown>).code, "MODERATION_UNAVAILABLE");
    assert.match(report.cacheControl, /no-store/i);

    const adminQueue = await call("/admin/moderation/cases", { headers: headers(author) });
    assert.equal(adminQueue.status, 503);
    assert.equal((adminQueue.body.error as Record<string, unknown>).code, "MODERATION_UNAVAILABLE");

    const publicRead = await call(`/articles/${slug}?locale=zh-CN`);
    assert.equal(publicRead.status, 200);
  });
});

test("real SQLite full moderation lifecycle: report -> hold -> hidden -> appeal -> independent overturn -> hold released", async () => {
  const author = `author-${randomUUID()}`;
  const reporter = `reporter-${randomUUID()}`;
  const reviewerOne = `reviewer-1-${randomUUID().slice(0, 6)}`;
  const reviewerTwo = `reviewer-2-${randomUUID().slice(0, 6)}`;
  const slug = `lifecycle-${randomUUID().slice(0, 8)}`;

  await withRealSqliteApi(
    {
      MODERATION_ENABLED: "true",
      ADMIN_USER_IDS: `${reviewerOne},${reviewerTwo}`,
    },
    async ({ headers, call }) => {
      // 1. Author publishes a work.
      const created = await call("/articles", {
        method: "POST",
        headers: headers(author),
        body: JSON.stringify({
          slug,
          title: "全链路审核闭环测试",
          locale: "zh-CN",
          workType: "other",
          publish: true,
          editorState: editorState("这是一篇用于验证真实 SQLite 审核闭环的文章。"),
        }),
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const articleId = String((created.body.data as Record<string, unknown>).id);

      // 2. Reader files a report; exact idempotent replay returns the same receipt.
      const reportBody = JSON.stringify({
        targetType: "article",
        targetId: articleId,
        reason: "harassment",
        note: "integration lifecycle check",
      });
      const filed = await call("/reports", {
        method: "POST",
        headers: headers(reporter, "lifecycle-report-1"),
        body: reportBody,
      });
      assert.equal(filed.status, 201, JSON.stringify(filed.body));
      const receipt = filed.body.data as { id: string; caseId: string; status: string };
      assert.equal(receipt.status, "open");
      assert.ok(receipt.caseId);

      const replayed = await call("/reports", {
        method: "POST",
        headers: headers(reporter, "lifecycle-report-1"),
        body: reportBody,
      });
      assert.equal(replayed.status, 201);
      assert.equal((replayed.body.data as { id: string }).id, receipt.id);

      // 3. No automatic sanction: public readers still see the work before admin decision.
      const beforeHold = await call(`/articles/${slug}?locale=zh-CN`);
      assert.equal(beforeHold.status, 200);

      // 4. Reviewer 1 inspects queue and applies visibility_hold.
      const queue = await call("/admin/moderation/cases", { headers: headers(reviewerOne) });
      assert.equal(queue.status, 200);
      const cases = queue.body.data as Array<{ id: string; version: number }>;
      const targetCase = cases.find((entry) => entry.id === receipt.caseId);
      assert.ok(targetCase, "reported case must appear in real SQLite admin queue");

      const decided = await call(`/admin/moderation/cases/${receipt.caseId}/decisions`, {
        method: "POST",
        headers: headers(reviewerOne, "lifecycle-decide-1"),
        body: JSON.stringify({
          action: "visibility_hold",
          reasonCategory: "harassment",
          expectedVersion: targetCase.version,
        }),
      });
      assert.equal(decided.status, 201, JSON.stringify(decided.body));
      const decision = decided.body.data as { id: string; hold: { id: string } | null };
      assert.ok(decision.hold, "visibility_hold must persist an active hold");

      // 5. Public reads now hide the work, while the author still sees it privately.
      const hiddenDetail = await call(`/articles/${slug}?locale=zh-CN`);
      assert.equal(hiddenDetail.status, 404, "held work must return 404 to public readers");

      const hiddenList = await call("/articles?locale=zh-CN&limit=20");
      assert.equal(hiddenList.status, 200);
      const listedIds = (hiddenList.body.data as Array<{ id: string }>).map((item) => item.id);
      assert.equal(listedIds.includes(articleId), false, "held work must be absent from public list");

      const authorOwn = await call("/me/articles?locale=zh-CN", { headers: headers(author) });
      assert.equal(authorOwn.status, 200);
      assert.equal(
        (authorOwn.body.data as Array<{ id: string }>).some((item) => item.id === articleId),
        true,
        "author must still see their held work privately",
      );

      // 6. Subject reads notice (no reporter/note leak, Cache-Control: no-store) and files an appeal.
      const notice = await call(`/me/moderation-decisions/${decision.id}`, { headers: headers(author) });
      assert.equal(notice.status, 200);
      assert.equal((notice.body.data as { appealable: boolean }).appealable, true);
      assert.match(notice.cacheControl, /no-store/i);
      const noticeSerialized = JSON.stringify(notice.body.data);
      assert.equal(noticeSerialized.includes(reporter), false, "notice must not leak reporter identity");
      assert.equal(
        noticeSerialized.includes("integration lifecycle check"),
        false,
        "notice must not leak reporter note",
      );

      const reporterPeek = await call(`/me/moderation-decisions/${decision.id}`, { headers: headers(reporter) });
      assert.equal(reporterPeek.status, 404);

      const appeal = await call(`/me/moderation-decisions/${decision.id}/appeals`, {
        method: "POST",
        headers: headers(author, "lifecycle-appeal-1"),
        body: JSON.stringify({ note: "请求复核并解除可见性暂扣" }),
      });
      assert.equal(appeal.status, 201, JSON.stringify(appeal.body));
      const appealId = String((appeal.body.data as Record<string, unknown>).id);

      // 7. Original reviewer is blocked from resolving their own appeal.
      const selfResolve = await call(`/admin/moderation/appeals/${appealId}/resolutions`, {
        method: "POST",
        headers: headers(reviewerOne, "lifecycle-self-resolve"),
        body: JSON.stringify({ outcome: "upheld" }),
      });
      assert.equal(selfResolve.status, 403);

      // 8. Independent second reviewer reverses the hold.
      const resolved = await call(`/admin/moderation/appeals/${appealId}/resolutions`, {
        method: "POST",
        headers: headers(reviewerTwo, "lifecycle-indep-resolve"),
        body: JSON.stringify({ outcome: "reversed" }),
      });
      assert.equal(resolved.status, 200, JSON.stringify(resolved.body));
      assert.equal((resolved.body.data as { status: string }).status, "reversed");

      // 9. Per ADR 0026 §4, reversing a work's hold releases the hold and leaves
      //    the work as a draft so the author decides when to re-publish.
      const stillDraftPublic = await call(`/articles/${slug}?locale=zh-CN`);
      assert.equal(stillDraftPublic.status, 404, "reversed work stays draft until author republishes");

      const authorAfterReverse = await call("/me/articles?locale=zh-CN", { headers: headers(author) });
      assert.equal(authorAfterReverse.status, 200);
      const authorWork = (authorAfterReverse.body.data as Array<{ id: string; status: string }>).find(
        (item) => item.id === articleId,
      );
      assert.ok(authorWork);
      assert.equal(authorWork.status, "draft", "reversal leaves work in draft state");

      // 10. Author re-publishes; since the hold was released in SQLite, public reads succeed again.
      const republished = await call(`/articles/${articleId}`, {
        method: "PUT",
        headers: headers(author),
        body: JSON.stringify({
          slug,
          title: "全链路审核闭环测试",
          locale: "zh-CN",
          workType: "other",
          publish: true,
          editorState: editorState("这是一篇用于验证真实 SQLite 审核闭环的文章。"),
        }),
      });
      assert.equal(republished.status, 200, JSON.stringify(republished.body));

      const restored = await call(`/articles/${slug}?locale=zh-CN`);
      assert.equal(restored.status, 200, "republishing after hold reversal restores public visibility");
    },
  );
});

test("real SQLite plagiarism/copyright report preserves structured evidence and blocks author republish while hold is active", async () => {
  const originalAuthor = "user_plag_claimant";
  const copier = "user_plag_copier";
  const reviewerOne = "user_plag_rev_1";
  const reviewerTwo = "user_plag_rev_2";

  await withRealSqliteApi(
    {
      MODERATION_ENABLED: "true",
      ADMIN_USER_IDS: `${reviewerOne},${reviewerTwo}`,
    },
    async ({ call, headers }) => {
      const slug = "plagiarism-claim-test";
      const created = await call("/articles", {
        method: "POST",
        headers: headers(copier),
        body: JSON.stringify({
          slug,
          title: "被盗用的长夜纪事",
          locale: "zh-CN",
          workType: "other",
          publish: true,
          editorState: editorState("未经授权搬运的全文段落。"),
        }),
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const articleId = String((created.body.data as Record<string, unknown>).id);

      const structuredNote = [
        "[COPYRIGHT_CLAIM]",
        "claimant_role: author",
        "original_work: 《长夜纪事》",
        "original_source: https://example.org/works/long-night",
        "[/COPYRIGHT_CLAIM]",
        "",
        "正文与本人 2024 年首发文章逐字雷同。",
      ].join("\n");

      const report = await call("/reports", {
        method: "POST",
        headers: headers(originalAuthor, "plag-report-1"),
        body: JSON.stringify({
          targetType: "article",
          targetId: articleId,
          reason: "copyright_or_privacy",
          note: structuredNote,
        }),
      });
      assert.equal(report.status, 201, JSON.stringify(report.body));
      const caseId = String((report.body.data as Record<string, unknown>).caseId);

      // Reviewer inspects the case and sees the exact structured plagiarism evidence.
      const detail = await call(`/admin/moderation/cases/${caseId}`, {
        headers: headers(reviewerOne),
      });
      assert.equal(detail.status, 200, JSON.stringify(detail.body));
      const detailData = detail.body.data as {
        version: number;
        reports: Array<{ reason: string; note: string | null }>;
      };
      assert.equal(detailData.reports[0]?.reason, "copyright_or_privacy");
      assert.equal(detailData.reports[0]?.note, structuredNote);

      // Reviewer places a visibility_hold for privacy_or_copyright.
      const decided = await call(`/admin/moderation/cases/${caseId}/decisions`, {
        method: "POST",
        headers: headers(reviewerOne, "plag-decide-1"),
        body: JSON.stringify({
          action: "visibility_hold",
          reasonCategory: "privacy_or_copyright",
          expectedVersion: detailData.version,
        }),
      });
      assert.equal(decided.status, 201, JSON.stringify(decided.body));
      const decisionData = decided.body.data as { id: string; reasonCategory: string };
      assert.equal(decisionData.reasonCategory, "privacy_or_copyright");

      const subjectNotice = await call(`/me/moderation-decisions/${decisionData.id}`, {
        headers: headers(copier),
      });
      assert.equal(subjectNotice.status, 200, JSON.stringify(subjectNotice.body));
      const noticeData = subjectNotice.body.data as { reasonLabel: string };
      assert.match(noticeData.reasonLabel, /剽窃|著作权/);

      // Public read is hidden while hold is active.
      const hidden = await call(`/articles/${slug}?locale=zh-CN`);
      assert.equal(hidden.status, 404);

      // Copier cannot bypass an active copyright hold by re-publishing the article.
      const bypassAttempt = await call(`/articles/${articleId}`, {
        method: "PUT",
        headers: headers(copier),
        body: JSON.stringify({
          slug,
          title: "被盗用的长夜纪事",
          locale: "zh-CN",
          workType: "other",
          publish: true,
          editorState: editorState("试图绕过版权暂扣重新发布。"),
        }),
      });
      assert.equal(bypassAttempt.status, 409, "active copyright hold must block republish bypass");
      assert.equal((await call(`/articles/${slug}?locale=zh-CN`)).status, 404);
    },
  );
});
