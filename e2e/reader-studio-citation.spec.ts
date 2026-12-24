import { expect } from "@playwright/test";
import { test } from "./support/csp-fixture.ts";

test.describe("Reader Typography Studio, Literary Citations & Reading Shelf Insights", () => {
  test("article page supports typography studio, focus mode with Esc exit, and multi-style citations", async ({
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

    // 4. Literary citation panel & style switching
    const citeToggle = page.getByRole("button", { name: "引用与摘录" });
    await expect(citeToggle).toBeVisible();
    await citeToggle.click();

    await expect(page.locator(".nw-cite-text")).toContainText("[EB/OL]");
    await page.getByRole("button", { name: "BibTeX" }).click();
    await expect(page.locator(".nw-cite-code")).toContainText("@online{");
    await page.getByRole("button", { name: "MLA 9" }).click();
    await expect(page.locator(".nw-cite-text")).toContainText("Accessed");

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
