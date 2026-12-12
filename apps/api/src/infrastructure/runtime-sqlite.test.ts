import assert from "node:assert/strict";
import test from "node:test";

import {
  inspectSqliteRuntime,
  measureSqliteSurface,
  sqliteHazards,
  sqlitePlatform,
  sqliteRuntimeLogEvent,
} from "./runtime-sqlite.ts";
import { describeRuntimeIdentity } from "./runtime-identity.ts";

test("the platform is named in the vocabulary the hazards use", () => {
  assert.equal(sqlitePlatform("win32"), "win32");
  assert.equal(sqlitePlatform("darwin"), "darwin");
  assert.equal(sqlitePlatform("linux"), "linux");
  assert.equal(sqlitePlatform("freebsd"), "other");
});

test("the surface probe measures the driver this process actually has", () => {
  const checks = measureSqliteSurface();
  const byCapability = new Map(checks.map(check => [check.capability, check]));
  // These two are what the adapter relies on; a driver without them cannot
  // serve the repository's queries.
  assert.equal(byCapability.get("statement.setReadBigInts")?.present, true);
  assert.equal(byCapability.get("database.function")?.present, true);
  assert.equal(byCapability.get("database.isOpen")?.present, true);
  // Every check explains itself: a capability report that only says
  // "present" leaves the reader guessing what to do about it.
  for (const check of checks) {
    assert.ok(check.note.length > 0, `${check.capability} has no note`);
  }
});

test("the measured difference is recorded rather than discovered later", () => {
  const checks = measureSqliteSurface();
  const close = checks.find(check => check.capability === "statement.close");
  assert.ok(close, "the statement.close capability is measured");
  const runtime = describeRuntimeIdentity().runtime;
  // Bun's `StatementSync` never had `close()`. Node.js had it until 24.19
  // removed it, so the measured difference is now "absent on both" rather
  // than "Node has it, Bun does not".
  //
  // The assertion stays a capability check rather than a tautology: it fails
  // if *either* runtime reintroduces the method, which is the event that
  // would make the repository's "never call statement.close()" rule worth
  // revisiting. It deliberately does not consult a pinned version — that is
  // what let the old form pass on a floating `node-version` and then fail
  // once the runner moved past 24.18.
  //
  // On an older Node.js the failure is a version complaint, not a
  // regression, and it says so: `.nvmrc` names the version the repository
  // tests against.
  assert.equal(
    close.present,
    false,
    `${runtime} exposes statement.close(); the adapter finalizes statements ` +
      `through the database and must never call it. On Node.js this method ` +
      `was removed in 24.19 — if this process predates that, move to the ` +
      `version in .nvmrc rather than working around the probe.`,
  );
  assert.match(close.note, /never call statement\.close\(\)/);
});

test("Bun on Windows is refused with the two ways out", () => {
  const capabilities = inspectSqliteRuntime({ runtime: "bun", platform: "win32" });
  assert.equal(capabilities.usable, false);
  assert.ok(capabilities.refusal);
  assert.match(capabilities.refusal, /EBUSY/);
  assert.match(capabilities.refusal, /Node\.js/);
  assert.match(capabilities.refusal, /PostgreSQL/);
  // The hazard is reported as a hazard, not only as a refusal.
  const hazard = capabilities.hazards.find(item => item.id === "bun-windows-unvalidated");
  assert.ok(hazard);
  assert.equal(hazard.applies, true);
});

test("the same runtime on another platform is allowed", () => {
  for (const platform of ["linux", "darwin", "other"] as const) {
    const capabilities = inspectSqliteRuntime({ runtime: "bun", platform });
    assert.equal(capabilities.usable, true, platform);
    assert.equal(capabilities.refusal, null);
  }
  const node = inspectSqliteRuntime({ runtime: "node", platform: "win32" });
  assert.equal(node.usable, true);
});

test("the hazard table is empty of surprises: exactly one combination is refused", () => {
  const refused: string[] = [];
  for (const runtime of ["node", "bun"] as const) {
    for (const platform of ["win32", "darwin", "linux", "other"] as const) {
      for (const hazard of sqliteHazards({ runtime, platform })) {
        if (hazard.applies) refused.push(`${runtime}/${platform}:${hazard.id}`);
      }
    }
  }
  assert.deepEqual(refused, ["bun/win32:bun-windows-unvalidated"]);
});

test("the startup event names the driver, the platform and what is missing", () => {
  const capabilities = inspectSqliteRuntime({ runtime: "node", platform: "linux" });
  const event = sqliteRuntimeLogEvent(capabilities);
  // The name is the same under both runtimes: the parity check compares
  // event names and counts.
  assert.equal(event.event, "api.sqlite_runtime");
  assert.equal(event.level, "info");
  assert.equal(event.runtime, "node");
  assert.equal(event.platform, "linux");
  assert.equal(event.usable, true);
  assert.match(event.message, /checked capabilities/);
});

test("a refused runtime is reported as a warning with its remedy", () => {
  const capabilities = inspectSqliteRuntime({ runtime: "bun", platform: "win32" });
  const event = sqliteRuntimeLogEvent(capabilities);
  assert.equal(event.level, "warn");
  assert.equal(event.usable, false);
  assert.match(event.message, /EBUSY/);
  assert.match(event.message, /PostgreSQL/);
});

test("the missing capabilities are named, not summarised away", () => {
  const capabilities = inspectSqliteRuntime({
    runtime: "bun",
    platform: "linux",
    checks: [
      { capability: "statement.setReadBigInts", present: true, note: "" },
      { capability: "statement.close", present: false, note: "" },
    ],
  });
  const event = sqliteRuntimeLogEvent(capabilities);
  assert.equal(event.missingCapabilities, "statement.close");
});
