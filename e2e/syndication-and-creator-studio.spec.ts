import { expect } from "@playwright/test";
import { test } from "./support/csp-fixture.ts";

test.describe("Author Syndication Feeds & Creator Insights Studio", () => {
  test("author page exposes Atom/RSS autodiscovery links, syndication bar, and valid XML feeds", async ({
    page,
    request,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    await page.goto("/authors", { waitUntil: "domcontentloaded" });
    const firstAuthorLink = page.locator('a[href^="/authors/"]').first();
    test.skip(
      (await firstAuthorLink.count()) === 0,
      "No seeded public authors available",
    );

    const authorHref = await firstAuthorLink.getAttribute("href");
    expect(authorHref).toBeTruthy();
    await firstAuthorLink.click();
    await page.waitForURL("**/authors/**");

    // 1. Autodiscovery links in <head>
    const atomAlternate = page.locator(
      'head link[rel="alternate"][type="application/atom+xml"]',
    );
    const rssAlternate = page.locator(
      'head link[rel="alternate"][type="application/rss+xml"]',
    );
    await expect(atomAlternate).toHaveCount(1);
    await expect(rssAlternate).toHaveCount(1);

    // 2. Visible syndication bar with Atom, RSS, Copy, and OPML actions
    const bar = page.getByTestId("author-syndication-bar");
    await expect(bar).toBeVisible();
    const atomHref = await page
      .getByTestId("author-feed-atom")
      .getAttribute("href");
    const rssHref = await page
      .getByTestId("author-feed-rss")
      .getAttribute("href");
    expect(atomHref).toMatch(/^\/authors\/[^/]+\/feed\.atom$/);
    expect(rssHref).toMatch(/^\/authors\/[^/]+\/feed\.xml$/);

    // 3. Fetch live Atom and RSS endpoints and verify valid XML + headers
    const atomRes = await request.get(atomHref!);
    expect(atomRes.status()).toBe(200);
    expect(atomRes.headers()["content-type"]).toContain("application/atom+xml");
    const atomXml = await atomRes.text();
    expect(atomXml).toContain('<feed xmlns="http://www.w3.org/2005/Atom"');

    const rssRes = await request.get(rssHref!);
    expect(rssRes.status()).toBe(200);
    expect(rssRes.headers()["content-type"]).toContain("application/rss+xml");
    const rssXml = await rssRes.text();
    expect(rssXml).toContain('<rss version="2.0"');

    // 4. Unknown author feed cleanly returns 404
    const missingRes = await request.get(
      "/authors/definitely-no-such-author-99999/feed.atom",
    );
    expect(missingRes.status()).toBe(404);

    // 5. OPML export button gives user feedback without runtime errors
    await page.getByTestId("author-feed-opml").click();
    await expect(page.getByTestId("author-syndication-feedback")).toBeVisible();

    expect(errors).toEqual([]);
  });

  test("unauthenticated visitor to /write/insights is redirected to sign-in", async ({
    page,
  }) => {
    const response = await page.goto("/write/insights", {
      waitUntil: "domcontentloaded",
    });
    expect(response?.status()).toBe(200);
    expect(page.url()).toContain("/sign-in");
    expect(page.url()).toContain("next=%2Fwrite%2Finsights");
  });
});
