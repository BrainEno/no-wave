/**
 * Cryptographic Webhook Signature & Replay-Window Verification.
 *
 * Ensures unverified external HTTP requests can NEVER mutate subscriber,
 * delivery, or suppression state.
 *
 * Fail-closed policy:
 * - If the provider's webhook key/secret is not configured in environment or
 *   options, returns `{ ok: false, statusCode: 503, errorCode: 'WEBHOOK_SECRET_NOT_CONFIGURED' }`.
 * - If signature headers are missing, malformed, outside the replay window
 *   (default 300s), or fail cryptographic verification over the exact raw
 *   request bytes, returns `{ ok: false, statusCode: 401, errorCode: ... }`.
 *
 * Provider verification protocols:
 * - `sendgrid`: Official Twilio SendGrid Signed Event Webhook protocol.
 *   Uses ECDSA P-256 SHA-256 (`crypto.verify('sha256', ...)`) with the
 *   configured public key (`NEWSLETTER_WEBHOOK_PUBLIC_KEY_SENDGRID`, PEM or
 *   base64 SPKI DER), verifying `X-Twilio-Email-Event-Webhook-Signature`
 *   (base64 ASN.1 DER) over exact bytes:
 *   `Buffer.concat([Buffer.from(timestamp, 'utf8'), rawBodyBuffer])`.
 * - `resend`: Official Svix webhook signature standard (`svix-id`,
 *   `svix-timestamp`, `svix-signature` with `whsec_<base64>` secret;
 *   HMAC-SHA256 over `${id}.${timestamp}.${rawBody}` formatted as `v1,<base64>`).
 * - `brevo` / `smtp`: Gateway/relay HMAC-SHA256 (`x-nowave-webhook-timestamp` +
 *   `x-nowave-webhook-signature: sha256=<hex>` over `${timestamp}.${rawBody}`),
 *   because Brevo and self-hosted SMTP do not provide a uniform native
 *   asymmetric webhook signature standard.
 */

import {
  createHmac,
  createPublicKey,
  sign as cryptoSign,
  timingSafeEqual,
  verify as cryptoVerify,
  type KeyObject,
} from "node:crypto";

export type SupportedWebhookProvider = "resend" | "sendgrid" | "brevo" | "smtp";

export interface WebhookVerificationResult {
  readonly ok: boolean;
  readonly statusCode: 200 | 401 | 503;
  readonly errorCode?:
    | "WEBHOOK_SECRET_NOT_CONFIGURED"
    | "WEBHOOK_PUBLIC_KEY_INVALID"
    | "WEBHOOK_SIGNATURE_MISSING"
    | "WEBHOOK_TIMESTAMP_INVALID"
    | "WEBHOOK_TIMESTAMP_EXPIRED"
    | "WEBHOOK_SIGNATURE_INVALID";
  readonly message?: string;
}

export interface WebhookSecretConfig {
  readonly resendSecret?: string;
  /**
   * SendGrid ECDSA P-256 public key (PEM or raw base64 SubjectPublicKeyInfo
   * as exported from SendGrid Mail Settings -> Signed Event Webhook).
   */
  readonly sendgridPublicKey?: string;
  /**
   * @deprecated Alias for `sendgridPublicKey`; must still be a valid ECDSA
   * public key (HMAC secrets are rejected fail-closed for SendGrid).
   */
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

function toRawBuffer(rawBody: string | Buffer): Buffer {
  return Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, "utf8");
}

/**
 * Parses a SendGrid ECDSA P-256 public key from either PEM format or the raw
 * base64-encoded SubjectPublicKeyInfo string displayed in SendGrid Console.
 */
export function parseSendGridPublicKey(rawPublicKey: string): KeyObject {
  const trimmed = rawPublicKey.trim();
  const pem = trimmed.includes("BEGIN PUBLIC KEY")
    ? trimmed
    : (() => {
        const compact = trimmed.replace(/\s+/g, "");
        const lines = compact.match(/.{1,64}/g) ?? [compact];
        return `-----BEGIN PUBLIC KEY-----\n${lines.join("\n")}\n-----END PUBLIC KEY-----`;
      })();

  const keyObject = createPublicKey(pem);
  if (keyObject.asymmetricKeyType !== "ec") {
    throw new Error("SendGrid webhook public key must be an EC (P-256) public key.");
  }
  const curve = keyObject.asymmetricKeyDetails?.namedCurve;
  if (curve && curve !== "prime256v1" && curve !== "P-256") {
    throw new Error(`Unsupported SendGrid EC curve "${curve}"; expected prime256v1 (P-256).`);
  }
  return keyObject;
}

export function resolveWebhookSecretFromEnv(
  provider: SupportedWebhookProvider,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  if (provider === "sendgrid") {
    const candidate = (
      env.NEWSLETTER_WEBHOOK_PUBLIC_KEY_SENDGRID ??
      env.NEWSLETTER_WEBHOOK_SECRET_SENDGRID ??
      ""
    ).trim();
    return candidate.length > 0 ? candidate : undefined;
  }
  const perProvider =
    provider === "resend"
      ? env.NEWSLETTER_WEBHOOK_SECRET_RESEND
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
  readonly rawBody: string | Buffer;
}): string {
  const keyBytes = options.secret.startsWith("whsec_")
    ? Buffer.from(options.secret.slice("whsec_".length), "base64")
    : Buffer.from(options.secret, "utf8");
  const signedBytes = Buffer.concat([
    Buffer.from(`${options.svixId}.${options.svixTimestamp}.`, "utf8"),
    toRawBuffer(options.rawBody),
  ]);
  const digest = createHmac("sha256", keyBytes).update(signedBytes).digest("base64");
  return `v1,${digest}`;
}

/**
 * Signs a payload using Twilio SendGrid's official Signed Event Webhook
 * algorithm: ECDSA SHA-256 over `Buffer.concat([timestampUtf8, rawBodyBytes])`,
 * returning a base64-encoded ASN.1 DER signature.
 */
export function signSendGridEcdsaPayload(options: {
  readonly privateKeyPem: string | KeyObject;
  readonly timestamp: string;
  readonly rawBody: string | Buffer;
}): string {
  const signedBytes = Buffer.concat([
    Buffer.from(options.timestamp, "utf8"),
    toRawBuffer(options.rawBody),
  ]);
  return cryptoSign("sha256", signedBytes, options.privateKeyPem).toString("base64");
}

export function signHmacWebhookPayload(options: {
  readonly secret: string;
  readonly timestamp: string;
  readonly rawBody: string | Buffer;
}): string {
  const signedBytes = Buffer.concat([
    Buffer.from(`${options.timestamp}.`, "utf8"),
    toRawBuffer(options.rawBody),
  ]);
  const digest = createHmac("sha256", Buffer.from(options.secret, "utf8"))
    .update(signedBytes)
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
  readonly rawBody: string | Buffer;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly secrets?: WebhookSecretConfig;
  readonly env?: NodeJS.ProcessEnv;
  readonly nowMs?: number;
}): WebhookVerificationResult {
  const nowMs = options.nowMs ?? Date.now();
  const replayWindowSeconds =
    options.secrets?.replayWindowSeconds ?? DEFAULT_REPLAY_WINDOW_SECONDS;
  const rawBodyBuffer = toRawBuffer(options.rawBody);

  // 1. Official Twilio SendGrid ECDSA P-256 SHA-256 verification path
  if (options.provider === "sendgrid") {
    const rawPublicKey = (
      options.secrets?.sendgridPublicKey ??
      options.secrets?.sendgridSecret ??
      resolveWebhookSecretFromEnv("sendgrid", options.env) ??
      ""
    ).trim();

    if (rawPublicKey.length === 0) {
      return {
        ok: false,
        statusCode: 503,
        errorCode: "WEBHOOK_SECRET_NOT_CONFIGURED",
        message:
          'SendGrid ECDSA webhook public key is not configured (set NEWSLETTER_WEBHOOK_PUBLIC_KEY_SENDGRID).',
      };
    }

    let publicKey: KeyObject;
    try {
      publicKey = parseSendGridPublicKey(rawPublicKey);
    } catch {
      return {
        ok: false,
        statusCode: 503,
        errorCode: "WEBHOOK_PUBLIC_KEY_INVALID",
        message:
          "Configured SendGrid webhook verification key is not a valid ECDSA P-256 public key.",
      };
    }

    const signature = readHeader(options.headers, "x-twilio-email-event-webhook-signature");
    const timestamp = readHeader(options.headers, "x-twilio-email-event-webhook-timestamp");
    if (!signature) {
      return {
        ok: false,
        statusCode: 401,
        errorCode: "WEBHOOK_SIGNATURE_MISSING",
        message: "Missing required X-Twilio-Email-Event-Webhook-Signature header.",
      };
    }

    const tsCheck = checkReplayWindow(timestamp, nowMs, replayWindowSeconds);
    if (!tsCheck.ok) return tsCheck;

    const normalizedSig = signature.replace(/\s+/g, "");
    if (!/^[A-Za-z0-9+/]+=*$/.test(normalizedSig)) {
      return {
        ok: false,
        statusCode: 401,
        errorCode: "WEBHOOK_SIGNATURE_INVALID",
        message: "SendGrid ECDSA webhook signature is not valid base64.",
      };
    }
    const signatureBuffer = Buffer.from(normalizedSig, "base64");
    if (signatureBuffer.length === 0) {
      return {
        ok: false,
        statusCode: 401,
        errorCode: "WEBHOOK_SIGNATURE_INVALID",
        message: "SendGrid ECDSA webhook signature is empty.",
      };
    }

    const signedBytes = Buffer.concat([Buffer.from(tsCheck.timestamp, "utf8"), rawBodyBuffer]);
    let verified = false;
    try {
      verified = cryptoVerify("sha256", signedBytes, publicKey, signatureBuffer);
    } catch {
      verified = false;
    }

    if (!verified) {
      return {
        ok: false,
        statusCode: 401,
        errorCode: "WEBHOOK_SIGNATURE_INVALID",
        message: "SendGrid ECDSA P-256 webhook signature verification failed.",
      };
    }
    return { ok: true, statusCode: 200 };
  }

  // 2. Secret lookup for Resend (Svix) and Brevo / SMTP (gateway HMAC)
  const explicitSecret =
    options.provider === "resend"
      ? options.secrets?.resendSecret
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

  // 3. Resend / Svix verification path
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
      rawBody: rawBodyBuffer,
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

  // 4. Gateway HMAC-SHA256 verification for Brevo / SMTP relay webhooks
  const timestamp = readHeader(options.headers, "x-nowave-webhook-timestamp");
  const signature = readHeader(options.headers, "x-nowave-webhook-signature");

  if (!signature) {
    return {
      ok: false,
      statusCode: 401,
      errorCode: "WEBHOOK_SIGNATURE_MISSING",
      message: "Missing required x-nowave-webhook-signature header.",
    };
  }

  const tsCheck = checkReplayWindow(timestamp, nowMs, replayWindowSeconds);
  if (!tsCheck.ok) return tsCheck;

  const signedBytes = Buffer.concat([Buffer.from(`${tsCheck.timestamp}.`, "utf8"), rawBodyBuffer]);
  const expectedHex = createHmac("sha256", Buffer.from(secret, "utf8"))
    .update(signedBytes)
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
