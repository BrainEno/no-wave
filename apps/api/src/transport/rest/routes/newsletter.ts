/**
 * Newsletter REST Routes:
 * - Authenticated Creator Studio endpoints (`/api/v1/me/newsletter/*`)
 * - Public Double Opt-In endpoints (`/api/v1/newsletter/subscribe`, `/confirm`)
 * - Public RFC 8058 One-Click Unsubscribe (`POST /api/v1/newsletter/unsubscribe`)
 * - Cryptographically verified provider webhooks (`POST /api/v1/newsletter/webhooks/:provider`)
 */

import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { RestRouteContext, RestRouteHandler } from "./context.ts";
import {
  authenticatedActorId,
  authenticatedWriteActor,
  readJsonObject,
  sendBadInput,
  sendJson,
  sendJsonBodyError,
  sendServiceError,
  sendUnauthenticated,
  sendUnavailable,
} from "../http.ts";
import {
  verifyNewsletterWebhookRequest,
  type SupportedWebhookProvider,
} from "../../../application/newsletter-webhook-verifier.ts";
import type { ProviderWebhookEventType } from "../../../persistence/newsletter-store.ts";
import type {
  EditorialEventKind,
  EditorialEventStatus,
  NewsletterDraftStatus,
} from "../../../persistence/newsletter-studio-store.ts";

const MAX_RAW_BODY_BYTES = 128 * 1024;
const MAX_WEBHOOK_BODY_BYTES = 512 * 1024;
const MAX_SUBSCRIBE_BODY_BYTES = 8 * 1024;
const MAX_EMAIL_LENGTH = 254;
const MAX_PUBLICATION_ID_LENGTH = 128;
const MAX_SEGMENTS_COUNT = 10;
const MAX_SEGMENT_LENGTH = 64;

const FALLBACK_RATE_BUCKETS = new Map<string, { count: number; resetAtMs: number }>();

function parsePositiveIntEnv(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

function hashRateLimitDimension(namespace: string, value: string): string {
  // auth_rate_limits enforces CHECK (length(key) = 64) — return full 64-char SHA-256 hex.
  return createHash("sha256").update(`newsletter:${namespace}:${value}`, "utf8").digest("hex");
}

async function consumeSubscribeQuota(params: {
  readonly ctx: RestRouteContext;
  readonly key: string;
  readonly limit: number;
  readonly windowSeconds: number;
}): Promise<{ readonly allowed: boolean; readonly retryAfterSeconds: number }> {
  const { ctx, key, limit, windowSeconds } = params;
  if (ctx.services && typeof ctx.services.consumeRateLimit === "function") {
    const res = await ctx.services.consumeRateLimit({ key, limit, windowSeconds });
    const resetMs = Date.parse(res.resetAt);
    const computedRetry = Number.isFinite(resetMs)
      ? Math.max(1, Math.ceil((resetMs - Date.now()) / 1000))
      : windowSeconds;
    return {
      allowed: res.allowed,
      retryAfterSeconds: computedRetry,
    };
  }
  const now = Date.now();
  const existing = FALLBACK_RATE_BUCKETS.get(key);
  if (!existing || existing.resetAtMs <= now) {
    FALLBACK_RATE_BUCKETS.set(key, { count: 1, resetAtMs: now + windowSeconds * 1000 });
    return { allowed: true, retryAfterSeconds: windowSeconds };
  }
  existing.count += 1;
  const retryAfterSeconds = Math.max(1, Math.ceil((existing.resetAtMs - now) / 1000));
  return { allowed: existing.count <= limit, retryAfterSeconds };
}

async function readRawBodyBuffer(
  request: IncomingMessage,
  maxBytes = MAX_RAW_BODY_BYTES,
): Promise<
  { ok: true; buffer: Buffer; text: string } | { ok: false; status: number; message: string }
> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of request) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : (chunk as Buffer);
    total += buf.length;
    if (total > maxBytes) {
      return { ok: false, status: 413, message: "Request body exceeds size limit." };
    }
    chunks.push(buf);
  }
  const buffer = Buffer.concat(chunks);
  return { ok: true, buffer, text: buffer.toString("utf8") };
}

async function readRawTextBody(
  request: IncomingMessage,
  maxBytes = MAX_RAW_BODY_BYTES,
): Promise<{ ok: true; text: string } | { ok: false; status: number; message: string }> {
  const res = await readRawBodyBuffer(request, maxBytes);
  if (!res.ok) return res;
  return { ok: true, text: res.text };
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function isDraftStatus(value: unknown): value is NewsletterDraftStatus {
  return value === "draft" || value === "scheduled" || value === "dispatched";
}

function isCalendarKind(value: unknown): value is EditorialEventKind {
  return value === "essay" || value === "newsletter" || value === "salon" || value === "deadline";
}

function isCalendarStatus(value: unknown): value is EditorialEventStatus {
  return value === "planned" || value === "in_progress" || value === "ready" || value === "published";
}

function isWebhookEventType(value: unknown): value is ProviderWebhookEventType {
  return (
    value === "delivered" ||
    value === "hard_bounce" ||
    value === "soft_bounce" ||
    value === "complaint" ||
    value === "unsubscribe"
  );
}

function normalizeWebhookEventType(raw: unknown): ProviderWebhookEventType | null {
  if (isWebhookEventType(raw)) return raw;
  if (typeof raw !== "string") return null;
  const lower = raw.trim().toLowerCase();
  if (lower === "email.delivered" || lower === "delivered") return "delivered";
  if (
    lower === "email.bounced" ||
    lower === "bounce" ||
    lower === "dropped" ||
    lower === "hard_bounce"
  ) {
    return "hard_bounce";
  }
  if (lower === "deferred" || lower === "soft_bounce") return "soft_bounce";
  if (lower === "email.complained" || lower === "spamreport" || lower === "complaint") {
    return "complaint";
  }
  if (lower === "unsubscribe" || lower === "group_unsubscribe") return "unsubscribe";
  return null;
}

function extractWebhookEventFields(
  item: Record<string, unknown>,
  headers: Readonly<Record<string, string | string[] | undefined>>,
): {
  readonly eventType: ProviderWebhookEventType | null;
  readonly providerEventId: string | undefined;
  readonly recipientEmail: string | undefined;
  readonly providerMessageId: string | null;
} {
  const nestedData =
    item.data && typeof item.data === "object" && !Array.isArray(item.data)
      ? (item.data as Record<string, unknown>)
      : null;

  const eventType = normalizeWebhookEventType(
    item.eventType ?? item.type ?? item.event ?? nestedData?.eventType ?? nestedData?.event,
  );
  const rawSvixId = headers["svix-id"];
  const svixId = Array.isArray(rawSvixId) ? rawSvixId[0] : rawSvixId;
  const providerEventId = asOptionalString(
    item.providerEventId ??
      item.sg_event_id ??
      item.event_id ??
      item.id ??
      nestedData?.id ??
      svixId,
  );
  let recipientEmail = asOptionalString(
    item.recipientEmail ?? item.email ?? item.to ?? nestedData?.email,
  );
  if (!recipientEmail && nestedData && Array.isArray(nestedData.to)) {
    const firstTo = nestedData.to.find((v): v is string => typeof v === "string" && v.trim().length > 0);
    if (firstTo) recipientEmail = firstTo.trim();
  }
  const providerMessageId =
    asOptionalString(
      item.providerMessageId ??
        item.sg_message_id ??
        item.messageId ??
        item.email_id ??
        nestedData?.email_id ??
        nestedData?.message_id,
    ) ?? null;

  return { eventType, providerEventId, recipientEmail, providerMessageId };
}

const NEWSLETTER_ROUTE_HANDLERS: Readonly<Record<string, RestRouteHandler>> = Object.freeze({
  "me.newsletter.studio": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, url, services, env, newsletterStudio } = ctx;
    if (!services) {
      sendUnavailable(response);
      return;
    }
    try {
      const actorId = await authenticatedActorId(request, services, env);
      if (!actorId) {
        sendUnauthenticated(response);
        return;
      }
      if (!newsletterStudio) {
        sendUnavailable(response);
        return;
      }
      const publicationId = url.searchParams.get("publicationId") ?? undefined;
      const result = await newsletterStudio.getStudioSnapshotForUser({
        actorUserId: actorId,
        publicationId,
      });
      if (!result.ok) {
        sendJson(response, result.statusCode, {
          error: { code: result.errorCode, message: result.errorMessage },
        });
        return;
      }
      sendJson(response, 200, { data: result.data });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },

  "me.newsletter.drafts": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, services, env, newsletterStudio } = ctx;
    if (!services) {
      sendUnavailable(response);
      return;
    }
    try {
      const actorId = await authenticatedWriteActor(request, response, services, env);
      if (!actorId) return;
      if (!newsletterStudio) {
        sendUnavailable(response);
        return;
      }
      const parsed = await readJsonObject(request);
      if (!parsed.ok) {
        sendJsonBodyError(response, request, parsed);
        return;
      }
      const body = parsed.value;
      const issueNumber = Number(body.issueNumber);
      const subject = asString(body.subject);
      const markdownBody = asString(body.markdownBody);
      const status = isDraftStatus(body.status) ? body.status : "draft";
      const result = await newsletterStudio.saveDraftForUser({
        actorUserId: actorId,
        publicationId: asOptionalString(body.publicationId),
        draftId: asOptionalString(body.draftId),
        issueNumber,
        subject,
        previewText: asString(body.previewText),
        markdownBody,
        segment: asOptionalString(body.segment) ?? "all",
        status,
        scheduledForIso: asOptionalString(body.scheduledForIso) ?? null,
      });
      if (!result.ok) {
        sendJson(response, result.statusCode, {
          error: { code: result.errorCode, message: result.errorMessage },
        });
        return;
      }
      sendJson(response, 200, { data: result.data });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },

  "me.newsletter.campaigns": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, services, env, newsletterStudio } = ctx;
    if (!services) {
      sendUnavailable(response);
      return;
    }
    try {
      const actorId = await authenticatedWriteActor(request, response, services, env);
      if (!actorId) return;
      if (!newsletterStudio) {
        sendUnavailable(response);
        return;
      }
      const parsed = await readJsonObject(request);
      if (!parsed.ok) {
        sendJsonBodyError(response, request, parsed);
        return;
      }
      const body = parsed.value;
      const issueNumber = Number(body.issueNumber);
      const subject = asString(body.subject);
      const markdownBody = asString(body.markdownBody);
      const result = await newsletterStudio.enqueueCampaignForUser({
        actorUserId: actorId,
        publicationId: asOptionalString(body.publicationId),
        draftId: asOptionalString(body.draftId),
        issueNumber,
        segment: asOptionalString(body.segment) ?? "all",
        subject,
        markdownBody,
      });
      if (!result.ok) {
        sendJson(response, result.statusCode, {
          error: { code: result.errorCode, message: result.errorMessage },
        });
        return;
      }
      sendJson(response, 202, { data: result.data });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },

  "me.newsletter.dispatch": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, services, env, newsletterStudio } = ctx;
    if (!services) {
      sendUnavailable(response);
      return;
    }
    try {
      const actorId = await authenticatedWriteActor(request, response, services, env);
      if (!actorId) return;
      if (!newsletterStudio) {
        sendUnavailable(response);
        return;
      }
      const parsed = await readJsonObject(request);
      const publicationId = parsed.ok ? asOptionalString(parsed.value.publicationId) : undefined;
      const result = await newsletterStudio.dispatchPendingForUser({
        actorUserId: actorId,
        publicationId,
      });
      if (!result.ok) {
        sendJson(response, result.statusCode, {
          error: { code: result.errorCode, message: result.errorMessage },
        });
        return;
      }
      sendJson(response, 200, { data: result.data });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },

  "me.newsletter.calendar": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, services, env, newsletterStudio } = ctx;
    if (!services) {
      sendUnavailable(response);
      return;
    }
    try {
      const actorId = await authenticatedWriteActor(request, response, services, env);
      if (!actorId) return;
      if (!newsletterStudio) {
        sendUnavailable(response);
        return;
      }
      const parsed = await readJsonObject(request);
      if (!parsed.ok) {
        sendJsonBodyError(response, request, parsed);
        return;
      }
      const body = parsed.value;
      const kind = isCalendarKind(body.kind) ? body.kind : "newsletter";
      const status = isCalendarStatus(body.status) ? body.status : "planned";
      const dateIso = asOptionalString(body.dateIso);
      if (!dateIso || !/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) {
        sendBadInput(response, "dateIso must be formatted as YYYY-MM-DD.");
        return;
      }
      const result = await newsletterStudio.saveCalendarEventForUser({
        actorUserId: actorId,
        publicationId: asOptionalString(body.publicationId),
        eventId: asOptionalString(body.eventId),
        title: asString(body.title),
        dateIso,
        kind,
        status,
        notes: asString(body.notes),
      });
      if (!result.ok) {
        sendJson(response, result.statusCode, {
          error: { code: result.errorCode, message: result.errorMessage },
        });
        return;
      }
      sendJson(response, 200, { data: result.data });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },

  "me.newsletter.calendar.item": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, url, services, env, routeParams, newsletterStudio } = ctx;
    if (!services) {
      sendUnavailable(response);
      return;
    }
    try {
      const actorId = await authenticatedWriteActor(request, response, services, env);
      if (!actorId) return;
      if (!newsletterStudio) {
        sendUnavailable(response);
        return;
      }
      const eventId = routeParams.eventId?.trim();
      if (!eventId) {
        sendBadInput(response, "Missing eventId.");
        return;
      }
      const result = await newsletterStudio.deleteCalendarEventForUser({
        actorUserId: actorId,
        publicationId: url.searchParams.get("publicationId") ?? undefined,
        eventId,
      });
      if (!result.ok) {
        sendJson(response, result.statusCode, {
          error: { code: result.errorCode, message: result.errorMessage },
        });
        return;
      }
      sendJson(response, 200, { data: result.data });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },

  "newsletter.subscribe": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, env, clientAddress, newsletterStudio } = ctx;
    if (!newsletterStudio) {
      sendUnavailable(response);
      return;
    }
    try {
      const raw = await readRawBodyBuffer(request, MAX_SUBSCRIBE_BODY_BYTES);
      if (!raw.ok) {
        sendJson(response, raw.status, {
          error: {
            code: raw.status === 413 ? "PAYLOAD_TOO_LARGE" : "BAD_REQUEST",
            message: raw.message,
          },
        });
        return;
      }

      let body: Record<string, unknown>;
      try {
        const parsed = JSON.parse(raw.text) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          sendBadInput(response, "Subscription payload must be a JSON object.");
          return;
        }
        body = parsed as Record<string, unknown>;
      } catch {
        sendBadInput(response, "Subscription payload must be valid JSON.");
        return;
      }

      const email = asString(body.email).trim().toLowerCase();
      if (
        email.length === 0 ||
        email.length > MAX_EMAIL_LENGTH ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
      ) {
        sendBadInput(response, "A valid email address (max 254 characters) is required.");
        return;
      }

      const publicationId = asOptionalString(body.publicationId);
      if (
        publicationId &&
        (publicationId.length > MAX_PUBLICATION_ID_LENGTH ||
          !/^[a-zA-Z0-9._:-]+$/.test(publicationId))
      ) {
        sendBadInput(response, "publicationId is malformed or exceeds length limit.");
        return;
      }

      let segments: string[] | undefined;
      if (body.segments !== undefined) {
        if (!Array.isArray(body.segments) || body.segments.length > MAX_SEGMENTS_COUNT) {
          sendBadInput(response, `segments must be an array of at most ${MAX_SEGMENTS_COUNT} items.`);
          return;
        }
        const cleaned: string[] = [];
        for (const item of body.segments) {
          if (typeof item !== "string" || item.trim().length > MAX_SEGMENT_LENGTH) {
            sendBadInput(response, `Each segment must be a string up to ${MAX_SEGMENT_LENGTH} characters.`);
            return;
          }
          if (item.trim().length > 0) cleaned.push(item.trim().toLowerCase());
        }
        segments = cleaned;
      }

      // Multi-dimensional abuse protection: IP, email, and publication quotas.
      const ipLimit = parsePositiveIntEnv(env.NEWSLETTER_SUBSCRIBE_RATE_LIMIT_IP_MAX, 10);
      const emailLimit = parsePositiveIntEnv(env.NEWSLETTER_SUBSCRIBE_RATE_LIMIT_EMAIL_MAX, 5);
      const pubLimit = parsePositiveIntEnv(env.NEWSLETTER_SUBSCRIBE_RATE_LIMIT_PUB_MAX, 60);
      const effectivePub = publicationId ?? "default";

      const quotaChecks = [
        {
          key: hashRateLimitDimension("sub:ip", clientAddress || "unknown"),
          limit: ipLimit,
          windowSeconds: 60,
        },
        {
          key: hashRateLimitDimension("sub:email", email),
          limit: emailLimit,
          windowSeconds: 300,
        },
        {
          key: hashRateLimitDimension("sub:pub", effectivePub),
          limit: pubLimit,
          windowSeconds: 60,
        },
      ];
      for (const check of quotaChecks) {
        const verdict = await consumeSubscribeQuota({
          ctx,
          key: check.key,
          limit: check.limit,
          windowSeconds: check.windowSeconds,
        });
        if (!verdict.allowed) {
          response.setHeader("Retry-After", String(verdict.retryAfterSeconds));
          sendJson(response, 429, {
            error: {
              code: "RATE_LIMITED",
              message: "Too many subscription requests. Please try again later.",
            },
          });
          return;
        }
      }

      const locale = body.locale === "en" ? "en" : "zh-CN";
      const tier = body.tier === "patron" ? "patron" : "free";
      const result = await newsletterStudio.requestDoubleOptInSubscription({
        email,
        locale,
        tier,
        segments,
        publicationId,
        dispatchImmediately: true,
      });

      // Only surface syntax/validation 400 errors; never enumerate whether an
      // address is already active, suppressed, bounced, or in cooldown.
      if (!result.ok && result.statusCode === 400) {
        sendJson(response, 400, {
          error: { code: result.errorCode, message: result.errorMessage },
        });
        return;
      }

      sendJson(response, 202, {
        data: {
          accepted: true,
          message:
            locale === "en"
              ? "If this email is eligible, a confirmation link will be sent shortly."
              : "若该邮箱符合订阅条件，确认链接将很快发送至您的收件箱。",
        },
      });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },

  "newsletter.confirm": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, newsletterStudio } = ctx;
    if (!newsletterStudio) {
      sendUnavailable(response);
      return;
    }
    try {
      const parsed = await readJsonObject(request);
      if (!parsed.ok) {
        sendJsonBodyError(response, request, parsed);
        return;
      }
      const email = asString(parsed.value.email);
      const token = asString(parsed.value.token);
      const publicationId = asOptionalString(parsed.value.publicationId);
      if (!email.trim() || !token.trim()) {
        sendBadInput(response, "Both email and token are required.");
        return;
      }
      const result = await newsletterStudio.confirmDoubleOptIn({
        email,
        token,
        ...(publicationId ? { publicationId } : {}),
      });
      if (!result.ok || !result.data) {
        const status =
          result.errorCode === "TOKEN_EXPIRED" || result.errorCode === "TOKEN_ALREADY_USED"
            ? 410
            : 400;
        sendJson(response, status, {
          error: {
            code: result.errorCode ?? "CONFIRMATION_FAILED",
            message: result.errorMessage ?? "Could not confirm subscription.",
          },
        });
        return;
      }
      sendJson(response, 200, { data: result.data });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },

  /**
   * RFC 8058 One-Click Unsubscribe (`POST /api/v1/newsletter/unsubscribe`).
   *
   * Unauthenticated, cookie-less, CSRF-safe: accepts either:
   * - `application/x-www-form-urlencoded` body `List-Unsubscribe=One-Click`
   *   with `?token=<opaque>` query parameter (RFC 8058 §3.1 mail client flow)
   * - `application/json` body `{ "token": "<opaque>" }`
   *
   * `GET` is NOT registered in `REST_ROUTES`, so `GET` automatically returns
   * `405 Method Not Allowed` and never mutates subscription state.
   */
  "newsletter.unsubscribe": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, url, newsletterStudio } = ctx;
    if (!newsletterStudio) {
      sendUnavailable(response);
      return;
    }
    try {
      const raw = await readRawTextBody(request);
      if (!raw.ok) {
        sendJson(response, raw.status, {
          error: { code: "BAD_REQUEST", message: raw.message },
        });
        return;
      }

      let token = url.searchParams.get("token")?.trim() ?? "";
      let publicationId = url.searchParams.get("publicationId")?.trim() || undefined;
      const contentType = (request.headers["content-type"] ?? "").toLowerCase();
      if (contentType.includes("application/json")) {
        try {
          const obj = JSON.parse(raw.text || "{}") as Record<string, unknown>;
          if (!token && typeof obj.token === "string") {
            token = obj.token.trim();
          }
          if (!publicationId && typeof obj.publicationId === "string" && obj.publicationId.trim()) {
            publicationId = obj.publicationId.trim();
          }
        } catch {
          sendBadInput(response, "Malformed JSON body.");
          return;
        }
      } else if (contentType.includes("application/x-www-form-urlencoded")) {
        const form = new URLSearchParams(raw.text);
        if (!token) {
          token = form.get("token")?.trim() ?? "";
        }
        if (!publicationId) {
          const formPub = form.get("publicationId")?.trim();
          if (formPub) publicationId = formPub;
        }
      }

      if (!token) {
        sendBadInput(response, "Missing unsubscribe token.");
        return;
      }

      const result = await newsletterStudio.oneClickUnsubscribe({
        token,
        ...(publicationId ? { publicationId } : {}),
      });
      if (!result.ok || !result.data) {
        sendJson(response, 400, {
          error: {
            code: result.errorCode ?? "UNSUBSCRIBE_FAILED",
            message: result.errorMessage ?? "Invalid or expired unsubscribe token.",
          },
        });
        return;
      }
      sendJson(response, 200, { data: result.data });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },

  "newsletter.webhooks": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, env, routeParams, newsletterStudio } = ctx;
    if (!newsletterStudio) {
      sendUnavailable(response);
      return;
    }
    const provider = routeParams.provider as SupportedWebhookProvider | undefined;
    if (
      provider !== "resend" &&
      provider !== "sendgrid" &&
      provider !== "brevo" &&
      provider !== "smtp"
    ) {
      sendBadInput(response, "Unsupported webhook provider.");
      return;
    }
    try {
      const raw = await readRawBodyBuffer(request, MAX_WEBHOOK_BODY_BYTES);
      if (!raw.ok) {
        sendJson(response, raw.status, {
          error: {
            code: raw.status === 413 ? "PAYLOAD_TOO_LARGE" : "BAD_REQUEST",
            message: raw.message,
          },
        });
        return;
      }

      const verification = verifyNewsletterWebhookRequest({
        provider,
        rawBody: raw.buffer,
        headers: request.headers,
        env,
      });
      if (!verification.ok) {
        sendJson(response, verification.statusCode, {
          error: {
            code: verification.errorCode ?? "WEBHOOK_UNAUTHORIZED",
            message: verification.message ?? "Webhook signature verification failed.",
          },
        });
        return;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(raw.text);
      } catch {
        sendBadInput(response, "Webhook payload must be valid JSON.");
        return;
      }

      // SendGrid Event Webhook ALWAYS delivers a JSON array of event objects.
      if (provider === "sendgrid") {
        if (!Array.isArray(parsed) || parsed.length === 0) {
          sendBadInput(
            response,
            "SendGrid Event Webhook payload must be a non-empty JSON array of event objects.",
          );
          return;
        }
        const nowIso = new Date().toISOString();
        let processedCount = 0;
        let duplicateCount = 0;
        let suppressedCount = 0;
        let invalidCount = 0;
        const results: {
          readonly index: number;
          readonly providerEventId: string;
          readonly duplicate: boolean;
          readonly suppressed: boolean;
        }[] = [];
        const invalidEvents: {
          readonly index: number;
          readonly errorCode: string;
          readonly message: string;
        }[] = [];

        for (let index = 0; index < parsed.length; index += 1) {
          const item = parsed[index];
          if (!item || typeof item !== "object" || Array.isArray(item)) {
            invalidCount += 1;
            invalidEvents.push({
              index,
              errorCode: "INVALID_EVENT_ITEM",
              message: "Event entry must be a JSON object.",
            });
            continue;
          }
          const record = item as Record<string, unknown>;
          const { eventType, providerEventId, recipientEmail, providerMessageId } =
            extractWebhookEventFields(record, request.headers);
          if (!eventType || !providerEventId || !recipientEmail) {
            invalidCount += 1;
            invalidEvents.push({
              index,
              errorCode: "INVALID_EVENT_FIELDS",
              message: "SendGrid event must include event, sg_event_id, and email.",
            });
            continue;
          }
          const ingestRes = await newsletterStudio.ingestVerifiedWebhook({
            providerKind: "sendgrid",
            providerEventId,
            providerMessageId,
            eventType,
            recipientEmail,
            payload: record,
            nowIso,
          });
          if (!ingestRes.ok || !ingestRes.data) {
            invalidCount += 1;
            invalidEvents.push({
              index,
              errorCode: ingestRes.errorCode ?? "WEBHOOK_PROCESSING_FAILED",
              message: ingestRes.errorMessage ?? "Failed to process SendGrid event.",
            });
            continue;
          }
          processedCount += 1;
          if (ingestRes.data.duplicate) duplicateCount += 1;
          if (ingestRes.data.suppressed) suppressedCount += 1;
          results.push({
            index,
            providerEventId,
            duplicate: ingestRes.data.duplicate,
            suppressed: ingestRes.data.suppressed,
          });
        }

        if (processedCount === 0 && invalidCount > 0) {
          sendJson(response, 400, {
            error: {
              code: "WEBHOOK_BATCH_INVALID",
              message: "All events in the SendGrid webhook batch were invalid.",
            },
            data: {
              totalCount: parsed.length,
              processedCount,
              duplicateCount,
              suppressedCount,
              invalidCount,
              invalidEvents,
            },
          });
          return;
        }

        sendJson(response, 200, {
          data: {
            totalCount: parsed.length,
            processedCount,
            duplicateCount,
            suppressedCount,
            invalidCount,
            results,
            invalidEvents,
          },
        });
        return;
      }

      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        sendBadInput(response, "Webhook payload must be a JSON object.");
        return;
      }
      const payload = parsed as Record<string, unknown>;
      const { eventType, providerEventId, recipientEmail, providerMessageId } =
        extractWebhookEventFields(payload, request.headers);

      if (!eventType || !providerEventId || !recipientEmail) {
        sendBadInput(
          response,
          "Webhook payload must include eventType/type, providerEventId/id, and recipientEmail/email.",
        );
        return;
      }

      const result = await newsletterStudio.ingestVerifiedWebhook({
        providerKind: provider,
        providerEventId,
        providerMessageId,
        eventType,
        recipientEmail,
        payload,
        nowIso: new Date().toISOString(),
      });
      if (!result.ok || !result.data) {
        sendJson(response, 400, {
          error: {
            code: result.errorCode ?? "WEBHOOK_PROCESSING_FAILED",
            message: result.errorMessage ?? "Webhook event could not be processed.",
          },
        });
        return;
      }
      sendJson(response, 200, { data: result.data });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },
});

export const NEWSLETTER_ROUTE_IDS: readonly string[] = Object.freeze(
  Object.keys(NEWSLETTER_ROUTE_HANDLERS),
);

export async function handleNewsletterRoutes(ctx: RestRouteContext): Promise<boolean> {
  const handler = NEWSLETTER_ROUTE_HANDLERS[ctx.routeId ?? ""];
  if (!handler) return false;
  await handler(ctx);
  return true;
}
