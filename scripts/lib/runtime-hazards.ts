/**
 * The runtime/platform combinations this repository refuses.
 *
 * The API refuses them itself — that is the authoritative gate, because the
 * API is the process that would actually break. But a refusal that only
 * happens after a developer has started a chain, watched it boot, and then
 * read an error is a refusal that costs more than it should.
 *
 * This module lets the *chain* refuse the same combination before any role
 * starts, with the same wording, so the developer hears it once, early.
 *
 * **The chain's refusal has the API's scope.** The API's gate lives inside
 * the SQLite provider's factory, so it applies to a SQLite deployment and to
 * nothing else: PostgreSQL has no such handle, and a run that starts no API
 * and no worker never opens a database file at all. A chain-level refusal
 * that ignored that scope would refuse runs that work — a PostgreSQL
 * deployment on Windows under Bun, or a Web-only development run — and
 * refusing something that works is a bug, not caution.
 *
 * The scope is therefore part of the question, and only the scoped question
 * is exported: the unscoped one is not reachable from outside this module,
 * so a chain cannot ask it by accident.
 */
import {
  sqliteHazards,
  sqlitePlatform,
  type SqliteHazard,
  type SqlitePlatform,
} from "../../apps/api/src/infrastructure/runtime-sqlite.ts";
import type { RuntimeId } from "./runtime-target.ts";

export type { SqliteHazard, SqlitePlatform };
export { sqlitePlatform };

/**
 * The provider whose driver this repository refuses on some platforms.
 *
 * The name is compared exactly, the way the API compares it: a provider
 * spelled `SQLite` has no registered adapter and fails with its own
 * sentence, so it is not this provider.
 */
const SQLITE_PROVIDER = "sqlite";

/**
 * What a chain is about to start.
 *
 * `startsDataTier` says whether this run starts the API or the notification
 * worker: those are the processes that open the database. `provider` is the
 * provider they will use.
 */
export type ChainScope = {
  /** Which runtime the API and the worker will run under. */
  readonly runtime: RuntimeId;
  /** Which persistence provider the API and the worker will use. */
  readonly provider: string;
  /** Whether this run starts an API or a notification worker. */
  readonly startsDataTier: boolean;
  /**
   * The platform, defaulting to the one this process runs on.
   *
   * It is injectable so that a test can ask the question for another
   * platform without pretending to be another machine.
   */
  readonly platform?: SqlitePlatform;
};

/**
 * The hazards that refuse this runtime on this platform.
 *
 * `platform` defaults to the platform this process runs on. The default is
 * injectable so that a test can ask the question for another platform
 * without pretending to be another machine.
 */
function runtimeHazards({
  runtime,
  platform = sqlitePlatform(),
}: {
  readonly runtime: RuntimeId;
  readonly platform?: SqlitePlatform;
}): readonly SqliteHazard[] {
  return sqliteHazards({ runtime, platform }).filter(
    (hazard) => hazard.applies,
  );
}

/**
 * The hazards that refuse this chain.
 *
 * Empty unless the chain starts the data tier and that tier uses SQLite —
 * the same scope the API's own gate has.
 */
export function chainHazards({
  runtime,
  provider,
  startsDataTier,
  platform = sqlitePlatform(),
}: ChainScope): readonly SqliteHazard[] {
  if (!startsDataTier) return [];
  if (provider !== SQLITE_PROVIDER) return [];
  return runtimeHazards({ runtime, platform });
}

/**
 * Whether this chain may run here.
 *
 * The name says what a caller wants to know. The hazards are returned as
 * well, because a caller that refuses needs the reason.
 */
export function chainIsRefused(scope: ChainScope): {
  readonly refused: boolean;
  readonly hazards: readonly SqliteHazard[];
} {
  const hazards = chainHazards(scope);
  return { refused: hazards.length > 0, hazards };
}

/**
 * The sentence a chain prints before it refuses to start.
 *
 * It names the symptom and the way out, in that order: the reader wants to
 * know what broke first and what to do second.
 */
export function describeHazards(hazards: readonly SqliteHazard[]): string[] {
  return hazards.map((hazard) => `${hazard.symptom} ${hazard.remedy}`);
}

/**
 * The refusal a chain raises instead of starting.
 *
 * It carries the hazards, so the caller prints the same sentences the
 * development chain prints, and it is a distinct type, so a caller can tell
 * "this combination is refused" from "this run broke".
 */
export class RuntimeRefusalError extends Error {
  readonly hazards: readonly SqliteHazard[];
  constructor(hazards: readonly SqliteHazard[]) {
    super(describeHazards(hazards).join("\n"));
    this.name = "RuntimeRefusalError";
    this.hazards = hazards;
  }
}
