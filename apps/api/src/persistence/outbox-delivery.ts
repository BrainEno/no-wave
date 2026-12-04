import type { IdentityMailDeliveryObservation, IdentityMailLookupStore } from "../application/identity-mail-contract.ts";
import type { IdentityMailer } from "../application/identity-mailer.ts";
import type { NotificationsPersistencePort, StoredOutboxEvent } from "../application/persistence-ports.ts";
import { IDENTITY_MAIL_EVENT_TYPE } from "../application/identity-mail-contract.ts";
import { resolveIdentityMailer } from "../application/identity-mailer.ts";
import { createIdentityMailDelivery } from "./identity-mail-delivery.ts";
import { createMessageNotificationDelivery } from "./message-notification-delivery.ts";

export type OutboxDeliveryStore =
  & Pick<NotificationsPersistencePort, "deliverMessageNotifications">
  & IdentityMailLookupStore;

/** Dispatch all supported durable events from either the worker or one-shot drain. */
export function createOutboxDelivery({
  store,
  env = process.env,
  mailer,
  onIdentityMailDelivery = null,
}: {
  store: OutboxDeliveryStore;
  env?: NodeJS.ProcessEnv;
  mailer?: IdentityMailer;
  onIdentityMailDelivery?: ((observation: IdentityMailDeliveryObservation) => void) | null;
}) {
  const messageDelivery = createMessageNotificationDelivery({ store });
  const identityMailDelivery = createIdentityMailDelivery({
    store,
    env,
    mailer: mailer ?? resolveIdentityMailer(env),
    onDelivery: onIdentityMailDelivery,
  });
  return async function deliverOutboxEvent(event: StoredOutboxEvent): Promise<void> {
    if (event?.event_type === IDENTITY_MAIL_EVENT_TYPE) return identityMailDelivery(event);
    return messageDelivery(event);
  };
}
