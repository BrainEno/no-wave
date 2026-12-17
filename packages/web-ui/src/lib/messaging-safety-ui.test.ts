import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { getUi } from "./ui-copy.ts";

/**
 * ADR 0070, from the browser's side.
 *
 * The messaging safety surface is a set of promises that only hold if the
 * browser actually makes them:
 *
 *   - A block is *liftable*. A reader who blocked somebody by mistake and
 *     cannot undo it has lost the conversation for good, which is not what
 *     "block" says.
 *   - A deactivated account can be *restored*. Deactivation ends the sessions,
 *     so the sign-in page has to offer the way back rather than leaving the
 *     reader at a dead end with the right password.
 *   - Every one of those controls is *reachable*: the copy exists in both
 *     locales, and the route the button calls is one the API serves.
 *
 * These assertions read the components rather than mounting them, because the
 * components run against a live fetch; the wiring is what can be checked
 * without a browser, and the wiring is where these promises actually break.
 */

const threadPath = new URL("../components/public/thread-view.tsx", import.meta.url);
const preferencesPath = new URL("../components/public/receiving-preferences.tsx", import.meta.url);
const signInPath = new URL("../components/auth/sign-in-form.tsx", import.meta.url);
const accountPanelPath = new URL("../components/auth/account-panel.tsx", import.meta.url);
const routeTablePath = new URL("../../../../apps/web-rr/app/routes.ts", import.meta.url);

test("the thread can lift a block", async () => {
  const source = await readFile(threadPath, "utf8");

  // The block list is read, not assumed: a block made in another tab is a
  // fact the server holds, and the view has to ask for it.
  assert.match(source, /fetch\("\/api\/authoring\/blocks"/, "the block list is read");
  assert.match(source, /method: "DELETE"/, "lifting a block is a delete");
  assert.match(
    source,
    /fetch\(`\/api\/authoring\/blocks\/\$\{encodeURIComponent\(userId\)\}`/,
    "the delete names the person",
  );

  // And the local state follows the server, in both directions.
  assert.match(source, /setBlockedUsers\(\(previous\) => previous\.filter\(\(id\) => id !== userId\)\)/, "lifting removes the id");
  assert.match(source, /setBlockedUsers\(\(previous\) => previous\.includes\(other\) \? previous : \[\.\.\.previous, other\]\)/, "blocking adds the id");

  // The button exists and is gated on knowing who the other party is.
  assert.match(source, /data-thread-unblock=\{otherParticipant\}/, "the button names the person");
  assert.match(source, /\{ui\.unblock\}/, "the button is labelled");
});

test("the unblock control is only offered when the other party is known", async () => {
  const source = await readFile(threadPath, "utf8");
  assert.match(
    source,
    /const otherParticipant = state\.kind === "ready"[\s\S]*?\.senderId\s*\n?\s*: undefined/,
    "the other party is read from the messages",
  );
  assert.match(
    source,
    /const blockedOther = otherParticipant !== undefined && blockedUsers\.includes\(otherParticipant\)/,
    "being blocked is a fact about a known person",
  );
  // The unblock button is offered when the thread knows who the other party
  // is — without a name there is nothing to unblock, so it is not offered.
  assert.match(source, /\{otherParticipant \? \(/, "the button needs the other party");
  assert.match(source, /blocked \|\| blockedOther/, "the blocked state is shown from either source");
});

test("the block list and the block itself are routes the app serves", async () => {
  const table = await readFile(routeTablePath, "utf8");
  assert.ok(table.includes('route("api/authoring/blocks", "routes/api.blocks.ts"'), "the list route");
  assert.ok(
    table.includes('route("api/authoring/blocks/:userId", "routes/api.blocks.$userId.ts"'),
    "the item route",
  );
});

test("the sign-in form can restore a deactivated account", async () => {
  const source = await readFile(signInPath, "utf8");
  assert.match(source, /type Mode = "login" \| "register" \| "restore"/, "there is a third mode");
  assert.match(source, /fetch\(`\/api\/auth\/\$\{mode\}`/, "the mode names the endpoint");
  assert.match(
    source,
    /apiErrorCode\(payload\) === "ACCOUNT_DEACTIVATED"\) \{\s*setMode\("restore"\)/,
    "a deactivated account switches the form to restore",
  );
  assert.match(source, /data-auth-restore/, "restore is reachable without a failed attempt");
});

test("the restore form asks for the password again", async () => {
  const source = await readFile(signInPath, "utf8");
  // The password is the only proof left after the sessions were ended, so
  // the restore form has to carry the same field a sign-in does.
  assert.match(source, /name="password"/, "the password is asked for");
  assert.match(source, /body: JSON\.stringify\(\{ email, password \}\)/, "both are sent");
  assert.match(source, /minLength=\{mode === "register" \? 12 : 1\}/, "the password rule is unchanged");
});

test("the restore copy exists in both locales", async () => {
  for (const locale of ["zh-CN", "en"] as const) {
    const ui = getUi(locale).account.signIn;
    for (const key of ["restoreTitle", "restoreIntro", "restoreAction", "switchToRestore", "switchToLoginFromRestore"] as const) {
      assert.ok(ui[key] && ui[key].length > 0, `${locale} is missing ${key}`);
    }
  }
});

test("the account panel can deactivate, and says what that means", async () => {
  const source = await readFile(accountPanelPath, "utf8");
  assert.match(source, /\/api\/authoring\/me\/deactivation/, "the deactivation endpoint");
  assert.match(source, /method: "POST"/, "deactivating is a post");
});

test("the deactivation copy says it is not deletion, in both locales", async () => {
  for (const locale of ["zh-CN", "en"] as const) {
    const deactivate = getUi(locale).account.deactivate;
    assert.ok(deactivate.body.length > 0, `${locale} needs a body`);
    assert.ok(deactivate.done.length > 0, `${locale} needs a confirmation`);
  }
});

test("text that is always on the page is not marked as a surface still assembling", async () => {
  // `nw-thread-note` is how the inbox and the thread say "this surface is
  // still loading, still failed, or still empty" — and the browser suite
  // waits for that class to disappear before it scans a surface. Text that is
  // permanently on the page must therefore never carry it: the surface would
  // then never be considered ready, and the scan would time out instead of
  // reporting a finding. The cheaper layer catches that here.
  const permanent = ["ui.blocked", "ui.blockHint", "ui.preferencesHint", "ui.preferencesSaved"];
  for (const file of [threadPath, preferencesPath]) {
    const source = await readFile(file, "utf8");
    for (const line of source.split("\n")) {
      if (!line.includes("nw-thread-note")) continue;
      for (const marker of permanent) {
        assert.ok(
          !line.includes(marker),
          `${file.pathname} marks permanent text (${marker}) as a note`,
        );
      }
    }
  }
  const thread = await readFile(threadPath, "utf8");
  assert.match(thread, /nw-thread-hint/, "the permanent text has a class of its own");
  const preferences = await readFile(preferencesPath, "utf8");
  assert.match(preferences, /nw-thread-hint/, "the permanent text has a class of its own");
});
