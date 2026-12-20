import assert from "node:assert/strict";
import test from "node:test";

import {
  RuntimeRefusalError,
  chainHazards,
  chainIsRefused,
  describeHazards,
} from "./runtime-hazards.ts";

/**
 * The chain refuses what the API refuses — in the same scope, with the same
 * words. The scope is the API's own: the gate lives inside the SQLite
 * provider's factory, so it applies to a SQLite data tier and to nothing
 * else.
 */
const sqliteDataTier = {
  provider: "sqlite",
  startsDataTier: true,
} as const;

test("Linux refuses nothing, because the defect is Windows-only", () => {
  for (const runtime of ["node", "bun"] as const) {
    assert.deepEqual(
      chainHazards({ ...sqliteDataTier, runtime, platform: "linux" }),
      [],
    );
  }
});

test("Windows refuses Bun for the SQLite close defect, and not Node.js", () => {
  const bun = chainHazards({
    ...sqliteDataTier,
    runtime: "bun",
    platform: "win32",
  });
  assert.equal(bun.length, 1);
  assert.equal(bun[0]!.id, "bun-windows-unvalidated");
  assert.match(bun[0]!.symptom, /EBUSY/);
  assert.match(bun[0]!.remedy, /Node\.js/);
  assert.match(bun[0]!.remedy, /PostgreSQL/);

  assert.deepEqual(
    chainHazards({ ...sqliteDataTier, runtime: "node", platform: "win32" }),
    [],
  );
});

test("the refusal answers the question a caller asks", () => {
  const refused = chainIsRefused({
    ...sqliteDataTier,
    runtime: "bun",
    platform: "win32",
  });
  assert.equal(refused.refused, true);
  assert.equal(refused.hazards.length, 1);

  const allowed = chainIsRefused({
    ...sqliteDataTier,
    runtime: "bun",
    platform: "linux",
  });
  assert.equal(allowed.refused, false);
  assert.deepEqual(allowed.hazards, []);
});

test("the sentence names the symptom before the way out", () => {
  const [line] = describeHazards(
    chainHazards({ ...sqliteDataTier, runtime: "bun", platform: "win32" }),
  );
  assert.ok(line);
  assert.match(line, /EBUSY/);
  const symptomAt = line.indexOf("EBUSY");
  const remedyAt = line.indexOf("Node.js");
  assert.ok(symptomAt >= 0 && remedyAt > symptomAt);
});

test("nothing to refuse produces nothing to print", () => {
  assert.deepEqual(describeHazards([]), []);
});

/**
 * The fixed matrix of P0-1: the chain refuses the Bun/Windows combination
 * only where the API would refuse it too.
 */
test("the chain refuses Bun on Windows only for a SQLite data tier", () => {
  // Given a Windows machine and the Bun runtime
  const windowsBun = { runtime: "bun", platform: "win32" } as const;

  // When the chain starts the data tier on SQLite, it is refused
  assert.equal(
    chainIsRefused({ ...windowsBun, ...sqliteDataTier }).refused,
    true,
    "the API refuses this combination itself, so the chain must refuse it too",
  );

  // When the provider is PostgreSQL, it is allowed: that provider has no
  // such handle, and the API's gate never runs.
  assert.equal(
    chainIsRefused({
      ...windowsBun,
      provider: "postgres",
      startsDataTier: true,
    }).refused,
    false,
    "a PostgreSQL deployment on Windows under Bun is not the API's refused combination",
  );

  // When the chain starts no data tier at all, it is allowed: no process
  // opens a database file.
  assert.equal(
    chainIsRefused({
      ...windowsBun,
      provider: "sqlite",
      startsDataTier: false,
    }).refused,
    false,
    "a run that starts neither the API nor the worker never opens the database",
  );

  // When the runtime is Node.js, it is allowed.
  assert.equal(
    chainIsRefused({
      runtime: "node",
      platform: "win32",
      ...sqliteDataTier,
    }).refused,
    false,
    "Node.js on Windows is the combination the repository supports",
  );
});

test("an unknown provider is not the refused one", () => {
  // A provider with no registered adapter fails in the API with its own
  // sentence; it is not the SQLite combination, so the chain does not
  // refuse it here.
  assert.equal(
    chainIsRefused({
      runtime: "bun",
      platform: "win32",
      provider: "mongodb",
      startsDataTier: true,
    }).refused,
    false,
  );
});

test("the refusal error carries the sentences it prints", () => {
  const refusal = chainIsRefused({
    ...sqliteDataTier,
    runtime: "bun",
    platform: "win32",
  });
  const error = new RuntimeRefusalError(refusal.hazards);
  assert.ok(error instanceof Error);
  assert.equal(error.name, "RuntimeRefusalError");
  assert.equal(error.hazards.length, 1);
  assert.match(error.message, /EBUSY/);
  assert.match(error.message, /Node\.js/);
  // The message is the sentence the chain prints, so a caller does not have
  // to re-derive it.
  assert.equal(error.message, describeHazards(refusal.hazards).join("\n"));
});
