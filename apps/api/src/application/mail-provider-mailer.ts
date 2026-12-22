/**
 * The bridge between the provider contract and the application port.
 *
 * The application has always asked for a letter through one port
 * (`IdentityMailer`: a recipient, a purpose, a subject, a body and a link).
 * The provider layer has a different shape (a finished letter, addressed and
 * all). This file is the one place where the two meet, so the port stays
 * small and the providers stay ignorant of why a letter is being sent.
 *
 * Two details of the port are honoured here:
 *
 *   - **The link goes on its own line.** The SMTP path has always done this,
 *     because the link *is* the mail: a reset link buried in a paragraph is a
 *     reset link an operator might edit away.
 *   - **A failure carries no address.** The recipient is a mailbox, and a
 *     mailbox in a failure log turns a log store into a mailing list.
 */

import type { IdentityMailMessage, IdentityMailer } from "./identity-mailer.ts";
import { MailProviderError, type MailProvider } from "./mail-provider.ts";

/**
 * What a provider needs to know about the deployment's sender.
 */
export type ProviderSender = {
  readonly from: string;
  readonly fromName?: string;
};

/**
 * Wrap a provider in the port the application speaks.
 *
 * The provider is asked for the letter; the port's `purpose` is carried only
 * so a provider that wants to tag its request can, and so the error a provider
 * throws can name the kind of letter that failed without naming the person.
 */
export function createProviderMailer({
  provider,
  sender,
}: {
  provider: MailProvider;
  sender: ProviderSender;
}): IdentityMailer {
  if (!provider || typeof provider.send !== "function") throw new TypeError("A mail provider is required.");
  if (!sender || typeof sender.from !== "string" || sender.from.trim().length === 0) {
    throw new TypeError("A sender address is required.");
  }
  return {
    async send(message: IdentityMailMessage): Promise<void> {
      const body = [message.text, "", message.link].join("\n");
      try {
        await provider.send({
          to: message.to,
          from: sender.from,
          ...(sender.fromName ? { fromName: sender.fromName } : {}),
          subject: message.subject,
          text: body,
        });
      } catch (error: unknown) {
        throw describeProviderFailure(error, message);
      }
    },
  };
}

/**
 * Name a provider's failure without naming the recipient.
 *
 * A provider's own error is kept when it is one of ours, because its code is
 * what an operator reads in the worker's log. Anything else — a bug in a
 * provider, a thrown string — becomes a generic failure, because an unknown
 * error's message may well contain the letter it was sending.
 */
export function describeProviderFailure(error: unknown, message: IdentityMailMessage): Error {
  if (error instanceof MailProviderError) {
    return new MailProviderError(
      error.code,
      `delivery of a ${describePurpose(message.purpose)} mail failed: ${error.message}`,
      error.retryable,
    );
  }
  return new MailProviderError(
    "MAIL_PROVIDER_FAILED",
    `delivery of a ${describePurpose(message.purpose)} mail failed.`,
    true,
  );
}

/** The kind of letter, without anything about the person it goes to. */
function describePurpose(purpose: string): string {
  switch (purpose) {
    case "password_reset": return "password reset";
    case "email_verification": return "email verification";
    case "account_deactivated": return "deactivation receipt";
    default: return "account";
  }
}
