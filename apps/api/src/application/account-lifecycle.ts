/**
 * The account lifecycle contract (ADR 0071).
 *
 * Two things live here, and they are deliberately in one place because they
 * are two halves of the same fact:
 *
 * - the **audit** of an account transition: who changed which account, when,
 *   and what happened to the receipt that was supposed to tell the account
 *   holder about it;
 * - the **receipt event** that carries that notice to the inbox.
 *
 * The receipt is *not* an identity-mail event. Identity mail
 * ([ADR 0059](../../docs/architecture/decisions/0059-identity-mail-through-a-private-outbox.md))
 * carries a bearer credential: an encrypted link whose AAD binds a purpose and
 * a token digest, opened in worker memory immediately before SMTP. A
 * deactivation receipt has no credential in it — it points at a public sign-in
 * page — so it gets its own event type, its own payload shape and its own
 * dispatcher branch. Folding the two together would make "does the payload
 * contain a ciphertext?" unanswerable, and that question is exactly what keeps
 * a bearer link from leaking into a log.
 *
 * The payload carries no address, no link and no token: only ids and a
 * timestamp. The recipient is chosen at delivery time from `auth_accounts`
 * ([ADR 0009](../../docs/architecture/decisions/0009-message-notification-recipient-timing.md)),
 * so a receipt goes to the mailbox that owns the account *now*, not to a
 * snapshot taken when the account was switched off.
 */

import type { IdentityTokenPurpose } from "./identity-mail-contract.ts";
import { isUuid } from "../domain/validation.ts";
import { administratorAllowlist } from "../domain/administrators.ts";
import { AccountLifecycleForbiddenError } from "../domain/errors.ts";

/** The durable event a deactivation receipt travels as. */
export const ACCOUNT_LIFECYCLE_MAIL_EVENT_TYPE = "account.lifecycle.mail.requested" as const;

/** What a lifecycle transition can be. A closed set: the store checks it. */
export const ACCOUNT_LIFECYCLE_ACTIONS = Object.freeze(["deactivated", "reactivated"] as const);
export type AccountLifecycleAction = (typeof ACCOUNT_LIFECYCLE_ACTIONS)[number];

/**
 * What happened to the receipt.
 *
 * `pending` — queued, not yet delivered. `sent` — delivered. `failed` — the
 * last attempt failed. `skipped` — no receipt was due (mail is off) or the
 * account was gone by the time the event was delivered.
 */
export const ACCOUNT_LIFECYCLE_RECEIPT_STATUSES = Object.freeze(["pending", "sent", "failed", "skipped"] as const);
export type AccountLifecycleReceiptStatus = (typeof ACCOUNT_LIFECYCLE_RECEIPT_STATUSES)[number];

/**
 * The receipt purposes. Only deactivation has one today; the set is closed so
 * that a new purpose has to be added here rather than smuggled in through a
 * payload.
 */
export const ACCOUNT_LIFECYCLE_RECEIPT_PURPOSES = Object.freeze(["account_deactivated"] as const);
export type AccountLifecycleReceiptPurpose = (typeof ACCOUNT_LIFECYCLE_RECEIPT_PURPOSES)[number];

/** Every mail this platform sends, whichever contract it belongs to. */
export type AccountMailPurpose = IdentityTokenPurpose | AccountLifecycleReceiptPurpose;

/**
 * One row of the lifecycle audit.
 *
 * There is no address, no IP address, no password hash and no token in it.
 * What it answers is "what happened to this account, who did it, and did the
 * notice get there" — not "who is this person".
 */
export type StoredAccountLifecycleAuditEntry = {
  id: string;
  /** The account the transition happened to. */
  subjectId: string;
  /** Who performed it; for a self-service deactivation, the account itself. */
  actorId: string;
  action: AccountLifecycleAction;
  occurredAt: string;
  receiptStatus: AccountLifecycleReceiptStatus;
  receiptOutboxId: string | null;
  receiptSentAt: string | null;
  receiptAttempts: number;
};

/**
 * The receipt state of one audit row.
 *
 * The worker reads it **before** SMTP: a redelivery of an event whose letter
 * already arrived must not send a second one (ADR 0071 §4). Without this
 * read, at-least-once outbox delivery would put two letters in one inbox and
 * the audit row would only remember the last one.
 */
export type AccountLifecycleReceiptRecord = {
  auditId: string;
  status: AccountLifecycleReceiptStatus;
  sentAt: string | null;
  attempts: number;
};

/**
 * The audit row a transition writes.
 *
 * The identity service builds it, because the audit id is also the receipt's
 * idempotency key — and an idempotency key that the store invents would not
 * be the same key on both sides of a retry.
 */
export type AccountLifecycleAuditWrite = {
  id: string;
  actorId: string;
  action: AccountLifecycleAction;
  occurredAt: string;
};

/**
 * The receipt event a transition queues.
 *
 * The store writes it as an outbox row in the same transaction as the status
 * change; it does not build the payload, because the payload is a contract
 * with the worker and the contract belongs to the application layer.
 */
export type AccountLifecycleReceiptWrite = {
  outboxId: string;
  eventKey: string;
  payload: AccountLifecycleReceiptPayload;
};

/**
 * The receipt payload. Four fields, and nothing else may be in it.
 *
 * The closed shape is enforced twice: here (a payload with an extra key is
 * refused) and in the schema of the event type itself. A payload that could
 * grow would eventually grow an address into it.
 */
export type AccountLifecycleReceiptPayload = {
  purpose: AccountLifecycleReceiptPurpose;
  /** The audit row this receipt belongs to; the idempotency key is derived from it. */
  auditId: string;
  /** The account the receipt is about. The address is read at delivery time. */
  subjectId: string;
  /** When the account was deactivated. */
  occurredAt: string;
};

/**
 * The idempotency key of one receipt.
 *
 * One deactivation is one audit row is one key. A replay of the same event
 * therefore cannot produce a second letter, and the worker can recognise a
 * delivery it has already made.
 */
export function accountLifecycleEventKey(auditId: string): string {
  return `account-lifecycle:account_deactivated:${auditId}`;
}

/**
 * How long a lifecycle audit row is kept.
 *
 * A year is the same order as the governance audit ([ADR 0026](../../docs/architecture/decisions/0026-moderation-reports-and-appeals.md))
 * but a **separate clock**: the lifecycle audit has its own table, its own
 * sweep and its own count. A retention period that only exists as a sentence
 * in another domain's runbook is not a retention period.
 */
export const ACCOUNT_LIFECYCLE_AUDIT_RETENTION_DAYS = 365;

/** How many rows one administrator read may return. */
export const ACCOUNT_LIFECYCLE_AUDIT_PAGE_MAX = 100;

/** How far one administrator read may page. */
export const ACCOUNT_LIFECYCLE_AUDIT_OFFSET_MAX = 10_000;

/** What the retention sweep removed. */
export type AccountLifecyclePurgeResult = {
  auditEntries: number;
};

/**
 * One delivery attempt, as the observability layer sees it.
 *
 * It is deliberately **not** the identity-mail observation: a receipt that
 * failed to arrive means an operation was not told to the person it was
 * about, which is a different fact from a recovery link that never landed.
 */
export type AccountLifecycleReceiptObservation = {
  eventId?: string;
  outcome: "sent" | "failed" | "skipped";
  durationMs: number;
  /** A bounded reason code; never a message, never an address. */
  code?: string;
  errorName?: string;
};

const PAYLOAD_KEYS = Object.freeze(["purpose", "auditId", "subjectId", "occurredAt"]);
/** An account id: bounded, and with no whitespace in it. */
const SUBJECT_ID = /^\S{1,300}$/;
/** An ISO-8601 UTC timestamp, with or without milliseconds. */
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

/**
 * Read the payload of a receipt event, or refuse it.
 *
 * Every check here is a refusal to guess. An event this platform does not
 * recognise is not delivered as something else; an event whose key does not
 * match its payload is not delivered at all. A worker that guesses turns a
 * malformed event into a wrong letter, and a wrong letter is worse than no
 * letter.
 */
export function parseAccountLifecycleReceiptPayload(event: {
  event_type?: unknown;
  event_key?: unknown;
  aggregate_id?: unknown;
  payload?: unknown;
}): AccountLifecycleReceiptPayload {
  if (!event || event.event_type !== ACCOUNT_LIFECYCLE_MAIL_EVENT_TYPE ||
      typeof event.event_key !== "string" || typeof event.aggregate_id !== "string") {
    throw new TypeError("Unsupported or malformed account lifecycle receipt event.");
  }
  let payload: unknown = event.payload;
  if (typeof payload === "string") {
    try { payload = JSON.parse(payload); }
    catch { throw new TypeError("Account lifecycle receipt payload is malformed JSON."); }
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new TypeError("Account lifecycle receipt payload is malformed.");
  }
  const row = payload as Record<string, unknown>;
  if (Object.keys(row).length !== PAYLOAD_KEYS.length ||
      Object.keys(row).some((key) => !PAYLOAD_KEYS.includes(key)) ||
      !ACCOUNT_LIFECYCLE_RECEIPT_PURPOSES.includes(row.purpose as AccountLifecycleReceiptPurpose) ||
      !isUuid(row.auditId) ||
      typeof row.subjectId !== "string" || !SUBJECT_ID.test(row.subjectId) ||
      typeof row.occurredAt !== "string" || !TIMESTAMP.test(row.occurredAt)) {
    throw new TypeError("Account lifecycle receipt payload is malformed.");
  }
  const result = row as unknown as AccountLifecycleReceiptPayload;
  if (event.event_key !== accountLifecycleEventKey(result.auditId)) {
    throw new TypeError("Account lifecycle receipt event key does not match its payload.");
  }
  if (event.aggregate_id !== result.subjectId) {
    throw new TypeError("Account lifecycle receipt aggregate does not match its payload.");
  }
  return result;
}

/* -------------------------------------------------------------------------- */
/* The service                                                                 */
/* -------------------------------------------------------------------------- */

/** The part of the store the lifecycle surface needs. */
export type AccountLifecyclePorts = {
  listAccountLifecycleAudit(input: {
    limit: number;
    offset: number;
    subjectId?: string | null;
  }): StoredAccountLifecycleAuditEntry[] | Promise<StoredAccountLifecycleAuditEntry[]>;
  purgeExpiredAccountLifecycleAudit(input: { now: string }): AccountLifecyclePurgeResult | Promise<AccountLifecyclePurgeResult>;
};

export type AccountLifecycleServiceOptions = {
  env?: NodeJS.ProcessEnv;
};

/**
 * The account lifecycle surface (ADR 0071 §5).
 *
 * One administrator allowlist, read per request: the same list that opens the
 * moderation queue opens this, because they are the same authority — the
 * people who operate the instance. What differs is the *subject*: the
 * moderation queue is about content, this is about accounts, and it stays
 * available whether or not the moderation feature is switched on. An audit
 * that only exists while another feature is on is an audit that disappears
 * exactly when somebody most wants to read it.
 */
export function createAccountLifecycleServices(
  ports: AccountLifecyclePorts,
  options: AccountLifecycleServiceOptions = {},
) {
  const administrators = administratorAllowlist(options.env);

  /** May this account operate the instance? */
  const isAdministrator = (actorId: string | null | undefined): boolean => {
    if (typeof actorId !== "string" || actorId.length === 0) return false;
    return administrators.has(actorId);
  };

  const requireAdministrator = (actorId: string | null | undefined): string => {
    if (!isAdministrator(actorId)) throw new AccountLifecycleForbiddenError();
    return actorId as string;
  };

  /**
   * The lifecycle audit, newest first.
   *
   * The rows carry no address, so this is a record of what happened rather
   * than a directory of who exists.
   */
  const readAccountLifecycleAudit = async (input: {
    actorId: string;
    limit: number;
    offset: number;
    subjectId?: string | null;
  }): Promise<StoredAccountLifecycleAuditEntry[]> => {
    requireAdministrator(input.actorId);
    return await ports.listAccountLifecycleAudit({
      limit: input.limit,
      offset: input.offset,
      subjectId: input.subjectId ?? null,
    });
  };

  /** The retention sweep. */
  const purgeAccountLifecycleAudit = async (input: { now: string }): Promise<AccountLifecyclePurgeResult> => {
    return await ports.purgeExpiredAccountLifecycleAudit({ now: input.now });
  };

  return Object.freeze({
    readAccountLifecycleAudit,
    purgeAccountLifecycleAudit,
    isAdministrator,
  });
}

export type AccountLifecycleServices = ReturnType<typeof createAccountLifecycleServices>;
