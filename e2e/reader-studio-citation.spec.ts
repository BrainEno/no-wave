import { expect } from "@playwright/test";
import { test } from "./support/csp-fixture.ts";

test.describe("Reader Typography Studio, Quick Excerpt & Reading Shelf Insights", () => {
  test("article page supports typography studio, focus mode with Esc exit, Slack-style excerpt card, and gated EPUB export", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    await page.goto("/", { waitUntil: "domcontentloaded" });
    const firstArticleLink = page.locator('a[href^="/articles/"]').first();
    test.skip(
      (await firstArticleLink.count()) === 0,
      "No seeded public articles available",
    );

    await firstArticleLink.click();
    await page.waitForURL("**/articles/**");

    // 1. Typography studio controls & persistence
    const studioToggle = page.getByRole("button", { name: "版式与专注" });
    await expect(studioToggle).toBeVisible();
    await studioToggle.click();

    const sepiaButton = page.getByRole("button", { name: "暖笺" });
    await expect(sepiaButton).toBeVisible();
    await sepiaButton.click();
    await expect(page.locator("html")).toHaveAttribute(
      "data-reader-tone",
      "sepia",
    );

    // 2. Focus mode & Esc exit
    const focusButton = page.getByRole("button", { name: "专注阅读" });
    await focusButton.click();
    await expect(page.locator("html")).toHaveAttribute(
      "data-reader-focus",
      "true",
    );
    await page.keyboard.press("Escape");
    await expect(page.locator("html")).not.toHaveAttribute(
      "data-reader-focus",
      "true",
    );

    // 3. Reset typography back to editorial defaults
    const resetButton = page.getByRole("button", { name: "恢复默认" });
    await resetButton.click();
    await expect(page.locator("html")).not.toHaveAttribute(
      "data-reader-tone",
      "sepia",
    );

    // 4. Slack-style quick excerpt card
    const excerptToggle = page.getByRole("button", { name: "摘录" });
    await expect(excerptToggle).toBeVisible();
    await excerptToggle.click();

    await expect(page.locator(".nw-slack-quote")).toBeVisible();
    await expect(page.locator(".nw-slack-quote-input")).toBeVisible();
    await expect(page.locator(".nw-slack-quote-source")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "复制 Markdown 摘录" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "复制纯文本摘录" }),
    ).toBeVisible();

    // 5. Offline edition panel gates EPUB export for anonymous readers
    const offlineToggle = page.getByRole("button", { name: "离线阅读版" });
    await expect(offlineToggle).toBeVisible();
    await offlineToggle.click();
    await expect(
      page.getByRole("button", { name: "下载 EPUB" }),
    ).toBeDisabled();
    await expect(page.locator(".nw-offline-lock")).toBeVisible();

    expect(errors).toEqual([]);
  });

  test("reading list page renders shelf insights panel cleanly", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    await page.goto("/reading-list", { waitUntil: "domcontentloaded" });
    await expect(
      page.locator('[data-reader-studio="shelf-insights"]'),
    ).toBeVisible();
    expect(errors).toEqual([]);
  });
});
