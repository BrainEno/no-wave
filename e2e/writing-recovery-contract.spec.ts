import { expect, type Page } from "@playwright/test";
import { test } from "./support/article-view-stack.ts";
import { registerThroughForm, uniqueEmail } from "./support/accounts.ts";

/**
 * Real /write production editor & Lexical recovery contract tests (issue #418).
 *
 * Unlike synthetic localStorage fixtures, every test here drives the real
 * /write page, real Lexical contenteditable editor, real IndexedDB recovery
 * store, and real authoring API to verify:
 * 1. Full field recovery (title, summary, work type, Lexical body) across reload.
 * 2. Normal server save clears the old local recovery snapshot so no stale prompt reappears.
 * 3. Discarding a local recovery entry permanently removes it across reload.
 * 4. Uncertain submit (network abort) marks outcomeUnknown and blocks duplicate publish
 *    until explicit author review acknowledgement.
 */

type CachedRow = {
  id: string;
  revision: number;
  backup: string;
  outcomeUnknown: boolean;
};

const recoveryRegion = (page: Page) =>
  page.getByRole("region", { name: "可选本机文稿恢复", exact: true });

async function openWriter(page: Page) {
  page.on("dialog", async (dialog) => {
    if (dialog.type() === "beforeunload") await dialog.accept();
    else await dialog.dismiss();
  });
  await registerThroughForm(page, uniqueEmail("recovery-contract"), "/write");
  await expect(page.getByLabel("作品正文")).toHaveAttribute(
    "contenteditable",
    "true",
  );
  await expect(recoveryRegion(page).getByRole("status")).toContainText(
    "已关闭",
  );
}

async function enableRecovery(page: Page) {
  await recoveryRegion(page)
    .getByRole("checkbox", { name: /我了解缓存未加密/ })
    .check();
  await recoveryRegion(page)
    .getByRole("button", { name: "在此设备启用本机恢复", exact: true })
    .click();
  await expect(recoveryRegion(page).getByRole("status")).toContainText(
    "已启用",
  );
}

async function readIndexedDbRows(page: Page): Promise<CachedRow[]> {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("no-wave-writing-recovery-v1", 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise<CachedRow[]>((resolve, reject) => {
        const tx = db.transaction("drafts", "readonly");
        const request = tx.objectStore("drafts").getAll();
        tx.oncomplete = () => resolve(request.result as CachedRow[]);
        tx.onabort = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  });
}

async function flushNow(page: Page, expectedTitle: string) {
  await recoveryRegion(page)
    .getByRole("button", { name: "立即缓存当前输入", exact: true })
    .click();
  await expect
    .poll(async () =>
      (await readIndexedDbRows(page)).some(
        (row) => JSON.parse(row.backup).draft.title === expectedTitle,
      ),
    )
    .toBe(true);
}

test("real /write editor restores title, summary, work type, and Lexical body verbatim after reload without publishing", async ({
  page,
}) => {
  await openWriter(page);
  await enableRecovery(page);

  await page.getByLabel("标题", { exact: true }).fill("长夜之后的潮声");
  await page
    .getByRole("textbox", { name: "摘要", exact: true })
    .fill("一段验证全字段恢复的真实摘要。");
  await page.getByLabel("作品类型", { exact: true }).selectOption("poetry");
  await page
    .getByLabel("作品正文", { exact: true })
    .fill("第一行真实正文，验证 Lexical 编辑器状态完整恢复。");

  await flushNow(page, "长夜之后的潮声");
  await page.reload();

  // Reload starts clean; nothing is silently overwritten before explicit user action.
  await expect(page.getByLabel("标题", { exact: true })).toHaveValue("");
  await expect(page.getByLabel("作品正文")).not.toContainText("第一行真实正文");

  await recoveryRegion(page)
    .getByRole("button", { name: "预览本机缓存：长夜之后的潮声", exact: true })
    .click();
  const plan = page.getByRole("region", {
    name: "本机缓存恢复预览",
    exact: true,
  });
  await expect(plan).toBeVisible();
  await plan
    .getByRole("button", { name: "将缓存所选字段恢复到编辑区", exact: true })
    .click();

  await expect(page.getByLabel("标题", { exact: true })).toHaveValue(
    "长夜之后的潮声",
  );
  await expect(
    page.getByRole("textbox", { name: "摘要", exact: true }),
  ).toHaveValue("一段验证全字段恢复的真实摘要。");
  await expect(page.getByLabel("作品类型", { exact: true })).toHaveValue(
    "poetry",
  );
  await expect(page.getByLabel("作品正文")).toContainText(
    "第一行真实正文，验证 Lexical 编辑器状态完整恢复。",
  );

  // Recovery must never trigger an automatic server publish or draft creation.
  const serverArticles = (
    await (await page.request.get("/api/authoring/articles")).json()
  ).data;
  expect(serverArticles).toHaveLength(0);
});

test("normal server save clears the old local recovery snapshot so reload shows no stale prompt", async ({
  page,
}) => {
  await openWriter(page);
  await enableRecovery(page);

  await page.getByLabel("标题", { exact: true }).fill("保存后清理旧缓存");
  await page
    .getByLabel("作品正文", { exact: true })
    .fill("保存成功后不应再提示过期草稿。");
  await flushNow(page, "保存后清理旧缓存");
  expect(await readIndexedDbRows(page)).toHaveLength(1);

  await page.getByRole("button", { name: "保存草稿", exact: true }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "草稿已保存。" }),
  ).toBeVisible();

  await expect.poll(async () => (await readIndexedDbRows(page)).length).toBe(0);

  await page.reload();
  await expect(
    recoveryRegion(page).getByRole("list", { name: "本机缓存文稿列表" }),
  ).toHaveCount(0);
});

test("discarding a local recovery entry prevents the same prompt from reappearing after reload", async ({
  page,
}) => {
  await openWriter(page);
  await enableRecovery(page);

  await page.getByLabel("标题", { exact: true }).fill("放弃后不再提示的草稿");
  await page
    .getByLabel("作品正文", { exact: true })
    .fill("作者决定放弃这份本地快照。");
  await flushNow(page, "放弃后不再提示的草稿");

  await page.reload();
  await expect(
    recoveryRegion(page).getByRole("button", {
      name: "删除本机缓存：放弃后不再提示的草稿",
      exact: true,
    }),
  ).toBeVisible();

  await recoveryRegion(page)
    .getByRole("button", {
      name: "删除本机缓存：放弃后不再提示的草稿",
      exact: true,
    })
    .click();
  await page.getByRole("dialog").getByRole("button", { name: /删除/ }).click();

  await expect.poll(async () => (await readIndexedDbRows(page)).length).toBe(0);

  await page.reload();
  await expect(
    recoveryRegion(page).getByRole("list", { name: "本机缓存文稿列表" }),
  ).toHaveCount(0);
});

test("uncertain submit network interruption marks outcomeUnknown and blocks duplicate publish until explicit review", async ({
  page,
}) => {
  await openWriter(page);
  await enableRecovery(page);

  await page.getByLabel("标题", { exact: true }).fill("网络中断防重发测试");
  await page
    .getByLabel("作品正文", { exact: true })
    .fill("提交途中连接断开后不能静默重复发布。");

  let intercepted = 0;
  await page.route("**/api/authoring/articles", async (route) => {
    if (route.request().method() === "POST" && intercepted === 0) {
      intercepted += 1;
      await route.abort("failed");
      return;
    }
    await route.continue();
  });

  await page.getByRole("button", { name: "保存草稿", exact: true }).click();
  await expect
    .poll(async () => {
      const rows = await readIndexedDbRows(page);
      return rows.some((row) => row.outcomeUnknown === true);
    })
    .toBe(true);

  // Reloading and restoring an uncertain draft must engage the duplicate-submit guard.
  await page.reload();
  await recoveryRegion(page)
    .getByRole("button", {
      name: "预览本机缓存：网络中断防重发测试",
      exact: true,
    })
    .click();
  await page
    .getByRole("region", { name: "本机缓存恢复预览", exact: true })
    .getByRole("button", { name: "将缓存所选字段恢复到编辑区", exact: true })
    .click();

  await expect(
    recoveryRegion(page)
      .getByRole("alert")
      .filter({ hasText: "已拦截新的保存和发布" }),
  ).toBeVisible();

  // Attempting to save again before explicit acknowledgement must not send a duplicate POST.
  let postCount = 0;
  page.on("request", (request) => {
    if (
      new URL(request.url()).pathname === "/api/authoring/articles" &&
      request.method() === "POST"
    ) {
      postCount += 1;
    }
  });
  await page.getByRole("button", { name: "保存草稿", exact: true }).click();
  expect(postCount).toBe(0);
});
