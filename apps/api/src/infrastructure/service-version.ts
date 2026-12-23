import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Single source of truth for the API service version returned by `GET /api/v1/health`.
 *
 * Semantics (issue #480):
 * - By default, `version` reflects the `@no-wave/api` package version declared in
 *   `apps/api/package.json` — never a second hardcoded literal in a route handler.
 * - Release and container pipelines may inject an explicit build identifier via
 *   `NO_WAVE_BUILD_VERSION` (for example `0.2.0+abc1234` or a release tag). When
 *   present and syntactically valid, it takes precedence so smoke checks and
 *   rollback verifications can distinguish builds cleanly.
 * - Invalid or control-character-bearing environment overrides are ignored in favor
 *   of the package version rather than corrupting health responses.
 */

const DEFAULT_PACKAGE_JSON_PATH = fileURLToPath(new URL("../../package.json", import.meta.url));
const MAX_VERSION_LENGTH = 64;
const VALID_VERSION_PATTERN = /^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$/;

export function isValidServiceVersion(candidate: unknown): candidate is string {
  return (
    typeof candidate === "string" &&
    candidate.length > 0 &&
    candidate.length <= MAX_VERSION_LENGTH &&
    VALID_VERSION_PATTERN.test(candidate)
  );
}

/**
 * Reads and validates the `version` field from a `package.json` file.
 * Fails fast on missing/corrupt metadata so version drift cannot fail silently.
 */
export function readPackageVersion(packageJsonPath: string = DEFAULT_PACKAGE_JSON_PATH): string {
  const raw = readFileSync(packageJsonPath, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (cause) {
    throw new Error(`Invalid JSON in API package manifest at ${packageJsonPath}`, { cause });
  }
  const version =
    parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as { version?: unknown }).version
      : undefined;
  if (!isValidServiceVersion(version)) {
    throw new Error(
      `API package manifest at ${packageJsonPath} must declare a valid non-empty "version" string`,
    );
  }
  return version;
}

/** Cached `@no-wave/api` package version loaded once from `apps/api/package.json`. */
export const API_PACKAGE_VERSION: string = readPackageVersion();

/**
 * Resolves the running service version for `GET /api/v1/health`.
 *
 * Uses `env.NO_WAVE_BUILD_VERSION` when explicitly set to a valid version token;
 * otherwise falls back to the package manifest version (`apps/api/package.json`).
 */
export function resolveServiceVersion(
  env: NodeJS.ProcessEnv = process.env,
  packageJsonPath?: string,
): string {
  const override = env.NO_WAVE_BUILD_VERSION?.trim();
  if (override && isValidServiceVersion(override)) {
    return override;
  }
  if (packageJsonPath) {
    return readPackageVersion(packageJsonPath);
  }
  return API_PACKAGE_VERSION;
}
