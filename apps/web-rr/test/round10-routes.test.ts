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

test("Public discovery and transparency routes export PUBLIC_PAGE_HEADERS and bilingual canonical metadata", async () => {
  for (const filename of ["discover.tsx", "transparency.tsx"]) {
    const content = await readFile(new URL(`../app/routes/${filename}`, import.meta.url), "utf8");
    assert.ok(content.includes("PUBLIC_PAGE_HEADERS"), `${filename} must export PUBLIC_PAGE_HEADERS`);
    assert.ok(content.includes("metaDescriptors"), `${filename} must use metaDescriptors for canonical & hreflang`);
    assert.ok(content.includes('"zh-CN"'), `${filename} must declare zh-CN hreflang alternate`);
  }
});
