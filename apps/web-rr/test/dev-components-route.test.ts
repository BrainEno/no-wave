import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

import {
  DEV_GALLERY_HEADERS,
  assertDevGalleryAccess,
  isDevGalleryEnabled,
} from "../app/lib/dev-gallery-guard.ts";

test("dev gallery guard disables /dev/components in production with 404 no-store", () => {
  assert.equal(isDevGalleryEnabled(false), false);
  assert.equal(isDevGalleryEnabled(true), true);
  // Outside Vite dev server (e.g. plain Node/production), defaults fail-closed to false.
  assert.equal(isDevGalleryEnabled(), false);

  assert.doesNotThrow(() => assertDevGalleryAccess(true));

  let caught: unknown = null;
  try {
    assertDevGalleryAccess(false);
  } catch (err) {
    caught = err;
  }
  assert.ok(caught instanceof Response, "production access must throw a 404 Response");
  assert.equal(caught.status, 404);
  assert.equal(caught.headers.get("cache-control"), "no-store");
  assert.equal(caught.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.equal(DEV_GALLERY_HEADERS["cache-control"], "no-store");
});

test("routes.ts registers the dev/components route", () => {
  const routesPath = resolve(import.meta.dirname, "../app/routes.ts");
  const content = readFileSync(routesPath, "utf8");
  assert.match(content, /route\("dev\/components",\s*"routes\/dev\.components\.tsx"\)/);
});
