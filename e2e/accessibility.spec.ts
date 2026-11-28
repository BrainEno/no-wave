/**
 * The accessibility bar, applied to every surface the product owns.
 *
 * Why this file exists: the audit asked which surfaces "accessible" covers and
 * how that is proved, and answered that three of them were scanned while the
 * comment editor, the messages, the account pages, the search, the tag and
 * category pages, the archive and the dialogs were not. A bar that is only
 * applied to the pages somebody remembered is not a bar.
 *
 * So the bar is written down once — in [support/accessibility.ts](support/accessibility.ts)
 * and in [docs/testing/accessibility.md](../../docs/testing/accessibility.md) —
 * and this file applies it to every surface the product owns. The surfaces
 * are listed here rather than generated from the route table on purpose: a
 * generated list would scan whatever the router happens to have, and a
 * forgotten surface would be indistinguishable from a passing one.
 *
 * The rules of the layer (see docs/testing/end-to-end.md):
 * - selectors follow the accessibility tree, never CSS;
 * - every test creates its own account;
 * - a surface is scanned only once it is ready, because a scan of a page that
 *   is still assembling itself reports the loading state, not the surface;
 * - no axe rule is disabled and no element is excluded, on any surface.
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { test } from "./support/accessibility-stack.ts";
import {
  assertNoBlockingAxeViolations,
  assertTargetSize,
} from "./support/accessibility.ts";
import {
  BROWSER_PASSWORD,
  registerThroughForm,
  uniqueEmail,
} from "./support/accounts.ts";
import { editorState, publishWork } from "./support/works.ts";
import { signIn } from "./support/authoring-desk.ts";
import { tagAuthor } from "./support/tag-author.ts";
import { createSqliteClient } from "../apps/api/src/persistence/sqlite.ts";
import { createSqliteTaxonomyStore } from "../apps/api/src/persistence/sqlite-taxonomy-store.ts";

/** A surface to scan: where it is, and how a reader knows it has arrived. */
type Surface = {
  label: string;
  path: string;
  /** Waits for the surface to be the surface, not a half-drawn page. */
  ready?: (page: Page) => Promise<void>;
};

/**
 * A surface drawn by the server: its main landmark is enough.
 *
 * The wait deliberately does not ask for a heading. The bar includes "the page
 * has a level-one heading", and a readiness wait that demanded one would turn
 * that finding into a timeout — the test would still fail, but it would say
 * "the heading never appeared" instead of "this surface has no heading".
 */
async function drawn(page: Page): Promise<void> {
  await expect(page.locator("main").first()).toBeVisible();
}

/**
 * A surface the browser draws: its loading note has to be gone.
 *
 * A desk, an inbox or a following feed is assembled after the document
 * arrives, and a scan taken while the note is still up reports the loading
 * state rather than the surface.
 */
async function settled(page: Page): Promise<void> {
  await drawn(page);
  await expect(
    page.locator("main .nw-thread-note, main .nw-feed-note"),
  ).toHaveCount(0);
}

/** The author whose published work the scan reads. */
async function publishedAuthorId(
  request: APIRequestContext,
  api: string,
): Promise<string> {
  const response = await request.get(`${api}/api/v1/authors`);
  expect(
    response.status(),
    `reading the author directory: ${await response.text()}`,
  ).toBe(200);
  const authors = (await response.json()).data as { id: string }[];
  expect(
    authors.length,
    "the directory holds the published author",
  ).toBeGreaterThan(0);
  return authors[0]!.id;
}

/**
 * A category, written straight into the stack's own database.
 *
 * A category is an editorial structure: the API has no route that creates one
 * (that decision is still open — U-01), so the scan cannot make a category
 * the way a reader or an author would. It writes the row into the private
 * database of its own stack instead, which is the same thing the editorial
 * tool would eventually do, and it never touches a shared database.
 */
async function seedCategory(
  databasePath: string,
): Promise<{ slug: string; name: string }> {
  const db = createSqliteClient({ filename: databasePath });
  try {
    const category = createSqliteTaxonomyStore(db).createTaxonomy({
      actorId: "accessibility-scan-editor",
      actorIsEditor: true,
      kind: "category",
      slug: `accessibility-${Date.now().toString(36)}`,
      name: "无障碍扫描分类",
      locale: "zh-CN",
    });
    return { slug: category.slug, name: category.name };
  } finally {
    db.close();
  }
}

/**
 * An account the scan can write as, over the API rather than the browser.
 *
 * It uses the browser's password so that the same account can be handed to
 * the browser later: one account, one session, and the surfaces that need a
 * signed-in reader are the same reader's own surfaces.
 */
async function apiAccount(
  request: APIRequestContext,
  api: string,
): Promise<{ id: string; email: string; headers: Record<string, string> }> {
  const email = uniqueEmail("accessibility-api");
  const registered = await request.post(`${api}/api/v1/auth/register`, {
    data: { email, password: BROWSER_PASSWORD },
  });
  expect(
    registered.status(),
    `registering ${email}: ${await registered.text()}`,
  ).toBe(201);
  const { accessToken } = (await registered.json()).data as {
    accessToken: string;
  };
  const headers = { authorization: `Bearer ${accessToken}`, origin: api };
  const profile = await request.put(`${api}/api/v1/me/profile`, {
    data: {
      displayName: "扫描作者",
      bio: "无障碍扫描用的作者。",
      locale: "zh-CN",
    },
    headers,
  });
  expect(
    profile.status(),
    `creating the profile: ${await profile.text()}`,
  ).toBe(200);
  const me = await request.get(`${api}/api/v1/me`, { headers });
  expect(me.status(), `reading the account: ${await me.text()}`).toBe(200);
  const { id } = (await me.json()).data as { id: string };
  return { id, email, headers };
}

async function scanSurfaces(
  page: Page,
  surfaces: readonly Surface[],
): Promise<void> {
  for (const surface of surfaces) {
    await page.goto(surface.path);
    if (surface.ready) await surface.ready(page);
    else await drawn(page);
    await assertNoBlockingAxeViolations(page, surface.label);
  }
}

test.use({ colorScheme: "light" });

test("the public reading surfaces have no blocking accessibility violation", async ({
  page,
  request,
  accessibilityStack,
}) => {
  const api = accessibilityStack.apiBaseUrl;
  const { slug } = await publishWork(
    request,
    `无障碍扫描 ${Date.now().toString(36)}`,
    ["用于自动检查的正文。"],
    "zh-CN",
    api,
  );
  const authorId = await publishedAuthorId(request, api);
  const author = await tagAuthor(request, api);
  const tag = await author.tag(`扫描标签${Date.now().toString(36)}`);
  await author.work(`带标签的作品 ${Date.now().toString(36)}`, tag);
  const category = await seedCategory(accessibilityStack.databasePath);
  // The comment composer is part of the reading surface, so the reader is
  // signed in: a signed-out reader sees a notice where the composer is.
  await registerThroughForm(
    page,
    uniqueEmail("accessibility-reader"),
    "/account",
  );

  await scanSurfaces(page, [
    { label: "home", path: "/" },
    { label: "home (English)", path: "/en" },
    { label: "archive", path: "/articles" },
    { label: "search", path: "/search?q=%E6%97%A0%E6%B5%AA" },
    { label: "tags index", path: "/tags" },
    { label: "tag detail", path: `/tags/${tag.slug}` },
    { label: "categories index", path: "/categories" },
    { label: "category detail", path: `/categories/${category.slug}` },
    { label: "author directory", path: "/authors" },
    { label: "author profile", path: `/authors/${authorId}` },
    {
      label: "article",
      path: `/articles/${slug}`,
      ready: async (page) => {
        await drawn(page);
        await expect(page.getByLabel("评论内容")).toBeVisible();
      },
    },
    { label: "article (English)", path: `/en/articles/${slug}` },
  ]);
});

test("the account surfaces have no blocking accessibility violation", async ({
  page,
  request,
  accessibilityStack,
}) => {
  await registerThroughForm(
    page,
    uniqueEmail("accessibility-account"),
    "/account",
  );
  await scanSurfaces(page, [
    { label: "sign-in", path: "/sign-in" },
    { label: "forgot password", path: "/forgot-password" },
    { label: "reset password", path: "/reset-password" },
    { label: "verify email", path: "/verify-email" },
    { label: "account", path: "/account" },
    { label: "reading shelf", path: "/reading-list" },
  ]);
});

test("the private surfaces have no blocking accessibility violation", async ({
  page,
  request,
  accessibilityStack,
}) => {
  const api = accessibilityStack.apiBaseUrl;
  await registerThroughForm(
    page,
    uniqueEmail("accessibility-private"),
    "/messages",
  );
  const partner = await apiAccount(request, api);
  const session = await page.request.get("/api/authoring/session");
  expect(
    session.status(),
    `reading the browser session: ${await session.text()}`,
  ).toBe(200);
  const { id: actorId } = (await session.json()).data as { id: string };
  const conversation = await page.request.post("/api/authoring/inbox", {
    headers: {
      origin: new URL(page.url()).origin,
      "idempotency-key": crypto.randomUUID(),
    },
    data: { participantIds: [partner.id] },
  });
  expect(
    conversation.status(),
    `opening a conversation: ${await conversation.text()}`,
  ).toBe(201);
  const { id: conversationId } = (await conversation.json()).data as {
    id: string;
  };
  const sent = await page.request.post(
    `/api/authoring/inbox/${conversationId}/messages`,
    {
      headers: {
        origin: new URL(page.url()).origin,
        "idempotency-key": crypto.randomUUID(),
      },
      data: { body: "一封用来扫描私信页面的消息。" },
    },
  );
  expect(sent.status(), `sending a message: ${await sent.text()}`).toBe(201);
  // The other side answers, so the reader's own inbox has something in it: a
  // notification surface scanned while empty is a different surface.
  const answered = await request.post(
    `${api}/api/v1/conversations/${conversationId}/messages`,
    {
      headers: { ...partner.headers, "idempotency-key": crypto.randomUUID() },
      data: { body: "回信：用来扫描通知页面的消息。" },
    },
  );
  expect(
    answered.status(),
    `answering the conversation: ${await answered.text()}`,
  ).toBe(201);

  await scanSurfaces(page, [
    { label: "conversation list", path: "/messages", ready: settled },
    {
      label: "message thread",
      path: `/messages/${conversationId}`,
      ready: settled,
    },
    {
      label: "notifications",
      path: "/notifications",
      ready: async (page) => {
        await drawn(page);
        await expect(page.locator(".nw-authoring-inbox")).toBeVisible();
      },
    },
    { label: "following feed", path: "/feed", ready: settled },
  ]);
  expect(actorId.length).toBeGreaterThan(0);
});

test("the writing surfaces have no blocking accessibility violation", async ({
  page,
  request,
  accessibilityStack,
}) => {
  await registerThroughForm(page, uniqueEmail("accessibility-desk"), "/write");
  await expect(page.getByRole("heading", { name: /写作台/ })).toBeVisible();
  await scanSurfaces(page, [
    {
      label: "writing desk",
      path: "/write",
      ready: async (page) => {
        await drawn(page);
        await expect(page.getByLabel("作品正文")).toBeVisible();
      },
    },
    { label: "work library", path: "/write/library" },
    { label: "media library", path: "/write/media" },
    { label: "Notion import", path: "/write/notion" },
    { label: "collections", path: "/write/collections" },
    { label: "overlap", path: "/write/overlap" },
    { label: "terms", path: "/write/terms" },
    { label: "cadence", path: "/write/cadence" },
    { label: "parallel", path: "/write/parallel" },
    { label: "merge", path: "/write/merge" },
    { label: "vault", path: "/write/vault" },
    { label: "featured shelf", path: "/admin/featured" },
  ]);
});

test("the overlays have no blocking accessibility violation", async ({
  page,
  request,
  accessibilityStack,
}) => {
  const api = accessibilityStack.apiBaseUrl;
  const origin = new URL(accessibilityStack.webBaseUrl).origin;
  const account = await apiAccount(request, api);
  const title = `无障碍弹层 ${Date.now().toString(36)}`;
  const created = await request.post(`${api}/api/v1/articles`, {
    data: {
      title,
      editorState: editorState(["弹层也要能被读屏读到。"]),
      contentBlocksVersion: 1,
      publish: true,
    },
    headers: account.headers,
  });
  expect(created.status(), `publishing the work: ${await created.text()}`).toBe(
    201,
  );
  const { slug } = (await created.json()).data as { slug: string };
  await signIn(page, account.email, origin);

  // The menu is a dialog of its own, and it is the only place where the
  // language switch carries both a visible name and an accessible one.
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto(`/articles/${slug}`);
  await page.getByRole("button", { name: "选单", exact: true }).click();
  const menu = page.getByRole("dialog", { name: "选单" });
  await expect(menu).toBeVisible();
  await assertNoBlockingAxeViolations(page, "mobile menu");

  // The notification panel: a dialog that opens over the page it belongs to.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/articles/${slug}`);
  await page.getByRole("button", { name: "通知" }).first().click();
  const bell = page.getByRole("dialog", { name: "通知" });
  await expect(bell).toBeVisible();
  await assertNoBlockingAxeViolations(page, "notification panel");

  // The editor's own prompt dialog.
  await page.goto("/write");
  await expect(page.getByLabel("作品正文")).toBeVisible();
  await page.getByRole("button", { name: "链接", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await assertNoBlockingAxeViolations(page, "link prompt dialog");
  await page.keyboard.press("Escape");

  // And the confirmation that a destructive action asks for.
  await page.goto("/write/library");
  const remove = page.getByRole("button", { name: `删除《${title}》` });
  await expect(remove).toBeVisible();
  await remove.click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await assertNoBlockingAxeViolations(page, "confirmation dialog");
});

test("the first keyboard stop skips navigation to main on home, article and writing desk", async ({
  page,
  request,
  accessibilityStack,
}) => {
  const { slug } = await publishWork(
    request,
    `键盘阅读 ${Date.now().toString(36)}`,
    ["无障碍正文。"],
    "zh-CN",
    accessibilityStack.apiBaseUrl,
  );
  await page.goto("/");
  await assertSkip(page, "跳到正文");
  await page.goto(`/articles/${slug}`);
  await assertSkip(page, "跳到正文");
  await page.goto("/en");
  await assertSkip(page, "Skip to main content");
  await registerThroughForm(page, uniqueEmail("skip-link"), "/write");
  await page.reload();
  await expect(page.getByRole("heading", { name: /写作台/ })).toBeVisible();
  await assertSkip(page, "跳到正文");
});

test("navigation and reader controls have 44 pixel touch targets at desktop and mobile widths", async ({
  page,
  request,
  accessibilityStack,
}) => {
  const { slug } = await publishWork(
    request,
    `触控阅读 ${Date.now().toString(36)}`,
    ["无障碍正文。"],
    "zh-CN",
    accessibilityStack.apiBaseUrl,
  );
  await registerThroughForm(page, uniqueEmail("reader-size"), "/account");
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/articles/${slug}`);
    await assertTargetSize(
      page.locator(".nw-pill a:visible, .nw-pill button:visible"),
      `navigation ${width}`,
    );
    await assertTargetSize(
      page.locator(".nw-rs button"),
      `reader settings ${width}`,
    );
    await assertTargetSize(
      page.getByRole("link", { name: "无浪作者", exact: true }).first(),
      `author link ${width}`,
    );
    await assertTargetSize(
      page.locator(".nw-comment-toolbar button"),
      `comment toolbar ${width}`,
    );
    if (width === 390) {
      await page.getByRole("button", { name: "选单", exact: true }).click();
      await assertTargetSize(
        page.locator(".nw-menu a, .nw-menu button"),
        "mobile menu",
      );
      await page
        .getByRole("dialog", { name: "选单" })
        .getByRole("button", { name: "关闭" })
        .click();
    }
  }
  const author = page
    .getByRole("link", { name: "无浪作者", exact: true })
    .first();
  await author.click();
  await assertTargetSize(page.locator(".nw-follow-btn"), "follow control");
});

test("the writing toolbar has 44 pixel targets", async ({ page }) => {
  await registerThroughForm(page, uniqueEmail("toolbar-size"), "/write");
  await expect(page.getByRole("heading", { name: /写作台/ })).toBeVisible();
  await expect(page.getByLabel("作品正文")).toBeVisible();
  await assertTargetSize(
    page.locator(".nw-lexical-toolbar button"),
    "writing toolbar",
  );
});

test("the brand rail's accessible name contains its visible text in both locales", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const [path, visible, destination] of [
    ["/", "无浪潮 · No Wave — 独立文学出版", "首页"],
    ["/en", "NO WAVE — INDEPENDENT LITERARY PUBLISHING", "home"],
  ] as const) {
    await page.goto(path);
    const rail = page.locator(".nw-rail");
    await expect(rail).toHaveText(visible);
    await expect(rail).toHaveAccessibleName(
      `${visible} — ${path === "/" ? "无浪潮 No Wave 首页" : "No Wave home"}`,
    );
    await expect(rail).toHaveAttribute("href", path);
    await expect(rail).toHaveAccessibleName(new RegExp(destination));
    await assertNoBlockingAxeViolations(page, `brand rail ${path}`);
  }
});

async function assertSkip(page: Page, label: string): Promise<void> {
  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: label, exact: true });
  await expect(skip).toBeFocused();
  await expect(skip).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page.locator("main")).toBeFocused();
  await expect(page.locator("main")).toHaveAttribute("id", "top");
}
