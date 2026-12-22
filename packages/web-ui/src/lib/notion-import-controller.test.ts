import assert from "node:assert/strict";
import test from "node:test";
import {
  createNotionImportController,
  notionImportFailureMessage,
  type NotionImportFileLike,
} from "./notion-import-controller.ts";

function makeBundle(pages: { id: string; title: string; published?: boolean; date?: string }[]) {
  return {
    version: 1,
    database: { id: "db-1", title: "测试文库" },
    pages: pages.map((page) => ({
      id: page.id,
      properties: {
        Title: page.title,
        Published: page.published ?? true,
        ...(page.date ? { Date: page.date } : {}),
      },
      blocks: [
        {
          type: "paragraph",
          paragraph: { rich_text: [{ plain_text: `正文：${page.title}` }] },
        },
      ],
    })),
  };
}

function jsonFile(name: string, payload: unknown, sizeOverride?: number): NotionImportFileLike {
  const text = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(text);
  return {
    name,
    size: sizeOverride ?? bytes.byteLength,
    text: async () => text,
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  };
}

function makeReport(
  pages: { externalId: string; title: string; action?: "create" | "update" | "skip"; articleId?: string | null }[],
  options: { applied?: boolean; planToken?: string } = {},
) {
  const applied = options.applied ?? false;
  const rows = pages.map((page) => ({
    externalId: page.externalId,
    locale: "zh-CN",
    title: page.title,
    slug: page.externalId,
    action: page.action ?? "create",
    articleId: page.articleId ?? null,
    detail: "",
    issues: [],
  }));
  return {
    applied,
    database: { id: "db-1", title: "测试文库" },
    ...(applied ? {} : { planToken: options.planToken ?? "plan-token-1" }),
    summary: {
      total: rows.length,
      create: rows.filter((r) => r.action === "create").length,
      update: rows.filter((r) => r.action === "update").length,
      unchanged: 0,
      skip: rows.filter((r) => r.action === "skip").length,
      reject: 0,
    },
    pages: rows,
  };
}

test("chooseFiles loads JSON bundle, selects all pages, and rejects oversized or unsupported files", async () => {
  const controller = createNotionImportController();
  const bundle = makeBundle([
    { id: "p1", title: "第一篇" },
    { id: "p2", title: "第二篇" },
  ]);

  await controller.chooseFiles([jsonFile("export.json", bundle)]);
  assert.equal(controller.getState().tab, "file");
  assert.equal(controller.getState().pageCount, 2);
  assert.deepEqual([...controller.getState().selected], [0, 1]);
  assert.equal(controller.getState().error, "");

  await controller.chooseFiles([jsonFile("huge.json", bundle, 9 * 1024 * 1024)]);
  assert.match(controller.getState().error, /8 MB/);
  assert.equal(controller.getState().bundle, null);

  await controller.chooseFiles([jsonFile("notes.txt", {})]);
  assert.match(controller.getState().error, /notes\.txt/);
});

test("late dry-run response after selection change never overwrites newer selection", async () => {
  let resolveFirst!: (response: Response) => void;
  let firstSignal: AbortSignal | undefined;
  let calls = 0;

  const controller = createNotionImportController({
    fetchImpl: async (_input, init) => {
      calls += 1;
      if (calls === 1) {
        firstSignal = init?.signal ?? undefined;
        // Deliberately ignore AbortSignal and resolve later with stale selection A.
        return new Promise<Response>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Response.json({
        data: makeReport([{ externalId: "p2", title: "第二篇" }], {
          planToken: "fresh-token",
        }),
      });
    },
  });

  const bundle = makeBundle([
    { id: "p1", title: "第一篇" },
    { id: "p2", title: "第二篇" },
  ]);
  await controller.chooseFiles([jsonFile("export.json", bundle)]);

  // Start dry-run for selection {0, 1}.
  const firstPlan = controller.plan(new Set([0, 1]));
  await Promise.resolve();

  // Author changes selection to {1} before first dry-run completes.
  controller.changeSelection(new Set([1]));
  assert.equal(firstSignal?.aborted, true, "stale request signal must be aborted");
  assert.deepEqual([...controller.getState().selected], [1]);
  assert.equal(controller.getState().batches, null);
  assert.equal(controller.getState().busy, null);

  // Now the stale network response arrives late.
  resolveFirst(
    Response.json({
      data: makeReport(
        [
          { externalId: "p1", title: "第一篇" },
          { externalId: "p2", title: "第二篇" },
        ],
        { planToken: "stale-token" },
      ),
    }),
  );
  await firstPlan;

  // Stale response must NOT have written batches or altered selection.
  assert.deepEqual([...controller.getState().selected], [1]);
  assert.equal(controller.getState().batches, null);

  // Planning the new selection succeeds cleanly with the fresh token.
  await controller.plan(new Set([1]));
  assert.equal(controller.getState().batches?.length, 1);
  assert.equal(controller.getState().batches?.[0]?.report?.planToken, "fresh-token");
});

test("late dry-run response after switching files or calling another() is discarded", async () => {
  let resolveStale!: (response: Response) => void;
  const controller = createNotionImportController({
    fetchImpl: async () =>
      new Promise<Response>((resolve) => {
        resolveStale = resolve;
      }),
  });

  await controller.chooseFiles([
    jsonFile("first.json", makeBundle([{ id: "p1", title: "旧文件" }])),
  ]);
  const stalePlan = controller.plan(new Set([0]));
  await Promise.resolve();

  controller.another();
  assert.equal(controller.getState().bundle, null);
  assert.equal(controller.getState().batches, null);

  resolveStale(
    Response.json({
      data: makeReport([{ externalId: "p1", title: "旧文件" }]),
    }),
  );
  await stalePlan;

  assert.equal(controller.getState().bundle, null);
  assert.equal(controller.getState().batches, null);
  assert.equal(controller.getState().busy, null);
});

test("applyAll sends planToken, replans once on IMPORT_PLAN_INVALID without auto-writing, and stops on repeated refusal", async () => {
  const requests: Record<string, unknown>[] = [];
  let applyAttempt = 0;

  const controller = createNotionImportController({
    fetchImpl: async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      requests.push(body);
      if (body.apply === true) {
        applyAttempt += 1;
        return Response.json(
          { error: { code: "IMPORT_PLAN_INVALID", message: "expired" } },
          { status: 409 },
        );
      }
      return Response.json({
        data: makeReport([{ externalId: "p1", title: "第一篇" }], {
          planToken: `token-${requests.length}`,
        }),
      });
    },
  });

  await controller.chooseFiles([
    jsonFile("export.json", makeBundle([{ id: "p1", title: "第一篇" }])),
  ]);
  await controller.plan(new Set([0]));
  assert.equal(controller.getState().batches?.[0]?.report?.planToken, "token-1");

  // First apply receives IMPORT_PLAN_INVALID -> controller automatically replans ONCE and waits for fresh confirm.
  await controller.applyAll();
  assert.equal(applyAttempt, 1);
  assert.equal(controller.getState().batches?.[0]?.replanned, true);
  assert.equal(controller.getState().batches?.[0]?.report?.applied, false);
  assert.equal(controller.getState().batches?.[0]?.report?.planToken, "token-3");
  assert.match(controller.getState().batches?.[0]?.error ?? "", /已自动重新试跑/);

  // Second apply with IMPORT_PLAN_INVALID must NOT auto-replan a second time and clears planToken.
  await controller.applyAll();
  assert.equal(applyAttempt, 2);
  assert.equal(controller.getState().batches?.[0]?.report?.planToken, undefined);
  assert.match(controller.getState().batches?.[0]?.error ?? "", /写入失败/);
});

test("429 rate-limit waits Retry-After seconds and retries; stop() halts the countdown", async () => {
  let attempts = 0;
  const sleeps: number[] = [];

  const controller = createNotionImportController({
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    fetchImpl: async () => {
      attempts += 1;
      if (attempts === 1) {
        return new Response(JSON.stringify({ error: { code: "RATE_LIMITED" } }), {
          status: 429,
          headers: { "content-type": "application/json", "retry-after": "2" },
        });
      }
      return Response.json({
        data: makeReport([{ externalId: "p1", title: "第一篇" }]),
      });
    },
  });

  await controller.chooseFiles([
    jsonFile("export.json", makeBundle([{ id: "p1", title: "第一篇" }])),
  ]);
  await controller.plan(new Set([0]));
  assert.equal(attempts, 2);
  assert.deepEqual(sleeps, [1000, 1000]);
  assert.equal(controller.getState().batches?.[0]?.report?.summary.create, 1);

  // Now verify stop() interrupts a 429 countdown without issuing a second request.
  let stopAttempts = 0;
  const stoppable = createNotionImportController({
    sleep: async () => {
      stoppable.stop();
    },
    fetchImpl: async () => {
      stopAttempts += 1;
      return new Response(JSON.stringify({ error: { code: "RATE_LIMITED" } }), {
        status: 429,
        headers: { "content-type": "application/json", "retry-after": "5" },
      });
    },
  });
  await stoppable.chooseFiles([
    jsonFile("export.json", makeBundle([{ id: "p1", title: "第一篇" }])),
  ]);
  await stoppable.plan(new Set([0]));
  assert.equal(stopAttempts, 1);
  assert.match(stoppable.getState().batches?.[0]?.error ?? "", /已停止/);
});

test("connect validates inputs and plan lazily pulls only selected Notion pages, excluding unreadable ones", async () => {
  const pulledIds: string[][] = [];
  const controller = createNotionImportController({
    pullRowsImpl: async () => ({
      ok: true,
      truncated: false,
      created: new Map([["p1", "2025-05-01T08:00:00.000Z"]]),
      bundle: {
        version: 1,
        database: { id: "db-1", title: "远程文库" },
        pages: [
          {
            id: "p1",
            properties: {
              Title: { type: "title", title: [{ plain_text: "可读页" }] },
              Published: { type: "checkbox", checkbox: true },
            },
            blocks: [],
          },
          {
            id: "p2",
            properties: {
              Title: { type: "title", title: [{ plain_text: "无权限页" }] },
              Published: { type: "checkbox", checkbox: true },
            },
            blocks: [],
          },
        ],
      },
    }),
    pullPagesImpl: async (_token, ids) => {
      pulledIds.push([...ids]);
      return {
        ok: true,
        blocks: new Map([
          [
            "p1",
            [
              {
                type: "paragraph",
                paragraph: { rich_text: [{ plain_text: "远程正文" }] },
              },
            ],
          ],
        ]),
        issues: [{ id: "p2", code: "not-found" }],
      };
    },
    fetchImpl: async () =>
      Response.json({
        data: makeReport([{ externalId: "p1", title: "可读页" }]),
      }),
  });

  // Bad token rejected before hitting pullRowsImpl.
  await controller.connect({ token: "not a token", source: "https://notion.so/db" });
  assert.match(controller.getState().error, /Notion 令牌/);

  // Valid connect populates rows and created dates.
  await controller.connect({
    token: "ntn_1234567890abcdef",
    source: "https://www.notion.so/workspace/db-1",
  });
  assert.equal(controller.getState().hasPullSession, true);
  assert.equal(controller.getState().pageCount, 2);
  assert.equal(controller.getState().created.get("p1"), "2025-05-01T00:00:00.000Z");

  // Enable date backfill and plan: p2 fails to read and is automatically deselected with a note.
  controller.setBackfillDates(true);
  await controller.plan(new Set([0, 1]));
  assert.deepEqual(pulledIds, [["p1", "p2"]]);
  assert.deepEqual([...controller.getState().selected], [0]);
  assert.equal(controller.getState().datedBy.get("p1"), "2025-05-01");
  assert.ok(controller.getState().notes.some((n) => n.includes("无权限页")));
});

test("notionImportFailureMessage maps known HTTP and domain codes without leaking raw errors", () => {
  assert.match(
    notionImportFailureMessage({ error: { code: "IMPORT_PLAN_INVALID" } }, 409),
    /试跑计划已失效/,
  );
  assert.match(notionImportFailureMessage(null, 401), /登录状态已失效/);
  assert.match(notionImportFailureMessage(null, 413), /8 MB/);
  assert.match(notionImportFailureMessage(null, 415), /JSON/);
  assert.equal(
    notionImportFailureMessage({ error: { message: "标题不能为空" } }, 400),
    "标题不能为空",
  );
});
