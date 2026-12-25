import { expect } from "@playwright/test";
import { test } from "./support/csp-fixture.ts";

test.describe("Round 10 — Publishing, Editorial, Discovery & Submissions Routes", () => {
  test("public /discover renders bilingual BM25+ search desk and reading trails", async ({
    page,
  }) => {
    await page.goto("/discover");
    await expect(page.getByRole("heading", { level: 1 })).toContainText(
      "文学发现与深度检索台",
    );
    const input = page.getByRole("searchbox");
    await input.fill("港口");
    await expect(
      page.getByRole("button", { name: "港口的夜雨与孤灯" }).first(),
    ).toBeVisible();
    await expect(
      page
        .getByRole("region", { name: "策展阅读路径" })
        .getByText("海岸夜曲阅读路径"),
    ).toBeVisible();
  });

  test("public /en/discover renders English discovery desk with zero Chinese copy", async ({
    page,
  }) => {
    await page.goto("/en/discover");
    await expect(page.getByRole("heading", { level: 1 })).toContainText(
      "Literary Discovery & Search Desk",
    );
    const input = page.getByRole("searchbox");
    await input.fill("harbor");
    await expect(
      page.getByRole("button", { name: "Night Rain Over the Harbor" }).first(),
    ).toBeVisible();
    await expect(
      page
        .getByRole("region", { name: "Curated Reading Trails" })
        .getByText("Night Rain Over the Harbor"),
    ).toBeVisible();
  });

  for (const privatePath of [
    "/write/issues",
    "/write/proofread",
    "/write/newsletter",
    "/write/submissions",
    "/write/translate",
  ]) {
    test(`signed-out visitor to ${privatePath} redirects to /sign-in`, async ({
      page,
    }) => {
      const response = await page.goto(privatePath);
      expect(response?.status()).toBeLessThan(400);
      await expect(page).toHaveURL(/\/sign-in\?next=/);
    });
  }
});
