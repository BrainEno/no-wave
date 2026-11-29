/**
 * What a newline means in the two editors.
 *
 * Why this file exists: the API's rich-text contract accepts paragraph
 * blocks and refuses an inline line break, and Lexical writes a newline as
 * exactly that. A reader who pressed Enter in the comment box was answered
 * with HTTP 400 and kept their draft; an author who pressed Shift+Enter in
 * the article editor was answered the same way and lost the save. Nothing in
 * either editor said what a newline would become, and the API only said no.
 *
 * So the two editors say it here, and these journeys hold them to it:
 *
 * - a comment is paragraphs of text, so **every** newline is a paragraph: the
 *   one a reader types, the one they paste, and the one an edit adds;
 * - an article keeps a soft line break as a newline inside the block's text,
 *   so the break stays where it was typed — inside the heading, inside the
 *   paragraph — and the reading page draws it;
 * - the Chinese input method still writes the comment: a candidate in the
 *   window is never taken for a paragraph break.
 *
 * Rules of the layer (see docs/testing/end-to-end.md):
 * - selectors follow the accessibility tree, never CSS;
 * - every test creates its own account;
 * - assertions wait on durable outcomes, not on transient state.
 */
import { expect, type Page } from "@playwright/test";
import { test } from "./support/article-view-stack.ts";
import { registerThroughForm, uniqueEmail } from "./support/accounts.ts";
import { publishWork } from "./support/works.ts";
import {
  registerWriter,
  savedSlug,
  waitForEditor,
} from "./support/authoring-desk.ts";

/** The two paragraphs a reader writes, and the comment they become. */
const FIRST = "第一段";
const SECOND = "第二段";

/**
 * The comment a reader published.
 *
 * The comment is an `<article>` of its own, so the accessibility tree finds
 * it by the words in it.
 */
function publishedComment(page: Page, text: string) {
  return page.getByRole("article").filter({ hasText: text });
}

/** Write a two-paragraph comment and publish it. */
async function writeTwoParagraphs(page: Page): Promise<void> {
  const editor = page.getByLabel("评论内容");
  await editor.click();
  await page.keyboard.type(FIRST);
  await page.keyboard.press("Enter");
  await page.keyboard.type(SECOND);
  await page.getByRole("button", { name: "提交评论" }).click();
  await expect(page.getByText("评论已发布。", { exact: true })).toBeVisible({
    timeout: 45_000,
  });
}

test("a newline in a comment is a paragraph, and the comment is published", async ({
  page,
  request,
  readingStack,
}) => {
  const { slug } = await publishWork(
    request,
    `评论换行 ${Date.now().toString(36)}`,
    ["一篇可供评论的文章。"],
    undefined,
    readingStack.apiBaseUrl,
  );
  await registerThroughForm(page, uniqueEmail("comment-newline"));

  await page.goto(`/articles/${slug}`);
  await writeTwoParagraphs(page);

  // Two paragraphs, drawn as two paragraphs: the newline did not become a
  // line break the API refuses, and it did not become one space either.
  const comment = publishedComment(page, FIRST);
  await expect(comment.locator("p")).toHaveCount(2);
  await expect(comment.locator("p").first()).toHaveText(FIRST);
  await expect(comment.locator("p").nth(1)).toHaveText(SECOND);
});

test("a pasted block of text becomes paragraphs in the comment", async ({
  page,
  request,
  readingStack,
}) => {
  const { slug } = await publishWork(
    request,
    `评论粘贴 ${Date.now().toString(36)}`,
    ["一篇可供评论的文章。"],
    undefined,
    readingStack.apiBaseUrl,
  );
  await registerThroughForm(page, uniqueEmail("comment-paste"));

  await page.goto(`/articles/${slug}`);
  const editor = page.getByLabel("评论内容");
  await editor.click();

  // A real paste, through the browser's own clipboard.
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.evaluate(
    (text) => navigator.clipboard.writeText(text),
    `${FIRST}\n${SECOND}`,
  );
  await page.keyboard.press("Control+V");
  await expect(editor).toContainText(FIRST);
  await expect(editor).toContainText(SECOND);

  await page.getByRole("button", { name: "提交评论" }).click();
  await expect(page.getByText("评论已发布。", { exact: true })).toBeVisible({
    timeout: 45_000,
  });

  const comment = publishedComment(page, FIRST);
  await expect(comment.locator("p")).toHaveCount(2);
  await expect(comment.locator("p").nth(1)).toHaveText(SECOND);
});

test("an edited comment can hold a paragraph too", async ({
  page,
  request,
  readingStack,
}) => {
  const { slug } = await publishWork(
    request,
    `评论编辑换行 ${Date.now().toString(36)}`,
    ["一篇可供评论的文章。"],
    undefined,
    readingStack.apiBaseUrl,
  );
  await registerThroughForm(page, uniqueEmail("comment-edit-newline"));

  await page.goto(`/articles/${slug}`);
  const editor = page.getByLabel("评论内容");
  await editor.click();
  await page.keyboard.type(FIRST);
  await page.getByRole("button", { name: "提交评论" }).click();
  await expect(page.getByText("评论已发布。", { exact: true })).toBeVisible({
    timeout: 45_000,
  });

  // The reader's own comment, and the editor it opens in. The comment is
  // found by its words: the 编辑 button is gone while the edit is open, so
  // it cannot be the way in.
  const item = publishedComment(page, FIRST);
  await item.getByRole("button", { name: "编辑" }).click();
  const editBox = item.getByLabel("评论内容");
  await editBox.click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type(SECOND);
  await page.getByRole("button", { name: "保存修改" }).click();

  // The edit is a durable outcome: the comment itself grew a paragraph.
  await expect(publishedComment(page, FIRST).locator("p")).toHaveCount(2, {
    timeout: 45_000,
  });
  await expect(publishedComment(page, FIRST).locator("p").nth(1)).toHaveText(
    SECOND,
  );
});

test("the Chinese input method writes the comment, and its Enter is still a paragraph", async ({
  page,
  request,
  readingStack,
}) => {
  const { slug } = await publishWork(
    request,
    `评论输入法 ${Date.now().toString(36)}`,
    ["一篇可供评论的文章。"],
    undefined,
    readingStack.apiBaseUrl,
  );
  await registerThroughForm(page, uniqueEmail("comment-ime"));

  await page.goto(`/articles/${slug}`);
  const editor = page.getByLabel("评论内容");
  await editor.click();

  // The candidate window, driven through the browser's own input method.
  const client = await page.context().newCDPSession(page);
  await client.send("Input.imeSetComposition", {
    text: "ni",
    selectionStart: 2,
    selectionEnd: 2,
  });
  await client.send("Input.imeSetComposition", {
    text: "你好",
    selectionStart: 2,
    selectionEnd: 2,
  });
  await client.send("Input.insertText", { text: "你好" });
  await expect(editor).toContainText("你好");

  // The Enter that follows is an ordinary Enter: the paragraph.
  await page.keyboard.press("Enter");
  await page.keyboard.type(SECOND);
  await page.getByRole("button", { name: "提交评论" }).click();
  await expect(page.getByText("评论已发布。", { exact: true })).toBeVisible({
    timeout: 45_000,
  });

  const comment = publishedComment(page, "你好");
  await expect(comment.locator("p")).toHaveCount(2);
  await expect(comment.locator("p").first()).toHaveText("你好");
  await expect(comment.locator("p").nth(1)).toHaveText(SECOND);
});

test("an article keeps a soft line break as a line break", async ({
  page,
  request,
  readingStack,
}) => {
  await registerWriter(page, request, {
    apiBaseUrl: readingStack.apiBaseUrl,
    origin: readingStack.webBaseUrl,
  });
  await waitForEditor(page);

  const title = `文章换行 ${Date.now().toString(36)}`;
  await page.getByRole("textbox", { name: "标题", exact: true }).fill(title);
  const body = page.getByLabel("作品正文");
  await body.click();
  await page.keyboard.type(FIRST);
  // Shift+Enter is the soft line break: a newline inside the paragraph, not
  // a second paragraph.
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type(SECOND);

  await page.getByRole("button", { name: "发布作品" }).click();
  const slug = await savedSlug(page, title, "published");

  // The reading page draws the break where it was typed: one paragraph, with
  // the newline inside it.
  const articles = await page.request.get("/api/authoring/articles");
  expect(articles.status(), "reading the author's article list").toBe(200);
  const body_ = (await articles.json()) as {
    data: {
      title: string;
      slug: string;
      contentBlocks: { type: string; text: string }[];
    }[];
  };
  const saved = body_.data.find((article) => article.title === title);
  expect(saved, "the published work is in the author's list").toBeDefined();
  expect(saved!.contentBlocks).toHaveLength(1);
  expect(saved!.contentBlocks[0]!.text).toBe(`${FIRST}\n${SECOND}`);

  await page.goto(`/articles/${slug}`);
  const paragraph = page.locator(".nw-rd p").first();
  await expect(paragraph).toBeVisible();
  expect(await paragraph.textContent()).toBe(`${FIRST}\n${SECOND}`);
  await expect(paragraph).toHaveCSS("white-space", "pre-line");
});
