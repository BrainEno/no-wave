import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  API_PACKAGE_VERSION,
  isValidServiceVersion,
  readPackageVersion,
  resolveServiceVersion,
} from "./service-version.ts";

const API_PACKAGE_JSON = fileURLToPath(new URL("../../package.json", import.meta.url));

test("API_PACKAGE_VERSION stays aligned with apps/api/package.json", () => {
  const pkg = JSON.parse(readFileSync(API_PACKAGE_JSON, "utf8")) as { version: string };
  assert.equal(API_PACKAGE_VERSION, pkg.version);
  assert.equal(resolveServiceVersion({}), pkg.version);
});

test("resolveServiceVersion reflects changes in package.json without hardcoded route literals", () => {
  const dir = mkdtempSync(join(tmpdir(), "nw-version-"));
  try {
    const manifest = join(dir, "package.json");
    writeFileSync(manifest, JSON.stringify({ name: "@no-wave/api", version: "1.4.2-rc.1" }));
    assert.equal(readPackageVersion(manifest), "1.4.2-rc.1");
    assert.equal(resolveServiceVersion({}, manifest), "1.4.2-rc.1");

    writeFileSync(manifest, JSON.stringify({ name: "@no-wave/api", version: "2.0.0" }));
    assert.equal(resolveServiceVersion({}, manifest), "2.0.0");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveServiceVersion honors a valid NO_WAVE_BUILD_VERSION override and ignores malformed ones", () => {
  assert.equal(
    resolveServiceVersion({ NO_WAVE_BUILD_VERSION: "0.1.0+sha.94275df2" }),
    "0.1.0+sha.94275df2",
  );
  assert.equal(
    resolveServiceVersion({ NO_WAVE_BUILD_VERSION: "  2026.12.22-r1  " }),
    "2026.12.22-r1",
  );

  // Invalid / control-character / whitespace / overly long overrides fall back cleanly.
  assert.equal(resolveServiceVersion({ NO_WAVE_BUILD_VERSION: "   " }), API_PACKAGE_VERSION);
  assert.equal(resolveServiceVersion({ NO_WAVE_BUILD_VERSION: "0.1.0\r\nX-Injected: 1" }), API_PACKAGE_VERSION);
  assert.equal(resolveServiceVersion({ NO_WAVE_BUILD_VERSION: "v 1.0" }), API_PACKAGE_VERSION);
  assert.equal(resolveServiceVersion({ NO_WAVE_BUILD_VERSION: "-leading-dash" }), API_PACKAGE_VERSION);
  assert.equal(resolveServiceVersion({ NO_WAVE_BUILD_VERSION: "1".repeat(65) }), API_PACKAGE_VERSION);
});

test("readPackageVersion fails fast on invalid or missing version metadata", () => {
  const dir = mkdtempSync(join(tmpdir(), "nw-version-bad-"));
  try {
    const badJson = join(dir, "bad.json");
    writeFileSync(badJson, "{ not-json");
    assert.throws(() => readPackageVersion(badJson), /Invalid JSON/);

    const missingVersion = join(dir, "missing.json");
    writeFileSync(missingVersion, JSON.stringify({ name: "@no-wave/api" }));
    assert.throws(() => readPackageVersion(missingVersion), /valid non-empty "version"/);

    const blankVersion = join(dir, "blank.json");
    writeFileSync(blankVersion, JSON.stringify({ name: "@no-wave/api", version: "  " }));
    assert.throws(() => readPackageVersion(blankVersion), /valid non-empty "version"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("isValidServiceVersion validates version token grammar", () => {
  assert.equal(isValidServiceVersion("0.1.0"), true);
  assert.equal(isValidServiceVersion("1.2.3-beta.1+build.42"), true);
  assert.equal(isValidServiceVersion(""), false);
  assert.equal(isValidServiceVersion(null), false);
  assert.equal(isValidServiceVersion("0.1.0; rm -rf /"), false);
});
