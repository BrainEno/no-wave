import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export interface FontLockOwner {
  pid: number;
  createdAtMs: number;
  token: string;
}

export interface FontLockOptions {
  /** Maximum time to wait for the lock before throwing (ms). */
  timeoutMs?: number;
  /** Interval between acquisition retries (ms). */
  pollMs?: number;
  /** Age after which a lock is considered stale regardless of PID (ms). */
  staleMs?: number;
  /** Grace window for a lock dir whose owner.json has not been written yet (ms). */
  missingOwnerGraceMs?: number;
  /** Custom liveness predicate (defaults to process.kill(pid, 0)). */
  isPidAlive?: (pid: number) => boolean;
  /** Clock provider for deterministic tests. */
  now?: () => number;
}

const DEFAULT_TIMEOUT_MS = 180_000;
const DEFAULT_POLL_MS = 50;
const DEFAULT_STALE_MS = 5 * 60 * 1000;
const DEFAULT_MISSING_OWNER_GRACE_MS = 2_000;

export function fontLockPath(targetDir: string): string {
  return join(dirname(targetDir), ".font-prepare.lock");
}

export function defaultIsPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error) {
      if (error.code === "ESRCH") return false;
      if (error.code === "EPERM") return true;
    }
    return false;
  }
}

function isErrorCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

function parseOwner(raw: string): FontLockOwner | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "pid" in parsed &&
      "createdAtMs" in parsed &&
      "token" in parsed &&
      typeof parsed.pid === "number" &&
      Number.isFinite(parsed.pid) &&
      typeof parsed.createdAtMs === "number" &&
      Number.isFinite(parsed.createdAtMs) &&
      typeof parsed.token === "string" &&
      parsed.token.length > 0
    ) {
      return {
        pid: parsed.pid,
        createdAtMs: parsed.createdAtMs,
        token: parsed.token,
      };
    }
  } catch {
    // Partial or corrupted JSON — handled by caller via grace window.
  }
  return null;
}

async function readLockOwner(lockDir: string): Promise<FontLockOwner | null> {
  try {
    const raw = await readFile(join(lockDir, "owner.json"), "utf8");
    return parseOwner(raw);
  } catch {
    return null;
  }
}

async function shouldReclaimLock(
  lockDir: string,
  nowMs: number,
  staleMs: number,
  missingOwnerGraceMs: number,
  isPidAlive: (pid: number) => boolean,
): Promise<boolean> {
  const owner = await readLockOwner(lockDir);
  if (owner) {
    if (nowMs - owner.createdAtMs >= staleMs) return true;
    if (!isPidAlive(owner.pid)) return true;
    return false;
  }

  try {
    const info = await stat(lockDir);
    return nowMs - info.mtimeMs >= missingOwnerGraceMs;
  } catch (error) {
    if (isErrorCode(error, "ENOENT")) return false;
    return false;
  }
}

async function reclaimStaleLock(lockDir: string): Promise<void> {
  await rm(lockDir, { recursive: true, force: true }).catch(() => {});
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Serializes mutating font preparation across concurrent processes targeting
 * the same font output directory. Uses an atomic directory lock with PID and
 * timestamp metadata so interrupted or crashed processes are recovered cleanly.
 */
export async function withFontLock<T>(
  targetDir: string,
  work: () => Promise<T>,
  options: FontLockOptions = {},
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS;
  const staleMs = options.staleMs ?? DEFAULT_STALE_MS;
  const missingOwnerGraceMs =
    options.missingOwnerGraceMs ?? DEFAULT_MISSING_OWNER_GRACE_MS;
  const isPidAlive = options.isPidAlive ?? defaultIsPidAlive;
  const now = options.now ?? Date.now;

  const lockDir = fontLockPath(targetDir);
  const ownerFile = join(lockDir, "owner.json");
  const token = randomUUID();
  const startedAt = now();

  await mkdir(dirname(lockDir), { recursive: true });

  let acquired = false;
  while (!acquired) {
    try {
      await mkdir(lockDir);
      const owner: FontLockOwner = {
        pid: process.pid,
        createdAtMs: now(),
        token,
      };
      await writeFile(ownerFile, `${JSON.stringify(owner)}\n`, "utf8");
      acquired = true;
    } catch (error) {
      if (!isErrorCode(error, "EEXIST")) {
        throw error;
      }

      const currentMs = now();
      if (
        await shouldReclaimLock(
          lockDir,
          currentMs,
          staleMs,
          missingOwnerGraceMs,
          isPidAlive,
        )
      ) {
        await reclaimStaleLock(lockDir);
        continue;
      }

      if (currentMs - startedAt >= timeoutMs) {
        const holder = await readLockOwner(lockDir);
        const holderNote = holder
          ? ` (held by pid ${holder.pid} since ${new Date(holder.createdAtMs).toISOString()})`
          : "";
        throw new Error(
          `Timed out after ${timeoutMs}ms waiting for font preparation lock ${lockDir}${holderNote}.`,
        );
      }

      await sleep(pollMs);
    }
  }

  try {
    return await work();
  } finally {
    const currentOwner = await readLockOwner(lockDir);
    if (!currentOwner || currentOwner.token === token) {
      await rm(lockDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}
