/**
 * SMTP MailProvider adapter.
 *
 * Wraps No Wave's RFC 5321 SMTP submission client (`smtp-client.ts`) behind
 * the unified `MailProvider` contract so newsletters and double opt-in
 * confirmation emails can transmit MIME `multipart/alternative` (HTML + plain
 * text) and RFC 8058 headers (`List-Unsubscribe`, `List-Unsubscribe-Post`)
 * over SMTP without leaking credentials.
 *
 * Note on idempotency: SMTP submission does not support native HTTP
 * `Idempotency-Key` deduplication. When `idempotencyKey` is supplied, it is
 * attached as `X-NoWave-Idempotency-Key` for relay diagnostics while No Wave's
 * durable outbox enforces deduplication.
 */

import {
  MailProviderError,
  sanitizeOutboundMailHeaders,
  type MailDeliveryReceipt,
  type MailProvider,
  type OutboundMail,
} from "../../application/mail-provider.ts";
import {
  sendSmtpMessage,
  SmtpError,
  type SmtpConfig,
  type SmtpDependencies,
} from "../smtp-client.ts";

function isRetryableSmtpError(error: SmtpError): boolean {
  if (error.reply && error.reply.code >= 400 && error.reply.code < 500) {
    return true;
  }
  return (
    error.code === "TIMEOUT" ||
    error.code === "CONNECT_FAILED" ||
    error.code === "CONNECTION_CLOSED" ||
    error.code === "TEMP_FAILURE"
  );
}

export function createSmtpMailProvider({
  config,
  deps = {},
}: {
  config: SmtpConfig;
  deps?: SmtpDependencies;
}): MailProvider {
  return {
    kind: "smtp",
    async send(message: OutboundMail): Promise<MailDeliveryReceipt> {
      const mergedHeaders: Record<string, string> = {
        ...(message.headers ?? {}),
        ...(message.idempotencyKey && message.idempotencyKey.trim().length > 0
          ? { "X-NoWave-Idempotency-Key": message.idempotencyKey.trim().slice(0, 256) }
          : {}),
      };
      const cleanHeaders =
        Object.keys(mergedHeaders).length > 0
          ? sanitizeOutboundMailHeaders(mergedHeaders)
          : undefined;
      try {
        await sendSmtpMessage(
          config,
          {
            from: message.from,
            fromName: message.fromName,
            to: message.to,
            subject: message.subject,
            text: message.text,
            ...(message.html ? { html: message.html } : {}),
            ...(cleanHeaders ? { headers: cleanHeaders } : {}),
          },
          deps,
        );
        return {
          provider: "smtp",
          messageId: null,
        };
      } catch (error: unknown) {
        if (error instanceof MailProviderError) {
          throw error;
        }
        if (error instanceof SmtpError) {
          const retryable = isRetryableSmtpError(error);
          const code =
            error.code === "AUTH_FAILED"
              ? "MAIL_PROVIDER_UNAUTHORIZED"
              : error.code === "TIMEOUT"
                ? "MAIL_PROVIDER_TIMEOUT"
                : retryable
                  ? "MAIL_PROVIDER_UNAVAILABLE"
                  : "MAIL_PROVIDER_REJECTED";
          throw new MailProviderError(code, error.message, retryable);
        }
        throw new MailProviderError(
          "MAIL_PROVIDER_UNAVAILABLE",
          "SMTP submission failed unexpectedly.",
          true,
        );
      }
    },
  };
}
