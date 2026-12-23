import { expect, type Page } from "@playwright/test";
import { MODERATION_MAX_NOTE_LENGTH } from "../packages/web-http/src/moderation.ts";
import { BROWSER_PASSWORD, uniqueEmail } from "./support/accounts.ts";
import { test } from "./support/csp-fixture.ts";
import { startModerationStack } from "./support/moderation-stack.ts";
import { publishWork } from "./support/works.ts";

async function registerOnOrigin(
  page: Page,
  webBaseUrl: string,
  email: string,
  next: string,
): Promise<void> {
  await page.goto(`${webBaseUrl}/sign-in?next=${encodeURIComponent(next)}`, {
    waitUntil: "domcontentloaded",
  });
  await expect(async () => {
    await page.getByRole("button", { name: /没有账户？创建账户/ }).click();
    await expect(
      page.getByRole("button", { name: "创建账户并继续" }),
    ).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 45_000 });
  await expect(async () => {
    await page.getByLabel("邮箱").fill(email);
    await page.getByLabel("密码").fill(BROWSER_PASSWORD);
    await page.getByRole("button", { name: "创建账户并继续" }).click();
    await page.waitForURL(`**${next}`, { timeout: 5_000 });
  }).toPass({ timeout: 60_000, intervals: [500, 1_000, 2_000] });
}

async function signInOnOrigin(
  page: Page,
  webBaseUrl: string,
  email: string,
  password: string,
  next: string,
): Promise<void> {
  await page.goto(`${webBaseUrl}/sign-in?next=${encodeURIComponent(next)}`, {
    waitUntil: "domcontentloaded",
  });
  await expect(async () => {
    await page.getByLabel("邮箱").fill(email);
    await page.getByLabel("密码").fill(password);
    await page.getByRole("button", { name: "登录并继续" }).click();
    await page.waitForURL(`**${next}`, { timeout: 5_000 });
  }).toPass({ timeout: 60_000, intervals: [500, 1_000, 2_000] });
}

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

  test("enabled moderation workflow submits structured plagiarism claim, displays receipt, and renders safe evidence in admin queue", async ({
    browser,
    page,
    request,
  }) => {
    const stack = await startModerationStack();
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    try {
      const { slug } = await publishWork(
        request,
        "疑似被盗用的长篇小说",
        [
          "第一段正文内容，用于验证公开文章页的剽窃举报入口。",
          "第二段正文内容，与原著存在大段雷同。",
        ],
        "zh-CN",
        stack.apiBaseUrl,
      );
      const { slug: unsafeSlug } = await publishWork(
        request,
        "包含不安全链接举报的测试文章",
        ["用于验证恶意协议链接不会在后台审核队列渲染为可点击链接。"],
        "zh-CN",
        stack.apiBaseUrl,
      );

      // 1. Register a real reporter and open the public article page.
      const reporterEmail = uniqueEmail("reporter");
      await registerOnOrigin(
        page,
        stack.webBaseUrl,
        reporterEmail,
        `/articles/${slug}`,
      );

      const entry = page.getByTestId("article-moderation-entry");
      await expect(entry).toBeVisible();

      // 2. Open the reporting dialog and select plagiarism/copyright infringement.
      await entry.getByRole("button", { name: "举报剽窃或恶意行为" }).click();
      const dialog = page.locator("dialog.nw-mod-dialog[open]");
      await expect(dialog).toBeVisible();
      await expect(dialog).toContainText("文学表达保护原则");

      await dialog
        .locator(
          'input[name="moderation-reason"][value="copyright_or_privacy"]',
        )
        .check();

      // 3. Verify structured plagiarism fields and character counter accuracy.
      const claimFields = dialog.getByTestId("plagiarism-claim-fields");
      await expect(claimFields).toBeVisible();

      const roleSelect = claimFields.getByLabel("举报人与原作关系");
      const titleInput = claimFields.getByLabel("原作标题或原作者（可选）");
      const sourceInput =
        claimFields.getByLabel("原作链接或发表出处（推荐填写）");
      const noteInput = dialog.getByLabel("剽窃段落比对与侵权说明");

      await expect(roleSelect).toBeVisible();
      await expect(titleInput).toBeVisible();
      await expect(sourceInput).toBeVisible();

      const originalWorkTitle = "《长夜纪事》";
      const originalSource = "https://example.org/works/long-night";
      const detailNote = "第 1-2 段与本人首发稿件逐字雷同。";

      await roleSelect.selectOption("author");
      await titleInput.fill(originalWorkTitle);
      await sourceInput.fill(originalSource);
      await noteInput.fill(detailNote);

      const expectedSerializedNote = [
        "[COPYRIGHT_CLAIM]",
        "claimant_role: author",
        `original_work: ${originalWorkTitle}`,
        `original_source: ${originalSource}`,
        "[/COPYRIGHT_CLAIM]",
        "",
        detailNote,
      ].join("\n");

      const expectedRemaining =
        MODERATION_MAX_NOTE_LENGTH - expectedSerializedNote.length;
      await expect(dialog.getByTestId("moderation-note-counter")).toContainText(
        String(expectedRemaining),
      );

      // 4. Submit the valid claim and verify the exact structured payload + receipt.
      const [reportRequest, reportResponse] = await Promise.all([
        page.waitForRequest(
          (req) =>
            req.url().endsWith("/api/authoring/moderation/reports") &&
            req.method() === "POST",
        ),
        page.waitForResponse(
          (res) =>
            res.url().endsWith("/api/authoring/moderation/reports") &&
            res.request().method() === "POST",
        ),
        dialog.getByRole("button", { name: "提交举报" }).click(),
      ]);

      expect(reportRequest.postDataJSON()).toEqual({
        targetType: "article",
        targetId: slug,
        reason: "copyright_or_privacy",
        note: expectedSerializedNote,
      });
      expect(reportResponse.status()).toBe(201);
      const responseJson = (await reportResponse.json()) as {
        data: { id: string; caseId: string };
      };
      expect(responseJson.data.id.length).toBeGreaterThan(0);
      expect(responseJson.data.caseId.length).toBeGreaterThan(0);

      const receipt = dialog.getByTestId("moderation-receipt");
      await expect(receipt).toBeVisible();
      await expect(receipt).toContainText(responseJson.data.id);
      await expect(receipt).toContainText(responseJson.data.caseId);

      // 5. Submit a direct API report containing an unsafe javascript: URL to ensure
      //    the admin UI refuses to render malformed/unsafe URLs as clickable links.
      const apiReporterEmail = uniqueEmail("unsafe-url-reporter");
      const apiReg = await request.post(
        `${stack.apiBaseUrl}/api/v1/auth/register`,
        {
          data: { email: apiReporterEmail, password: BROWSER_PASSWORD },
        },
      );
      expect(apiReg.status()).toBe(201);
      const { accessToken } = (await apiReg.json()).data as {
        accessToken: string;
      };
      const unsafeReportRes = await request.post(
        `${stack.apiBaseUrl}/api/v1/reports`,
        {
          headers: {
            authorization: `Bearer ${accessToken}`,
            origin: stack.apiBaseUrl,
            "idempotency-key": `e2e-unsafe-${Date.now()}`,
          },
          data: {
            targetType: "article",
            targetId: unsafeSlug,
            reason: "copyright_or_privacy",
            note: [
              "[COPYRIGHT_CLAIM]",
              "claimant_role: reader_tip",
              "original_work: 《危险协议测试》",
              "original_source: javascript:alert(1)",
              "[/COPYRIGHT_CLAIM]",
              "",
              "直接调用接口注入危险链接协议。",
            ].join("\n"),
          },
        },
      );
      expect(unsafeReportRes.status()).toBe(201);
      const unsafeResponseJson = (await unsafeReportRes.json()) as {
        data: { id: string; caseId: string };
      };

      // 6. Sign in as the real admin user and inspect both cases in the admin queue.
      const adminContext = await browser.newContext();
      const adminPage = await adminContext.newPage();
      const adminErrors: string[] = [];
      adminPage.on("pageerror", (err) => adminErrors.push(err.message));

      try {
        await signInOnOrigin(
          adminPage,
          stack.webBaseUrl,
          stack.adminEmail,
          stack.adminPassword,
          "/admin/moderation",
        );

        const validCaseButton = adminPage
          .locator("button.nw-mod-queue-item")
          .filter({ hasText: responseJson.data.caseId })
          .first();
        await expect(validCaseButton).toBeVisible();
        await validCaseButton.click();

        const evidenceCard = adminPage.getByTestId("plagiarism-evidence-card");
        await expect(evidenceCard).toBeVisible();
        await expect(evidenceCard).toContainText("本人为原作作者 / 著作权人");
        await expect(evidenceCard).toContainText(originalWorkTitle);
        await expect(evidenceCard).toContainText(detailNote);

        const evidenceLink = evidenceCard.locator("a");
        await expect(evidenceLink).toHaveCount(1);
        await expect(evidenceLink).toHaveAttribute("href", originalSource);
        await expect(evidenceLink).toHaveAttribute("target", "_blank");
        await expect(evidenceLink).toHaveAttribute(
          "rel",
          "noopener noreferrer",
        );

        const unsafeCaseButton = adminPage
          .locator("button.nw-mod-queue-item")
          .filter({ hasText: unsafeResponseJson.data.caseId })
          .first();
        await expect(unsafeCaseButton).toBeVisible();
        await unsafeCaseButton.click();

        await expect(evidenceCard).toBeVisible();
        await expect(evidenceCard).toContainText("javascript:alert(1)");
        await expect(evidenceCard.locator("a")).toHaveCount(0);
        await expect(adminPage.locator('a[href^="javascript:"]')).toHaveCount(
          0,
        );
        expect(adminErrors).toEqual([]);
      } finally {
        await adminContext.close();
      }

      expect(errors).toEqual([]);
    } finally {
      await stack.close();
    }
  });
});
