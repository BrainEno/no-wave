/**
 * Closing a SQLite database without leaving an unexplained failure behind.
 *
 * The repository prepares statements in many places and closes the database
 * at shutdown. Under Node.js that is uneventful. Under Bun on Windows it
 * used to be not: the driver refused to close a database whose statements
 * were still alive and threw `EBUSY`, and a caller who saw that had no way
 * to tell what went wrong. The defect is fixed in Bun 1.4.5, but a close
 * that fails still has to be explained, so the translation stays.
 *
 * So the close path is made explicit:
 *
 *   - the database is closed **once**, and a second close is not an error
 *     (the shutdown path may run twice: a signal and a normal exit);
 *   - a failure is **translated**: the caller gets the runtime, the
 *     platform, the underlying code and the two ways out, instead of a bare
 *     `EBUSY`;
 *   - a statement that is still alive is not a mystery: the message says
 *     which hazard it is and what to do.
 *
 * The statements themselves are finalized by the driver when the database
 * closes, which is why the repository never calls `statement.close()` — Bun
 * does not have that method (see `runtime-sqlite.ts`).
 */

/** The error this module throws when a database cannot be closed. */
export class SqliteCloseError extends Error {
  /** The runtime that tried to close the database. */
  readonly runtime: string;
  /** The platform the attempt happened on. */
  readonly platform: string;
  /** The driver's own error code, when it had one. */
  readonly code: string | null;
  /** What the operator can do about it. */
  readonly remedy: string;

  constructor({
    message,
    runtime,
    platform,
    code,
    remedy,
  }: {
    readonly message: string;
    readonly runtime: string;
    readonly platform: string;
    readonly code: string | null;
    readonly remedy: string;
  }) {
    super(message);
    this.name = "SqliteCloseError";
    this.runtime = runtime;
    this.platform = platform;
    this.code = code;
    this.remedy = remedy;
  }
}

/** The shape of the driver's error, as far as this module cares. */
type DriverError = {
  readonly code?: unknown;
  readonly errno?: unknown;
  readonly message?: unknown;
};

/**
 * The remedy for a close that failed because a statement was still alive.
 *
 * The wording names the runtime and the platform, because the answer
 * differs: on Windows under Bun the way out is a different runtime or a
 * different database; elsewhere the statement is the repository's own bug
 * and the answer is to release it before closing.
 */
export function sqliteCloseRemedy({
  runtime,
  platform,
}: {
  readonly runtime: string;
  readonly platform: string;
}): string {
  if (runtime === "bun" && platform === "win32") {
    return "Bun on Windows has been known to leave the database's file locked when it is closed with live statements (bun#40001; fixed in Bun 1.4.5). Run this process under Node.js, or use PostgreSQL (DATABASE_PROVIDER=postgres).";
  }
  return "Release the statements before closing the database, or close the database before the statements that use it.";
}

/**
 * Close a SQLite database, and explain a failure.
 *
 * The database is optional because the shutdown path may run twice: the
 * second call is a no-op instead of an error. The failure carries the
 * driver's own code so a caller can still match on it.
 */
export function closeSqliteDatabase({
  database,
  runtime = "node",
  platform = process.platform,
}: {
  readonly database: { close(): void; isOpen?: boolean } | null | undefined;
  readonly runtime?: string;
  readonly platform?: string;
}): void {
  if (!database) return;
  // A driver that tracks its open state tells us the truth without a
  // throw; one that does not is asked and told.
  if (database.isOpen === false) return;
  try {
    database.close();
  } catch (cause) {
    const error = cause as DriverError;
    const code =
      typeof error.code === "string"
        ? error.code
        : typeof error.errno === "number"
          ? String(error.errno)
          : null;
    const detail =
      typeof error.message === "string" ? error.message : String(cause);
    throw new SqliteCloseError({
      message: `The SQLite database could not be closed under ${runtime} on ${platform}${code ? ` (${code})` : ""}: ${detail}`,
      runtime,
      platform,
      code,
      remedy: sqliteCloseRemedy({ runtime, platform }),
    });
  }
}
