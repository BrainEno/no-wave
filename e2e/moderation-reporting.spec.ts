import { expect } from "@playwright/test";
import { test } from "./support/csp-fixture.ts";

test.describe("Moderation reporting & literary platform gate (#415)", () => {
  test("default-off deployment exposes zero report buttons on public articles and fails closed on API", async ({
    page,
    request,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    await page.goto("/", { waitUntil: "domcontentloaded" });
    const firstArticleLink = page.locator('a[href^="/articles/"]').first();
    if ((await firstArticleLink.count()) > 0) {
      await firstArticleLink.click();
      await page.waitForLoadState("domcontentloaded");
      await expect(page.getByTestId("article-moderation-entry")).toHaveCount(0);
    }

    const apiResponse = await request.post(
      "/api/authoring/moderation/reports",
      {
        data: {
          targetType: "article",
          targetId: "test-article",
          reason: "copyright_or_privacy",
          note: "plagiarism test",
        },
      },
    );
    expect([401, 403, 404, 503]).toContain(apiResponse.status());
    expect(errors).toEqual([]);
  });

  test("moderation decisions and admin review routes render without runtime errors", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    await page.goto("/moderation/decisions", { waitUntil: "domcontentloaded" });
    await expect(page.locator("main")).toBeVisible();

    await page.goto("/admin/moderation", { waitUntil: "domcontentloaded" });
    await expect(page.locator("main")).toBeVisible();

    expect(errors).toEqual([]);
  });
});
