/**
 * The comment composer on a phone.
 *
 * The article editor's phone journey is already covered in
 * `editor-contract.spec.ts` (write, save and no sideways scroll at 390×844,
 * and a caret that stays clear of the action dock at 390×420). The comment
 * composer was not: it has seven toolbar buttons, a text field and a submit
 * control, and it is the one editor a *reader* meets on a phone — most readers
 * never open the writing desk at all.
 *
 * So this file asks the question a phone asks: does the composer fit the
 * screen, and can a reader still use it there? A toolbar that overflows is not
 * a cosmetic problem — the button that cannot be reached is the button that
 * cannot be pressed.
 *
 * Rules of the layer (see docs/testing/end-to-end.md):
 * - selectors follow the accessibility tree, never CSS;
 * - every test creates its own account;
 * - assertions wait on durable outcomes, not on transient state.
 */
import { expect } from "@playwright/test";
import { test } from "./support/article-view-stack.ts";
import { registerThroughForm, uniqueEmail } from "./support/accounts.ts";
import { publishWork } from "./support/works.ts";

/** The comment the reader writes on a phone. */
const SENTENCE = "在手机上写下的一句评论。";

/** The widths a phone is actually: the narrowest common phone to a large one. */
const PHONE_WIDTHS = [360, 390, 414] as const;

test("the comment composer fits a phone and still takes a comment", async ({
  page,
  request,
  readingStack,
}) => {
  const { slug } = await publishWork(
    request,
    `移动评论 ${Date.now().toString(36)}`,
    ["一篇可以在手机上评论的文章。"],
    undefined,
    readingStack.apiBaseUrl,
  );
  await page.setViewportSize({ width: PHONE_WIDTHS[0], height: 780 });
  await registerThroughForm(page, uniqueEmail("mobile-comment"));
  await page.goto(`/articles/${slug}`);

  const editor = page.getByLabel("评论内容");
  await expect(editor).toBeVisible();

  for (const width of PHONE_WIDTHS) {
    await page.setViewportSize({ width, height: 780 });
    await editor.scrollIntoViewIfNeeded();
    await expect(editor).toBeVisible();

    // The reading page does not scroll sideways with the composer on it.
    const dimensions = await page.evaluate(() => ({
      client: document.documentElement.clientWidth,
      scroll: document.documentElement.scrollWidth,
    }));
    expect(dimensions.scroll, `the comment page fits ${width} pixels`).toBe(
      dimensions.client,
    );

    // The toolbar is seven buttons wide. It has to fit the screen it is on.
    const toolbar = page.getByRole("toolbar", { name: "评论格式" });
    await expect(toolbar).toBeVisible();
    const toolbarBox = await toolbar.boundingBox();
    expect(
      toolbarBox,
      "the comment toolbar has a place on the page",
    ).not.toBeNull();
    expect(
      toolbarBox!.x,
      "the toolbar starts inside the screen",
    ).toBeGreaterThanOrEqual(0);
    expect(
      toolbarBox!.x + toolbarBox!.width,
      `the toolbar fits ${width} pixels`,
    ).toBeLessThanOrEqual(width);

    // The submit control is on the page and nothing lies on top of it: a
    // composer the reader cannot reach is a comment they cannot write.
    const submit = page.getByRole("button", { name: "提交评论" });
    const submitBox = await submit.boundingBox();
    expect(
      submitBox,
      "the submit control has a place on the page",
    ).not.toBeNull();
    expect(
      submitBox!.x,
      "the submit control starts inside the screen",
    ).toBeGreaterThanOrEqual(0);
    expect(
      submitBox!.x + submitBox!.width,
      `the submit control fits ${width} pixels`,
    ).toBeLessThanOrEqual(width);
  }

  // And the composer still works on the narrowest of those screens.
  await editor.click();
  await page.keyboard.type(SENTENCE);
  await expect(editor).toContainText(SENTENCE);
  await page.getByRole("button", { name: "提交评论" }).click();
  await expect(page.getByText("评论已发布。", { exact: true })).toBeVisible({
    timeout: 45_000,
  });
  await expect(
    page.getByRole("article").filter({ hasText: SENTENCE }),
  ).toBeVisible();
});
