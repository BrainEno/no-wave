import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

/**
 * 我的互动 — the states that look alike on screen (ADR 0072).
 *
 * Four statements a reader can be shown, and only one of them is true at a
 * time:
 *
 *   - **未登录** — the session is gone; `401`.
 *   - **空列表** — the account follows nobody and wrote nothing; `200` with
 *     empty arrays.
 *   - **读取失败** — the read broke; `5xx`, or a body that is not a list.
 *   - **账户变更** — the account changed under the reader; `409
 *     ACCOUNT_CHANGED`.
 *
 * The last two are the ones that get confused. A broken read answered as
 * "you follow nobody" is a **lie about the reader's own relationships**: they
 * will go looking for a person who is there. And an account that changed is
 * neither of the other two — the read succeeded, the rows are simply
 * somebody else's now, and saying "the read failed" sends the reader into a
 * retry loop that will never succeed.
 *
 * Every assertion that claims "this branch does X" slices that branch. Two
 * previous parts shipped guards that searched the whole file and passed while
 * the branch was broken; the whole point is to not do that a third time.
 */

const viewPath = new URL("../components/public/interactions-view.tsx", import.meta.url);
const routePath = new URL("../../../../apps/web-rr/app/routes/interactions.tsx", import.meta.url);

/** The body of `if (<predicate>) { ... }`, up to its first `return;`. */
function branchBody(source: string, predicate: string): string {
  const start = source.indexOf(predicate);
  assert.ok(start > 0, `branch not found: ${predicate}`);
  const end = source.indexOf("return;", start);
  assert.ok(end > start, `branch has no early return: ${predicate}`);
  return source.slice(start, end);
}

test("the page is fetched by the browser, and the account is pinned", async () => {
  const source = await readFile(viewPath, "utf8");
  assert.ok(!/useLoaderData/.test(source), "the lists must not arrive pre-rendered");
  assert.match(source, /credentials: "same-origin"/, "the cookie is the identity");
  assert.match(source, /cache: "no-store"/, "a private list must not be cached");
  // The pinned account: the browser says which account the page was opened
  // for, and the BFF verifies it with the same token. Without the header the
  // page would show whatever the cookie happens to name.
  assert.match(source, /headers\[INTERACTION_EXPECTED_ACTOR_HEADER\]/);
  assert.match(source, /lease\.actorId/);
});

test("signed out is not an empty list", async () => {
  const source = await readFile(viewPath, "utf8");
  for (const predicate of [
    "if (followingResponse.status === 401)",
    "if (followersResponse.status === 401)",
    "if (commentsResponse.status === 401)",
  ]) {
    const branch = branchBody(source, predicate);
    assert.match(branch, /lease\.fail\("unauthenticated"\)/);
    assert.ok(!/kind: "ready"/.test(branch), "a 401 must never become a rendered list");
    assert.ok(!/kind: "failed"/.test(branch), "a signed-out reader is not a broken read");
  }
});

test("an account that changed is its own state, not a failed read", async () => {
  const source = await readFile(viewPath, "utf8");
  const branch = branchBody(source, "if (changed)");
  assert.match(branch, /lease\.fail\("account-changed"\)/);
  assert.ok(!/kind: "failed"/.test(branch), "the read succeeded; the account is what changed");
  // The `409` is only an account change when the body says so: `409` is also
  // what a version conflict answers, and a conflict is a different thing to
  // tell the reader about.
  assert.match(source, /response\.status !== 409/);
  assert.match(source, /apiErrorCode\(payload\) === "ACCOUNT_CHANGED"/);
});

test("a broken read is a broken read, and offers a retry", async () => {
  const source = await readFile(viewPath, "utf8");
  const branch = branchBody(source, "if (!followingResponse.ok || !followersResponse.ok || !commentsResponse.ok)");
  assert.match(branch, /kind: "failed"/);
  assert.ok(!/kind: "ready"/.test(branch), "a broken read must not render rows");
  // A malformed body is the same failure: a page where every row was
  // malformed is a broken read, not an empty list.
  assert.match(source, /if \(graph === null \|\| commentList === null\)/);
  assert.match(source, /setState\(\{ kind: "failed" \}\)/);
  // And the failure offers a retry — a read that failed for no stated reason
  // should be retryable.
  assert.match(source, /onClick=\{\(\) => void load\(\)\}/);
});

test("an empty list is an empty list, and says what it is", async () => {
  const source = await readFile(viewPath, "utf8");
  for (const list of ["following", "followers", "comments"]) {
    assert.match(
      source,
      new RegExp(`${list}\\.length === 0`),
      `the empty ${list} list is its own branch`,
    );
  }
  assert.match(source, /ui\.followingEmpty/);
  assert.match(source, /ui\.followersEmpty/);
  assert.match(source, /ui\.commentsEmpty/);
});

test("the page refuses to be server-rendered with private data", async () => {
  const route = await readFile(routePath, "utf8");
  // The shell decides only that there is a session. It must not read the
  // lists: the loader has no access token, and a list rendered into the
  // HTML would be a private list in a shared cache.
  assert.match(route, /hasUsableSession\(sessionMarkerFrom\(request\)\)/);
  assert.ok(!/listFollowing|listFollowers|listMyComments/.test(route));
  assert.match(route, /PRIVATE_PAGE_HEADERS/);
  assert.match(route, /noindex, nofollow/);
});
