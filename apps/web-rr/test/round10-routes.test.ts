import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const routesFile = new URL("../app/routes.ts", import.meta.url);

test("Round 10 publishing, editorial, discovery, newsletter, and submissions routes are registered", async () => {
  const source = await readFile(routesFile, "utf8");

  const requiredEntries = [
    'route("discover", "routes/discover.tsx")',
    'route("en/discover", "routes/discover.tsx", { id: "en-discover" })',
    'route("write/issues", "routes/write.issues.tsx")',
    'route("write/proofread", "routes/write.proofread.tsx")',
    'route("write/newsletter", "routes/write.newsletter.tsx")',
    'route("write/submissions", "routes/write.submissions.tsx")',
  'route("write/translate", "routes/write.translate.tsx")',
  ];

  for (const entry of requiredEntries) {
    assert.ok(source.includes(entry), `Missing route registration: ${entry}`);
  }
});

test("Round 10 authoring routes enforce session redirect and noindex robots metadata", async () => {
  const authoringRoutes = [
    "write.issues.tsx",
    "write.proofread.tsx",
    "write.newsletter.tsx",
    "write.submissions.tsx",
    "write.translate.tsx",
  ];

  for (const filename of authoringRoutes) {
    const content = await readFile(new URL(`../app/routes/${filename}`, import.meta.url), "utf8");
    assert.ok(content.includes("hasUsableSession"), `${filename} must check session marker`);
    assert.ok(content.includes("PRIVATE_PAGE_HEADERS"), `${filename} must export PRIVATE_PAGE_HEADERS`);
    assert.ok(content.includes("noindex, nofollow"), `${filename} must set noindex, nofollow`);
  }
});

test("Public discovery and transparency routes enforce cache policy, localeFor, and bilingual canonical metadata", async () => {
  const discover = await readFile(new URL("../app/routes/discover.tsx", import.meta.url), "utf8");
  assert.ok(discover.includes("PRIVATE_PAGE_HEADERS"), "discover.tsx must keep PRIVATE_PAGE_HEADERS because it renders per-query ?q=");
  assert.ok(discover.includes("localeFor"), "discover.tsx must use localeFor(url)");
  assert.ok(discover.includes("metaDescriptors"), "discover.tsx must use metaDescriptors for canonical & hreflang");
  assert.ok(discover.includes('"zh-CN"'), "discover.tsx must declare zh-CN hreflang alternate");

  const transparency = await readFile(new URL("../app/routes/transparency.tsx", import.meta.url), "utf8");
  assert.ok(transparency.includes("PUBLIC_PAGE_HEADERS"), "transparency.tsx must export PUBLIC_PAGE_HEADERS");
  assert.ok(transparency.includes("localeFor"), "transparency.tsx must use localeFor(url)");
  assert.ok(transparency.includes("metaDescriptors"), "transparency.tsx must use metaDescriptors for canonical & hreflang");
  assert.ok(transparency.includes('"zh-CN"'), "transparency.tsx must declare zh-CN hreflang alternate");

  for (const filename of ["write.newsletter.tsx", "write.submissions.tsx"]) {
    const content = await readFile(new URL(`../app/routes/${filename}`, import.meta.url), "utf8");
    assert.ok(content.includes("localeFor"), `${filename} must derive locale dynamically via localeFor(url)`);
  }
});
