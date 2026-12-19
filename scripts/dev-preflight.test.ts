import assert from "node:assert/strict";
import test from "node:test";

import { devChainRefusal } from "./dev.ts";
import { resolveLocalDevConfig } from "./lib/local-dev-config.ts";

/**
 * The development chain's refusal has the API's scope.
 *
 * The API's gate lives inside the SQLite provider's factory
 * (`apps/api/src/infrastructure/persistence-runtime.ts`), so it applies to a
 * SQLite data tier and to nothing else. A chain-level refusal that ignored
 * that scope would refuse runs that work — a PostgreSQL deployment on
 * Windows under Bun, or a `--web-only` run — and refusing something that
 * works is a bug, not caution.
 */

const windows = "win32" as const;

test("Bun on Windows is refused for a SQLite data tier", () => {
  // Given the default configuration: no DATABASE_URL and no DATABASE_PROVIDER
  const config = resolveLocalDevConfig({});
  assert.equal(
    config.persistence.provider,
    "sqlite",
    "the default local configuration is SQLite",
  );

  // When the chain would run the API and the worker under Bun on Windows
  const refusal = devChainRefusal({
    runtime: "bun",
    config,
    webOnly: false,
    platform: windows,
  });

  // Then it is refused, with the reason and the way out
  assert.equal(refusal.refused, true);
  assert.equal(refusal.hazards.length, 1);
  assert.match(refusal.hazards[0]!.symptom, /EBUSY/);
  assert.match(refusal.hazards[0]!.remedy, /PostgreSQL/);
});

test("PostgreSQL is allowed on Windows under Bun", () => {
  // Given a PostgreSQL configuration
  const config = resolveLocalDevConfig({
    DATABASE_URL: "postgres://postgres:postgres@127.0.0.1:5432/no_wave_dev",
  });
  assert.equal(config.persistence.provider, "postgres");

  // When the chain would run the API and the worker under Bun on Windows
  const refusal = devChainRefusal({
    runtime: "bun",
    config,
    webOnly: false,
    platform: windows,
  });

  // Then it is allowed: the API's SQLite gate never runs for this provider
  assert.equal(refusal.refused, false);
  assert.deepEqual(refusal.hazards, []);
});

test("an explicit DATABASE_PROVIDER is the provider the chain reads", () => {
  const config = resolveLocalDevConfig({ DATABASE_PROVIDER: "postgres" });
  assert.equal(config.persistence.provider, "postgres");
  assert.equal(
    devChainRefusal({
      runtime: "bun",
      config,
      webOnly: false,
      platform: windows,
    }).refused,
    false,
  );
});

test("a Web-only run is allowed on Windows under Bun", () => {
  // Given the default SQLite configuration
  const config = resolveLocalDevConfig({});

  // When the chain starts no API and no worker
  const refusal = devChainRefusal({
    runtime: "bun",
    config,
    webOnly: true,
    platform: windows,
  });

  // Then it is allowed: no process opens a database file
  assert.equal(refusal.refused, false);
  assert.deepEqual(refusal.hazards, []);
});

test("Node.js is allowed on Windows", () => {
  const config = resolveLocalDevConfig({});
  const refusal = devChainRefusal({
    runtime: "node",
    config,
    webOnly: false,
    platform: windows,
  });
  assert.equal(refusal.refused, false);
  assert.deepEqual(refusal.hazards, []);
});
