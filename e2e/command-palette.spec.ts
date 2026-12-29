import { expect } from "@playwright/test";
import { test } from "./support/csp-fixture.ts";

test("global command palette opens via keyboard shortcut, filters bilingual queries, and navigates", async ({
  page,
}) => {
  await page.goto("/");

  // Open via Cmd/Ctrl+K
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog", { name: "全局命令面板" });
  await expect(dialog).toBeVisible();

  const input = dialog.getByRole("combobox", { name: "搜索导航或命令" });
  await expect(input).toBeFocused();

  // Filter by Chinese keyword
  await input.fill("校对");
  const proofreadOption = dialog.getByRole("option", {
    name: /校对与文风审查台/,
  });
  await expect(proofreadOption).toBeVisible();

  // Clear and filter by English/pinyin alias
  await input.fill("shujia");
  const readingListOption = dialog.getByRole("option", {
    name: /我的书架与阅读清单/,
  });
  await expect(readingListOption).toBeVisible();

  // Press Enter to navigate
  await input.press("Enter");
  await expect(page).toHaveURL(/\/reading-list$/);
  await expect(dialog).not.toBeVisible();

  // Reopen via header trigger button and dismiss cleanly with Escape
  const trigger = page.getByRole("button", { name: /打开全局命令面板/ });
  await trigger.click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await expect(trigger).toBeFocused();
});
