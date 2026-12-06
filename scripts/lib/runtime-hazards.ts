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
 */
import {
  sqliteHazards,
  sqlitePlatform,
  type SqliteHazard,
  type SqlitePlatform,
} from "../../apps/api/src/infrastructure/runtime-sqlite.ts";
import type { RuntimeId } from "./runtime-target.ts";

export type { SqliteHazard, SqlitePlatform };

/**
 * The hazards that refuse this runtime on this platform.
 *
 * `platform` defaults to the platform this process runs on. The default is
 * injectable so that a test can ask the question for another platform
 * without pretending to be another machine.
 */
export function runtimeHazards({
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
 * The sentence a chain prints before it refuses to start.
 *
 * It names the symptom and the way out, in that order: the reader wants to
 * know what broke first and what to do second.
 */
export function describeHazards(hazards: readonly SqliteHazard[]): string[] {
  return hazards.map((hazard) => `${hazard.symptom} ${hazard.remedy}`);
}

/**
 * Whether this runtime may run here.
 *
 * The name says what a caller wants to know. The hazards are returned as
 * well, because a caller that refuses needs the reason.
 */
export function runtimeIsRefused({
  runtime,
  platform = sqlitePlatform(),
}: {
  readonly runtime: RuntimeId;
  readonly platform?: SqlitePlatform;
}): { readonly refused: boolean; readonly hazards: readonly SqliteHazard[] } {
  const hazards = runtimeHazards({ runtime, platform });
  return { refused: hazards.length > 0, hazards };
}
