/** Durable identity-mail event shared by the API, persistence adapters and worker. */
export const IDENTITY_MAIL_EVENT_TYPE = "identity.mail.requested" as const;

export type IdentityTokenPurpose = "password_reset" | "email_verification";
export type IdentityMailOutboxIntent = {
  /** Database UUID for the durable event; its key is derived from purpose and token digest. */
  outboxId: string;
  /** Authenticated ciphertext of the link; a raw reset/verification token is never put in the outbox. */
  encryptedLink: string;
};

export type IdentityMailRecipient = { userId: string; email: string };
export type IdentityMailLookupStore = {
  /** Return only a still-live token for the account's current address. */
  findIdentityMailDelivery(input: { tokenHash: string; purpose: IdentityTokenPurpose }): Promise<IdentityMailRecipient | null>;
};

export function identityMailEventKey(purpose: IdentityTokenPurpose, tokenHash: string): string {
  return `identity:${purpose}:${tokenHash}`;
}
export type IdentityMailOutboxPayload = {
  purpose: IdentityTokenPurpose;
  tokenHash: string;
  encryptedLink: string;
};
export type IdentityMailDeliveryObservation = {
  eventId?: string;
  purpose: IdentityTokenPurpose;
  outcome: "sent" | "failed" | "skipped";
  durationMs: number;
  code?: string;
  errorName?: string;
};
