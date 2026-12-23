import { expect, type Page } from "@playwright/test";
import { test } from "./support/article-view-stack.ts";
import { registerThroughForm, uniqueEmail } from "./support/accounts.ts";

/**
 * Writing desk resilience & layout polish regression suite (issues #418 & #284).
 *
 * Covers:
 * 1. Desktop 1440x900 authenticated /write above-the-fold visibility for title + Lexical body (#284).
 * 2. Chinese IME composition events in Lexical + local recovery round-trip across reload (#418).
 * 3. Keyboard navigation & prefers-reduced-motion: reduce accessibility (#418).
 * 4. Mobile 390x844 viewport with zero horizontal overflow and working draft save (#418).
 */

const recoveryRegion = (page: Page) =>
  page.getByRole("region", { name: "可选本机文稿恢复", exact: true });

async function openAuthenticatedWrite(page: Page, prefix: string) {
  page.on("dialog", async (dialog) => {
    if (dialog.type() === "beforeunload") await dialog.accept();
    else await dialog.dismiss();
  });
  await registerThroughForm(page, uniqueEmail(prefix), "/write");
  await expect(page.getByLabel("作品正文")).toHaveAttribute(
    "contenteditable",
    "true",
  );
}

test("authenticated /write desktop 1440x900 keeps title and Lexical body visible above the fold (#284)", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAuthenticatedWrite(page, "write-fold");

  const titleBox = await page.getByLabel("标题", { exact: true }).boundingBox();
  const bodyBox = await page
    .getByLabel("作品正文", { exact: true })
    .boundingBox();

  expect(titleBox).not.toBeNull();
  expect(bodyBox).not.toBeNull();
  // Both title input and the start of the Lexical editor must be visible within the 900px viewport.
  expect(titleBox!.y).toBeGreaterThanOrEqual(0);
  expect(titleBox!.y + titleBox!.height).toBeLessThan(900);
  expect(bodyBox!.y).toBeGreaterThanOrEqual(0);
  expect(bodyBox!.y).toBeLessThan(860);
});

test("Chinese IME composition in Lexical survives local recovery flush and reload (#418)", async ({
  page,
}) => {
  await openAuthenticatedWrite(page, "write-ime");

  await recoveryRegion(page)
    .getByRole("checkbox", { name: /我了解缓存未加密/ })
    .check();
  await recoveryRegion(page)
    .getByRole("button", { name: "在此设备启用本机恢复", exact: true })
    .click();
  await expect(recoveryRegion(page).getByRole("status")).toContainText(
    "已启用",
  );

  await page.getByLabel("标题", { exact: true }).fill("中文输入法组合测试");

  const editor = page.getByLabel("作品正文", { exact: true });
  await editor.click();

  // Simulate IME composition lifecycle via CDP / Playwright keyboard.insertText after compositionstart/end.
  await editor.evaluate((el) => {
    el.dispatchEvent(
      new CompositionEvent("compositionstart", { data: "", bubbles: true }),
    );
    el.dispatchEvent(
      new CompositionEvent("compositionupdate", {
        data: "zhongwen",
        bubbles: true,
      }),
    );
  });
  await page.keyboard.insertText("潮汐在午夜之后缓缓退去，留下湿润的岸线。");
  await editor.evaluate((el) => {
    el.dispatchEvent(
      new CompositionEvent("compositionend", {
        data: "潮汐在午夜之后缓缓退去，留下湿润的岸线。",
        bubbles: true,
      }),
    );
  });

  await expect(editor).toContainText(
    "潮汐在午夜之后缓缓退去，留下湿润的岸线。",
  );

  await recoveryRegion(page)
    .getByRole("button", { name: "立即缓存当前输入", exact: true })
    .click();

  // Wait for the async IndexedDB transaction to commit both title and composed body before reload.
  await expect
    .poll(async () =>
      page.evaluate(async () => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const req = indexedDB.open("no-wave-writing-recovery-v1", 1);
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        try {
          const rows = await new Promise<Array<{ backup: string }>>(
            (resolve, reject) => {
              const tx = db.transaction("drafts", "readonly");
              const req = tx.objectStore("drafts").getAll();
              tx.oncomplete = () =>
                resolve(req.result as Array<{ backup: string }>);
              tx.onabort = () => reject(tx.error);
            },
          );
          return rows.some(
            (row) =>
              row.backup.includes("中文输入法组合测试") &&
              row.backup.includes("潮汐在午夜之后缓缓退去，留下湿润的岸线。"),
          );
        } finally {
          db.close();
        }
      }),
    )
    .toBe(true);

  await page.reload();

  await recoveryRegion(page)
    .getByRole("button", {
      name: "预览本机缓存：中文输入法组合测试",
      exact: true,
    })
    .click();
  await page
    .getByRole("region", { name: "本机缓存恢复预览", exact: true })
    .getByRole("button", { name: "将缓存所选字段恢复到编辑区", exact: true })
    .click();

  await expect(page.getByLabel("标题", { exact: true })).toHaveValue(
    "中文输入法组合测试",
  );
  await expect(page.getByLabel("作品正文", { exact: true })).toContainText(
    "潮汐在午夜之后缓缓退去，留下湿润的岸线。",
  );
});

test("reduced motion and keyboard focus flow work cleanly on /write (#418)", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openAuthenticatedWrite(page, "write-a11y");

  const title = page.getByLabel("标题", { exact: true });
  await title.focus();
  await page.keyboard.type("键盘与减弱动态测试");
  await expect(title).toHaveValue("键盘与减弱动态测试");

  // Move focus into the Lexical body and type using keyboard only.
  const editor = page.getByLabel("作品正文", { exact: true });
  await editor.focus();
  await page.keyboard.type("在 prefers-reduced-motion 下仍可完整输入并保存。");

  await page.getByRole("button", { name: "保存草稿", exact: true }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "草稿已保存。" }),
  ).toBeVisible();
});

test("mobile 390x844 /write layout has zero horizontal overflow and saves drafts (#418)", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openAuthenticatedWrite(page, "write-mobile");

  const overflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);

  await page.getByLabel("标题", { exact: true }).fill("移动端写作校验");
  await page
    .getByLabel("作品正文", { exact: true })
    .fill("窄屏下无横向溢出并可正常保存。");
  await page.getByRole("button", { name: "保存草稿", exact: true }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "草稿已保存。" }),
  ).toBeVisible();

  const postSaveOverflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  expect(postSaveOverflow).toBeLessThanOrEqual(1);
});
