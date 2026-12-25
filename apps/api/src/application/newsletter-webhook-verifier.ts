/**
 * Cryptographic Webhook Signature & Replay-Window Verification (P0-5).
 *
 * Ensures unverified external HTTP requests can NEVER mutate subscriber,
 * delivery, or suppression state.
 *
 * Fail-closed policy:
 * - If the provider's webhook secret is not configured in environment/options,
 *   returns `{ ok: false, statusCode: 503, errorCode: 'WEBHOOK_SECRET_NOT_CONFIGURED' }`.
 * - If signature headers are missing, malformed, outside the replay window
 *   (default 300s), or fail constant-time `crypto.timingSafeEqual` HMAC
 *   verification, returns `{ ok: false, statusCode: 401, errorCode: ... }`.
 *
 * Supported provider schemes:
 * - `resend`: Svix standard (`svix-id`, `svix-timestamp`, `svix-signature` with
 *   `whsec_<base64>` secret; HMAC-SHA256 over `${id}.${timestamp}.${rawBody}`
 *   formatted as `v1,<base64>`).
 * - `sendgrid` / `brevo` / `generic`: `x-nowave-webhook-timestamp` +
 *   `x-nowave-webhook-signature` (`sha256=<hex>` over `${timestamp}.${rawBody}`)
 *   or `x-twilio-email-event-webhook-timestamp` + `x-twilio-email-event-webhook-signature`
 *   HMAC-SHA256 hex/base64 fallback for gateway-signed SendGrid/Brevo webhooks.
 */

import { createHmac, timingSafeEqual } from "node:crypto";

export type SupportedWebhookProvider = "resend" | "sendgrid" | "brevo" | "smtp";

export interface WebhookVerificationResult {
  readonly ok: boolean;
  readonly statusCode: 200 | 401 | 503;
  readonly errorCode?:
    | "WEBHOOK_SECRET_NOT_CONFIGURED"
    | "WEBHOOK_SIGNATURE_MISSING"
    | "WEBHOOK_TIMESTAMP_INVALID"
    | "WEBHOOK_TIMESTAMP_EXPIRED"
    | "WEBHOOK_SIGNATURE_INVALID";
  readonly message?: string;
}

export interface WebhookSecretConfig {
  readonly resendSecret?: string;
  readonly sendgridSecret?: string;
  readonly brevoSecret?: string;
  readonly smtpSecret?: string;
  readonly replayWindowSeconds?: number;
}

const DEFAULT_REPLAY_WINDOW_SECONDS = 300;

function readHeader(
  headers: Readonly<Record<string, string | string[] | undefined>>,
  name: string,
): string | undefined {
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) {
      if (Array.isArray(v)) return v[0]?.trim();
      return v?.trim();
    }
  }
  return undefined;
}

function timingSafeMatch(expected: Buffer, actual: Buffer): boolean {
  if (expected.length === 0 || expected.length !== actual.length) {
    return false;
  }
  return timingSafeEqual(expected, actual);
}

export function resolveWebhookSecretFromEnv(
  provider: SupportedWebhookProvider,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const perProvider =
    provider === "resend"
      ? env.NEWSLETTER_WEBHOOK_SECRET_RESEND
      : provider === "sendgrid"
        ? env.NEWSLETTER_WEBHOOK_SECRET_SENDGRID
        : provider === "brevo"
          ? env.NEWSLETTER_WEBHOOK_SECRET_BREVO
          : env.NEWSLETTER_WEBHOOK_SECRET_SMTP;
  const candidate = (perProvider ?? env.NEWSLETTER_WEBHOOK_SECRET ?? "").trim();
  return candidate.length > 0 ? candidate : undefined;
}

export function signSvixPayload(options: {
  readonly secret: string;
  readonly svixId: string;
  readonly svixTimestamp: string;
  readonly rawBody: string;
}): string {
  const keyBytes = options.secret.startsWith("whsec_")
    ? Buffer.from(options.secret.slice("whsec_".length), "base64")
    : Buffer.from(options.secret, "utf8");
  const digest = createHmac("sha256", keyBytes)
    .update(`${options.svixId}.${options.svixTimestamp}.${options.rawBody}`, "utf8")
    .digest("base64");
  return `v1,${digest}`;
}

export function signHmacWebhookPayload(options: {
  readonly secret: string;
  readonly timestamp: string;
  readonly rawBody: string;
}): string {
  const digest = createHmac("sha256", Buffer.from(options.secret, "utf8"))
    .update(`${options.timestamp}.${options.rawBody}`, "utf8")
    .digest("hex");
  return `sha256=${digest}`;
}

function checkReplayWindow(
  rawTimestamp: string | undefined,
  nowMs: number,
  replayWindowSeconds: number,
):
  | { readonly ok: true; readonly timestamp: string }
  | {
      readonly ok: false;
      readonly statusCode: 401;
      readonly errorCode: "WEBHOOK_TIMESTAMP_INVALID" | "WEBHOOK_TIMESTAMP_EXPIRED";
      readonly message: string;
    } {
  if (!rawTimestamp || !/^\d{9,13}$/.test(rawTimestamp)) {
    return {
      ok: false,
      statusCode: 401,
      errorCode: "WEBHOOK_TIMESTAMP_INVALID",
      message: "Webhook timestamp header is missing or malformed.",
    };
  }
  const parsed = Number(rawTimestamp);
  const tsSeconds = parsed > 1e11 ? Math.floor(parsed / 1000) : parsed;
  const nowSeconds = Math.floor(nowMs / 1000);
  if (Math.abs(nowSeconds - tsSeconds) > replayWindowSeconds) {
    return {
      ok: false,
      statusCode: 401,
      errorCode: "WEBHOOK_TIMESTAMP_EXPIRED",
      message: "Webhook timestamp is outside the allowed replay window.",
    };
  }
  return { ok: true, timestamp: rawTimestamp };
}

export function verifyNewsletterWebhookRequest(options: {
  readonly provider: SupportedWebhookProvider;
  readonly rawBody: string;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly secrets?: WebhookSecretConfig;
  readonly env?: NodeJS.ProcessEnv;
  readonly nowMs?: number;
}): WebhookVerificationResult {
  const nowMs = options.nowMs ?? Date.now();
  const replayWindowSeconds =
    options.secrets?.replayWindowSeconds ?? DEFAULT_REPLAY_WINDOW_SECONDS;

  const explicitSecret =
    options.provider === "resend"
      ? options.secrets?.resendSecret
      : options.provider === "sendgrid"
        ? options.secrets?.sendgridSecret
        : options.provider === "brevo"
          ? options.secrets?.brevoSecret
          : options.secrets?.smtpSecret;
  const secret = (
    explicitSecret ??
    resolveWebhookSecretFromEnv(options.provider, options.env) ??
    ""
  ).trim();

  if (secret.length === 0) {
    return {
      ok: false,
      statusCode: 503,
      errorCode: "WEBHOOK_SECRET_NOT_CONFIGURED",
      message: `Webhook signing secret is not configured for provider "${options.provider}".`,
    };
  }

  // Resend / Svix verification path
  const svixId = readHeader(options.headers, "svix-id");
  const svixTimestamp = readHeader(options.headers, "svix-timestamp");
  const svixSignature = readHeader(options.headers, "svix-signature");
  if (options.provider === "resend" || (svixId && svixTimestamp && svixSignature)) {
    if (!svixId || !svixTimestamp || !svixSignature) {
      return {
        ok: false,
        statusCode: 401,
        errorCode: "WEBHOOK_SIGNATURE_MISSING",
        message: "Missing required Svix signature headers.",
      };
    }
    const tsCheck = checkReplayWindow(svixTimestamp, nowMs, replayWindowSeconds);
    if (!tsCheck.ok) return tsCheck;

    const expected = signSvixPayload({
      secret,
      svixId,
      svixTimestamp: tsCheck.timestamp,
      rawBody: options.rawBody,
    });
    const expectedB64 = expected.slice("v1,".length);
    const expectedBuf = Buffer.from(expectedB64, "base64");

    const candidates = svixSignature
      .split(/\s+/)
      .map((entry) => entry.trim())
      .filter((entry) => entry.startsWith("v1,"));
    for (const candidate of candidates) {
      const candidateBuf = Buffer.from(candidate.slice("v1,".length), "base64");
      if (timingSafeMatch(expectedBuf, candidateBuf)) {
        return { ok: true, statusCode: 200 };
      }
    }
    return {
      ok: false,
      statusCode: 401,
      errorCode: "WEBHOOK_SIGNATURE_INVALID",
      message: "Svix webhook signature verification failed.",
    };
  }

  // Standard HMAC-SHA256 verification for SendGrid / Brevo / SMTP relay webhooks
  const timestamp =
    readHeader(options.headers, "x-nowave-webhook-timestamp") ??
    readHeader(options.headers, "x-twilio-email-event-webhook-timestamp");
  const signature =
    readHeader(options.headers, "x-nowave-webhook-signature") ??
    readHeader(options.headers, "x-twilio-email-event-webhook-signature");

  if (!signature) {
    return {
      ok: false,
      statusCode: 401,
      errorCode: "WEBHOOK_SIGNATURE_MISSING",
      message: "Missing required webhook signature header.",
    };
  }

  const tsCheck = checkReplayWindow(timestamp, nowMs, replayWindowSeconds);
  if (!tsCheck.ok) return tsCheck;

  const expectedHex = createHmac("sha256", Buffer.from(secret, "utf8"))
    .update(`${tsCheck.timestamp}.${options.rawBody}`, "utf8")
    .digest("hex");
  const normalizedSig = signature.startsWith("sha256=")
    ? signature.slice("sha256=".length)
    : signature;

  if (!/^[a-f0-9]{64}$/i.test(normalizedSig)) {
    return {
      ok: false,
      statusCode: 401,
      errorCode: "WEBHOOK_SIGNATURE_INVALID",
      message: "Webhook signature format is invalid.",
    };
  }

  const expectedBuf = Buffer.from(expectedHex, "hex");
  const actualBuf = Buffer.from(normalizedSig.toLowerCase(), "hex");
  if (!timingSafeMatch(expectedBuf, actualBuf)) {
    return {
      ok: false,
      statusCode: 401,
      errorCode: "WEBHOOK_SIGNATURE_INVALID",
      message: "Webhook HMAC signature verification failed.",
    };
  }
  return { ok: true, statusCode: 200 };
}
