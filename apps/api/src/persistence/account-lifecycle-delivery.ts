import {
  parseAccountLifecycleReceiptPayload,
  type AccountLifecycleReceiptObservation,
  type AccountLifecycleReceiptRecord,
  type AccountLifecycleReceiptStatus,
} from "../application/account-lifecycle.ts";
import {
  accountLifecycleReceiptContent,
  accountLifecycleLink,
  isMailEnabled,
  resolveIdentityMailer,
  type IdentityMailer,
} from "../application/identity-mailer.ts";
import type { PersistenceResult, StoredOutboxEvent } from "../application/persistence-ports.ts";

const SAFE_CODE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

/**
 * The part of the store a receipt delivery needs.
 *
 * The recipient is read from `auth_accounts` **at delivery time**, not from
 * the event: the address that owns the account when the letter is sent is the
 * one that should receive it ([ADR 0009](../../docs/architecture/decisions/0009-message-notification-recipient-timing.md)).
 */
export type AccountLifecycleDeliveryStore = {
  findIdentityAccountByUserId(input: { userId: string }): Promise<{ userId: string; email: string } | null>;
  /**
   * The receipt state of the audit row this event belongs to.
   *
   * Read **before** SMTP. The outbox delivers at least once, so the same
   * receipt can reach the worker twice; without this read the second arrival
   * would put a second letter in a mailbox that already holds the first one.
   */
  findAccountLifecycleReceipt(input: { auditId: string }): PersistenceResult<AccountLifecycleReceiptRecord | null>;
  /**
   * Record what happened to the receipt.
   *
   * `false` means there was no row to record it on — a receipt that arrived
   * after its audit row was purged, or on a provider that never had one. The
   * letter was still delivered; there is simply nothing left to write.
   */
  markAccountLifecycleReceipt(input: {
    auditId: string;
    status: AccountLifecycleReceiptStatus;
    sentAt?: string | null;
  }): PersistenceResult<boolean>;
};

function safeError(error: unknown): { code: string; errorName: string } {
  const code = (error as { code?: unknown } | null)?.code;
  const name = error instanceof Error ? error.name : "Error";
  return {
    code: typeof code === "string" && SAFE_CODE.test(code) ? code : "MAIL_FAILED",
    errorName: SAFE_CODE.test(name) ? name : "Error",
  };
}

/**
 * Deliver a deactivation receipt.
 *
 * The event carries ids and a timestamp; the address, the copy and the link
 * are decided here, in worker memory, immediately before SMTP. Nothing about
 * the account other than the fact that it was switched off is ever written
 * down.
 */
export function createAccountLifecycleDelivery({
  store,
  env = process.env,
  mailer = resolveIdentityMailer(env),
  onDelivery = null,
}: {
  store: AccountLifecycleDeliveryStore;
  env?: NodeJS.ProcessEnv;
  mailer?: IdentityMailer;
  onDelivery?: ((observation: AccountLifecycleReceiptObservation) => void) | null;
}) {
  if (!store || typeof store.findIdentityAccountByUserId !== "function" ||
      typeof store.findAccountLifecycleReceipt !== "function" ||
      typeof store.markAccountLifecycleReceipt !== "function") {
    throw new TypeError("A store with account-lifecycle receipt delivery is required.");
  }
  if (!mailer || typeof mailer.send !== "function") throw new TypeError("An identity mailer is required.");

  function observe(observation: AccountLifecycleReceiptObservation): void {
    try { onDelivery?.(observation); }
    catch { /* Metrics and logs cannot change durable delivery state. */ }
  }

  /**
   * Write the outcome down.
   *
   * A failure to write must not hide the delivery: the letter may already be
   * in the inbox, and the audit row saying "pending" is a smaller problem than
   * a delivery that throws and is retried into a second letter.
   */
  async function record(auditId: string, status: AccountLifecycleReceiptStatus, sentAt?: string | null): Promise<void> {
    try {
      await store.markAccountLifecycleReceipt({ auditId, status, sentAt: sentAt ?? null });
    } catch { /* The delivery is the fact; the note about it is best-effort. */ }
  }

  return async function deliverAccountLifecycleReceipt(event: StoredOutboxEvent): Promise<void> {
    const payload = parseAccountLifecycleReceiptPayload(event);
    const startedAt = Date.now();
    const elapsed = () => Math.max(0, Date.now() - startedAt);
    // The letter that is already in the inbox is the reason to do nothing.
    // The outbox hands an event over at least once (ADR 0038), so a receipt
    // can be delivered twice; the second time must not be a second letter.
    const existing = await store.findAccountLifecycleReceipt({ auditId: payload.auditId });
    if (existing && existing.status === "sent") {
      observe({ eventId: event.id, outcome: "skipped", durationMs: elapsed(), code: "ALREADY_SENT" });
      return;
    }
    if (!isMailEnabled(env)) {
      await record(payload.auditId, "skipped");
      observe({ eventId: event.id, outcome: "skipped", durationMs: elapsed(), code: "MAIL_DISABLED" });
      return;
    }
    try {
      const account = await store.findIdentityAccountByUserId({ userId: payload.subjectId });
      if (!account || account.userId !== payload.subjectId) {
        await record(payload.auditId, "skipped");
        observe({ eventId: event.id, outcome: "skipped", durationMs: elapsed(), code: "ACCOUNT_MISSING" });
        return;
      }
      const content = accountLifecycleReceiptContent();
      await mailer.send({
        to: account.email,
        purpose: "account_deactivated",
        ...content,
        link: accountLifecycleLink({ env }),
      });
      await record(payload.auditId, "sent", new Date().toISOString());
      observe({ eventId: event.id, outcome: "sent", durationMs: elapsed() });
    } catch (error: unknown) {
      await record(payload.auditId, "failed");
      observe({
        eventId: event.id,
        outcome: "failed",
        durationMs: elapsed(),
        ...safeError(error),
      });
      throw error;
    }
  };
}
