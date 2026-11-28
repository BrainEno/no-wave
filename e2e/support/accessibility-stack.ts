import { test as base } from "./csp-fixture.ts";
import { startFontStack, type FontStack } from "./font-stack.ts";

/**
 * The accessibility scan runs against a disposable production stack.
 *
 * Why a stack of its own: the scan has to see a *populated* product — a
 * published work, a tag, a category, a conversation — and it must not depend
 * on what another test left behind in the shared suite's database. A scan that
 * sees an empty site checks the empty state; a scan that sees a full site
 * checks the full state. Neither tells the truth about both.
 *
 * The stack is shared by the whole file — one stack, then a page load per
 * surface — so the scan pays for the product boot once instead of once per
 * test. The article-creation budget is per API process, so a private stack
 * also means the scan cannot spend the suite's allowance.
 */
let shared: FontStack | null = null;

async function sharedStack(): Promise<FontStack> {
  if (!shared) shared = await startFontStack();
  return shared;
}

export const test = base.extend<{ accessibilityStack: FontStack }>({
  accessibilityStack: async ({}, runWithStack) => {
    await runWithStack(await sharedStack());
  },
  baseURL: async ({ accessibilityStack }, runWithBaseUrl) => {
    await runWithBaseUrl(accessibilityStack.webBaseUrl);
  },
});

// The stack outlives every test in the file and is closed once, at the end.
test.afterAll(async () => {
  const stack = shared;
  shared = null;
  await stack?.close();
});
