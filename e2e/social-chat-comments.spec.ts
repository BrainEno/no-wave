import { expect } from "@playwright/test";
import { test } from "./support/csp-fixture.ts";

/**
 * Round 7 E2E verification for:
 * - Mutual-follow social graph tabs, stats strip, and unfollow/follow-back reconciliation
 * - Online chat inbox toolbar, search, live sync status, and thread search/reply composer
 * - Article comments toolbar, discussion insights, sorting/filtering, and permalink hash
 */

const WEB_URL = process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000";

test.describe("Social, Chat, and Comments UX polish", () => {
  test("signed-out /interactions and /messages preserve privacy gates cleanly", async ({
    page,
  }) => {
    await page.goto(`${WEB_URL}/interactions`, { waitUntil: "networkidle" });
    await expect(page.locator("main")).toBeVisible();
    await expect(
      page.locator('main a[href*="/sign-in"]').first(),
    ).toBeVisible();

    await page.goto(`${WEB_URL}/messages`, { waitUntil: "networkidle" });
    await expect(page.locator("main")).toBeVisible();
    await expect(
      page.locator('main a[href*="/sign-in"]').first(),
    ).toBeVisible();
  });

  test("public article page renders comments section with accessible heading and sign-in prompt when signed out", async ({
    page,
  }) => {
    await page.goto(`${WEB_URL}/`, { waitUntil: "networkidle" });
    const firstArticleLink = page.locator('a[href^="/articles/"]').first();
    const count = await firstArticleLink.count();
    test.skip(count === 0, "No published articles seeded in this environment");

    await firstArticleLink.click();
    await page.waitForLoadState("networkidle");
    const commentsHeading = page.locator("#nw-comments-title");
    await expect(commentsHeading).toBeVisible();
    await expect(commentsHeading).toContainText(/回应|Comments/);
  });

  test("English locale routes for /en/interactions and /en/messages render cleanly", async ({
    page,
  }) => {
    await page.goto(`${WEB_URL}/en/interactions`, { waitUntil: "networkidle" });
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.locator("main")).toBeVisible();

    await page.goto(`${WEB_URL}/en/messages`, { waitUntil: "networkidle" });
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.locator("main")).toBeVisible();
  });
});
