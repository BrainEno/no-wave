import type { IdentityMailDeliveryObservation, IdentityMailLookupStore } from "../application/identity-mail-contract.ts";
import type { IdentityMailer } from "../application/identity-mailer.ts";
import type { NotificationsPersistencePort, PersistenceResult, StoredOutboxEvent } from "../application/persistence-ports.ts";
import { IDENTITY_MAIL_EVENT_TYPE } from "../application/identity-mail-contract.ts";
import { ACCOUNT_LIFECYCLE_MAIL_EVENT_TYPE, type AccountLifecycleReceiptObservation, type AccountLifecycleReceiptRecord } from "../application/account-lifecycle.ts";
import { resolveIdentityMailer } from "../application/identity-mailer.ts";
import { createIdentityMailDelivery } from "./identity-mail-delivery.ts";
import { createAccountLifecycleDelivery } from "./account-lifecycle-delivery.ts";
import { createMessageNotificationDelivery } from "./message-notification-delivery.ts";

export type OutboxDeliveryStore =
  & Pick<NotificationsPersistencePort, "deliverMessageNotifications">
  & IdentityMailLookupStore
  & {
    findIdentityAccountByUserId(input: { userId: string }): Promise<{ userId: string; email: string } | null>;
    /**
     * The receipt state of the audit row, read before SMTP so a redelivery
     * does not send a second letter (ADR 0071 §4).
     */
    findAccountLifecycleReceipt(input: { auditId: string }): PersistenceResult<AccountLifecycleReceiptRecord | null>;
    markAccountLifecycleReceipt(input: {
      auditId: string;
      status: "pending" | "sent" | "failed" | "skipped";
      sentAt?: string | null;
    }): PersistenceResult<boolean>;
  };

/** Dispatch all supported durable events from either the worker or one-shot drain. */
export function createOutboxDelivery({
  store,
  env = process.env,
  mailer,
  onIdentityMailDelivery = null,
  onAccountLifecycleReceipt = null,
}: {
  store: OutboxDeliveryStore;
  env?: NodeJS.ProcessEnv;
  mailer?: IdentityMailer;
  onIdentityMailDelivery?: ((observation: IdentityMailDeliveryObservation) => void) | null;
  onAccountLifecycleReceipt?: ((observation: AccountLifecycleReceiptObservation) => void) | null;
}) {
  const messageDelivery = createMessageNotificationDelivery({ store });
  const identityMailDelivery = createIdentityMailDelivery({
    store,
    env,
    mailer: mailer ?? resolveIdentityMailer(env),
    onDelivery: onIdentityMailDelivery,
  });
  // ADR 0071: the deactivation receipt has its own branch. An event type that
  // is not named here falls into the message path, which refuses it — a
  // receipt is never delivered as somebody's inbox notification.
  const accountLifecycleDelivery = createAccountLifecycleDelivery({
    store,
    env,
    mailer: mailer ?? resolveIdentityMailer(env),
    onDelivery: onAccountLifecycleReceipt,
  });
  return async function deliverOutboxEvent(event: StoredOutboxEvent): Promise<void> {
    if (event?.event_type === IDENTITY_MAIL_EVENT_TYPE) return identityMailDelivery(event);
    if (event?.event_type === ACCOUNT_LIFECYCLE_MAIL_EVENT_TYPE) return accountLifecycleDelivery(event);
    return messageDelivery(event);
  };
}
