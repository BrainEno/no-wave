import {
  NOTION_JOB_LEASE_MS,
  NOTION_JOB_MAX_ATTEMPTS_LIMIT,
  NOTION_JOB_MAX_LEASE_MS,
  NOTION_JOB_MIN_LEASE_MS,
} from "../application/notion-durable-jobs.ts";
import { createNotionJobKeyring } from "./notion-job-keys.ts";

function boundedInteger(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name];
  if (raw === undefined) return fallback;
  if (!/^[1-9][0-9]*$/.test(raw)) throw new RangeError(`${name} must be a bounded positive integer.`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new RangeError(`${name} must be between ${min} and ${max}.`);
  return value;
}

export type NotionWorkerRuntimeSettings = Readonly<{
  enabled: boolean;
  concurrency: number;
  pollIntervalMs: number;
  sweepIntervalMs: number;
  leaseMs: number;
  maxAttempts: number;
  backoffBaseMs: number;
  backoffMaxMs: number;
  shutdownGraceMs: number;
}>;

/** Disabled by default. Provisioning/rotation is an operator action, never a migration. */
export function notionJobSettings(env: NodeJS.ProcessEnv = process.env) {
  const enabled = env.NOTION_IMPORT_JOBS_ENABLED;
  if (enabled !== undefined && enabled !== "false" && enabled !== "true") throw new RangeError("NOTION_IMPORT_JOBS_ENABLED must be true or false.");
  if (enabled !== "true") return null;
  const workerEnabled = env.NOTION_IMPORT_WORKER_ENABLED;
  if (workerEnabled !== undefined && workerEnabled !== "false" && workerEnabled !== "true") {
    throw new RangeError("NOTION_IMPORT_WORKER_ENABLED must be true or false.");
  }
  const defaultMaxAttempts = workerEnabled === "true"
    ? boundedInteger(env, "NOTION_IMPORT_WORKER_MAX_ATTEMPTS", 3, 1, NOTION_JOB_MAX_ATTEMPTS_LIMIT)
    : boundedInteger(env, "NOTION_IMPORT_JOB_MAX_ATTEMPTS", 1, 1, NOTION_JOB_MAX_ATTEMPTS_LIMIT);
  return Object.freeze({ keyring: createNotionJobKeyring(env), defaultMaxAttempts });
}

/** Runtime configuration for the durable in-process Notion import worker. */
export function notionWorkerSettings(env: NodeJS.ProcessEnv = process.env): NotionWorkerRuntimeSettings {
  const rawEnabled = env.NOTION_IMPORT_WORKER_ENABLED;
  if (rawEnabled !== undefined && rawEnabled !== "false" && rawEnabled !== "true") {
    throw new RangeError("NOTION_IMPORT_WORKER_ENABLED must be true or false.");
  }
  const enabled = rawEnabled === "true";
  const backoffBaseMs = boundedInteger(env, "NOTION_IMPORT_WORKER_BACKOFF_BASE_MS", 1_000, 50, 60_000);
  const backoffMaxMs = boundedInteger(env, "NOTION_IMPORT_WORKER_BACKOFF_MAX_MS", 30_000, backoffBaseMs, 300_000);
  return Object.freeze({
    enabled,
    concurrency: boundedInteger(env, "NOTION_IMPORT_WORKER_CONCURRENCY", 1, 1, 8),
    pollIntervalMs: boundedInteger(env, "NOTION_IMPORT_WORKER_POLL_INTERVAL_MS", 2_000, 50, 60_000),
    sweepIntervalMs: boundedInteger(env, "NOTION_IMPORT_WORKER_SWEEP_INTERVAL_MS", 10_000, 200, 120_000),
    leaseMs: boundedInteger(env, "NOTION_IMPORT_WORKER_LEASE_MS", NOTION_JOB_LEASE_MS, NOTION_JOB_MIN_LEASE_MS, NOTION_JOB_MAX_LEASE_MS),
    maxAttempts: boundedInteger(env, "NOTION_IMPORT_WORKER_MAX_ATTEMPTS", 3, 1, NOTION_JOB_MAX_ATTEMPTS_LIMIT),
    backoffBaseMs,
    backoffMaxMs,
    shutdownGraceMs: boundedInteger(env, "NOTION_IMPORT_WORKER_SHUTDOWN_GRACE_MS", 5_000, 100, 60_000),
  });
}

/** Bound the one-shot worker before acquiring a pool or media storage. */
export function notionDrainSettings(env: NodeJS.ProcessEnv = process.env) {
  return Object.freeze({
    maxJobs: boundedInteger(env, "NOTION_IMPORT_DRAIN_MAX_JOBS", 1, 1, 10),
    deadlineMs: boundedInteger(env, "NOTION_IMPORT_DRAIN_DEADLINE_MS", 300_000, 1000, 900_000),
  });
}
