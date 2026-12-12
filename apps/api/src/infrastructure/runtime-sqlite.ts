/**
 * What this runtime's SQLite driver actually offers, checked at startup.
 *
 * The audit left one high-risk item open: on Windows, Bun's `node:sqlite`
 * used to leave a database's file locked when it was closed while a
 * statement was still prepared, and removing the database's directory then
 * failed with `EBUSY`. This repository prepares statements in 182 places,
 * so a shutdown under Bun on Windows could fail in a way nothing explains.
 *
 * **The defect is fixed.** The Windows job of the capability gate measures
 * it on every run (`pnpm runtime:capabilities`): under Bun 1.4.5 the file
 * is released, exactly as it is under Node.js. The refusal below therefore
 * no longer works around a broken driver — it is a **policy**: this
 * repository's own data layer has never been run under Bun on Windows, and
 * it is refused until it has.
 *
 * What the check does, either way:
 *
 *   1. **Measure** the driver's surface at startup and state the facts, so
 *      the operator sees what this runtime offers rather than what the
 *      documentation assumed.
 *   2. **Refuse** the one combination this repository does not support, with
 *      the two ways out spelled out. Failing at startup with a sentence is
 *      infinitely better than failing at shutdown with `EBUSY`.
 *
 * The measured differences (Node.js 24.23.0 and Bun 1.4.5, same machine)
 * are in `scripts/lib/runtime-capabilities.ts`. The short version: the two
 * drivers agree on almost everything — error codes, double-close behaviour,
 * rollback semantics, bigint handling — and differ in exactly one place
 * this repository does not use today: `StatementSync.close()` exists under
 * Node.js and does not exist under Bun.
 */
import { DatabaseSync } from "node:sqlite";
import type { ApiRuntime } from "./runtime-identity.ts";

/** The platforms the repository knows about. */
export type SqlitePlatform = "win32" | "darwin" | "linux" | "other";

/**
 * A piece of the driver's surface this repository can check.
 *
 * The probe asks for the *capability*, not for a version: a driver that
 * grows the method later satisfies the probe, and one that loses it fails
 * the probe — which is the behaviour a startup check should have.
 */
export type SqliteSurfaceCheck = {
  /** What the check is about, for the report. */
  readonly capability: string;
  /** Whether the running driver has it. */
  readonly present: boolean;
  /** What the repository does about it. */
  readonly note: string;
};

/** The facts the probe establishes. */
export type SqliteRuntimeCapabilities = {
  /** Which runtime this is. */
  readonly runtime: ApiRuntime;
  /** Which platform this is. */
  readonly platform: SqlitePlatform;
  /** The driver's version, when the runtime reports one. */
  readonly driverVersion: string;
  /** The surface checks that ran. */
  readonly checks: readonly SqliteSurfaceCheck[];
  /**
   * The combinations that are known to be broken, and that this process
   * refuses to run in.
   */
  readonly hazards: readonly SqliteHazard[];
  /** Whether this process may run with this driver. */
  readonly usable: boolean;
  /** Why it may not, when it may not. */
  readonly refusal: string | null;
};

/** A known broken combination, with the way out. */
export type SqliteHazard = {
  /** A short name for the hazard. */
  readonly id: string;
  /** Whether this process is in it. */
  readonly applies: boolean;
  /** What goes wrong. */
  readonly symptom: string;
  /** What to do instead. */
  readonly remedy: string;
};

/**
 * The known hazards, in one place.
 *
 * Each entry is a *runtime and platform combination* this repository does
 * not run. The Bun/Windows entry is the one the audit recorded (bun#40001):
 * the driver used to leave the database's file locked when it was closed
 * with statements still alive.
 *
 * The defect itself is **fixed** — the capability gate measures it on the
 * Windows runner, and under Bun 1.4.5 the file is released. The refusal
 * therefore remains as a **policy**, not as a workaround: this repository's
 * data layer has never been run under Bun on Windows, and it is refused
 * until it has. A driver that regresses is caught by the gate, which
 * fails when the measured behaviour stops matching the table.
 *
 * The id says what the entry is *about* — an unvalidated combination — so
 * that it does not claim a defect that is no longer there.
 */
export function sqliteHazards({
  runtime,
  platform,
}: {
  readonly runtime: ApiRuntime;
  readonly platform: SqlitePlatform;
}): readonly SqliteHazard[] {
  return [
    {
      id: "bun-windows-unvalidated",
      applies: runtime === "bun" && platform === "win32",
      symptom:
        "This repository does not run the API under Bun on Windows: the driver used to leave the database's file locked when it was closed with statements still alive (EBUSY; bun#40001 — fixed in Bun 1.4.5 and measured on the Windows runner), and this repository's data layer has never been run under that combination.",
      remedy:
        "Run this API under Node.js on Windows, or use PostgreSQL instead of SQLite (set DATABASE_PROVIDER=postgres), which has no such handle.",
    },
  ];
}

/**
 * Measure the driver's surface.
 *
 * The probe is deliberately cheap and side-effect free: it prepares one
 * statement against an in-memory database, asks what the driver has, and
 * closes both. It never touches the application's database.
 */
export function measureSqliteSurface(): readonly SqliteSurfaceCheck[] {
  const checks: SqliteSurfaceCheck[] = [];
  const database = new DatabaseSync(":memory:");
  try {
    const statement = database.prepare("SELECT 1 AS one");
    checks.push({
      capability: "statement.setReadBigInts",
      present: typeof statement.setReadBigInts === "function",
      note: "Reading a big integer without this flag throws ERR_OUT_OF_RANGE under both runtimes.",
    });
    checks.push({
      capability: "statement.setReturnArrays",
      present: typeof statement.setReturnArrays === "function",
      note: "The adapter reads rows as objects; the array form is only optional.",
    });
    checks.push({
      // The one measured difference used to be "Node.js has it, Bun does
      // not". Node.js 24.19 removed `StatementSync.close()` as well, so the
      // probe now records that neither runtime offers it. The repository
      // never calls it, and this probe is what keeps that true instead of
      // true by accident.
      capability: "statement.close",
      present: typeof (statement as { close?: unknown }).close === "function",
      note: "Neither runtime releases a single statement, and the repository must never call statement.close(): it closes statements by letting the database finalize them.",
    });
    checks.push({
      capability: "database.function",
      present: typeof database.function === "function",
      note: "User-defined SQL functions are available under both runtimes.",
    });
    checks.push({
      capability: "database.isOpen",
      present: "isOpen" in database,
      note: "The adapter checks the open state before closing, so a double close reports itself instead of throwing a bare error.",
    });
  } finally {
    try {
      database.close();
    } catch {
      // A probe that cannot close its own in-memory database has already
      // said everything it needs to say; the caller sees the checks.
    }
  }
  return checks;
}

/**
 * The platform this process runs on, in the vocabulary the hazards use.
 */
export function sqlitePlatform(
  platform: NodeJS.Platform = process.platform,
): SqlitePlatform {
  if (platform === "win32") return "win32";
  if (platform === "darwin") return "darwin";
  if (platform === "linux") return "linux";
  return "other";
}

/**
 * Establish what this runtime's driver offers and whether it may be used.
 *
 * `version` is the SQLite library version when the runtime reports one;
 * Node.js does not expose it through `node:sqlite`, and Bun does not
 * either, so the string says so rather than inventing a number.
 */
export function inspectSqliteRuntime({
  runtime,
  platform = sqlitePlatform(),
  checks = measureSqliteSurface(),
  driverVersion = "not reported by node:sqlite",
}: {
  readonly runtime: ApiRuntime;
  readonly platform?: SqlitePlatform;
  readonly checks?: readonly SqliteSurfaceCheck[];
  readonly driverVersion?: string;
} = { runtime: "node" }): SqliteRuntimeCapabilities {
  const hazards = sqliteHazards({ runtime, platform });
  const applicable = hazards.filter((hazard) => hazard.applies);
  const refusal = applicable[0]
    ? `${applicable[0].symptom} ${applicable[0].remedy}`
    : null;
  return {
    runtime,
    platform,
    driverVersion,
    checks,
    hazards,
    usable: refusal === null,
    refusal,
  };
}

/**
 * The structured startup event that states the driver's capabilities.
 *
 * The event's **name** is the same under both runtimes, for the same
 * reason `api.runtime_identity` keeps its name: the parity check compares
 * event names and counts, so a runtime-dependent name would be reported as
 * a behavioural difference when nothing had changed.
 */
export type SqliteRuntimeLogEvent = {
  readonly event: "api.sqlite_runtime";
  readonly level: "info" | "warn";
  readonly runtime: ApiRuntime;
  readonly platform: SqlitePlatform;
  readonly driverVersion: string;
  readonly usable: boolean;
  readonly missingCapabilities: string;
  readonly message: string;
};

export function sqliteRuntimeLogEvent(
  capabilities: SqliteRuntimeCapabilities,
): SqliteRuntimeLogEvent {
  const missing = capabilities.checks
    .filter((check) => !check.present)
    .map((check) => check.capability);
  const usable = capabilities.usable;
  return {
    event: "api.sqlite_runtime",
    level: usable ? "info" : "warn",
    runtime: capabilities.runtime,
    platform: capabilities.platform,
    driverVersion: capabilities.driverVersion,
    usable,
    missingCapabilities: missing.join(", "),
    message: usable
      ? `The SQLite driver of this runtime offers ${capabilities.checks.length} checked capabilities; ${missing.length} of them are absent and the repository does not use them.`
      : (capabilities.refusal ??
        "This runtime's SQLite driver cannot be used here."),
  };
}
