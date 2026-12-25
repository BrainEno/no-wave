/**
 * Newsletter REST Routes:
 * - Authenticated Creator Studio endpoints (`/api/v1/me/newsletter/*`)
 * - Public Double Opt-In endpoints (`/api/v1/newsletter/subscribe`, `/confirm`)
 * - Public RFC 8058 One-Click Unsubscribe (`POST /api/v1/newsletter/unsubscribe`)
 * - Cryptographically verified provider webhooks (`POST /api/v1/newsletter/webhooks/:provider`)
 */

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

async function readRawTextBody(
  request: IncomingMessage,
  maxBytes = MAX_RAW_BODY_BYTES,
): Promise<{ ok: true; text: string } | { ok: false; status: number; message: string }> {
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
  return { ok: true, text: Buffer.concat(chunks).toString("utf8") };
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
  if (lower === "email.bounced" || lower === "bounce" || lower === "hard_bounce") {
    return "hard_bounce";
  }
  if (lower === "deferred" || lower === "soft_bounce") return "soft_bounce";
  if (lower === "email.complained" || lower === "spamreport" || lower === "complaint") {
    return "complaint";
  }
  if (lower === "unsubscribe" || lower === "group_unsubscribe") return "unsubscribe";
  return null;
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
      const body = parsed.value;
      const email = asString(body.email);
      const locale = body.locale === "en" ? "en" : "zh-CN";
      const tier = body.tier === "patron" ? "patron" : "free";
      const segments = Array.isArray(body.segments)
        ? body.segments.filter((s): s is string => typeof s === "string")
        : undefined;
      const result = await newsletterStudio.requestDoubleOptInSubscription({
        email,
        locale,
        tier,
        segments,
        publicationId: asOptionalString(body.publicationId),
        dispatchImmediately: true,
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
      if (!email.trim() || !token.trim()) {
        sendBadInput(response, "Both email and token are required.");
        return;
      }
      const result = await newsletterStudio.confirmDoubleOptIn({ email, token });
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
      const contentType = (request.headers["content-type"] ?? "").toLowerCase();
      if (contentType.includes("application/json")) {
        try {
          const obj = JSON.parse(raw.text || "{}") as Record<string, unknown>;
          if (!token && typeof obj.token === "string") {
            token = obj.token.trim();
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
      }

      if (!token) {
        sendBadInput(response, "Missing unsubscribe token.");
        return;
      }

      const result = await newsletterStudio.oneClickUnsubscribe({ token });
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
      const raw = await readRawTextBody(request);
      if (!raw.ok) {
        sendJson(response, raw.status, {
          error: { code: "BAD_REQUEST", message: raw.message },
        });
        return;
      }

      const verification = verifyNewsletterWebhookRequest({
        provider,
        rawBody: raw.text,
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

      let payload: Record<string, unknown>;
      try {
        const parsed = JSON.parse(raw.text) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          sendBadInput(response, "Webhook payload must be a JSON object.");
          return;
        }
        payload = parsed as Record<string, unknown>;
      } catch {
        sendBadInput(response, "Webhook payload must be valid JSON.");
        return;
      }

      const eventType = normalizeWebhookEventType(payload.eventType ?? payload.type ?? payload.event);
      const providerEventId = asOptionalString(
        payload.providerEventId ?? payload.id ?? payload.event_id ?? payload.sg_event_id,
      );
      const recipientEmail = asOptionalString(
        payload.recipientEmail ?? payload.email ?? payload.to,
      );
      const providerMessageId =
        asOptionalString(
          payload.providerMessageId ?? payload.messageId ?? payload.email_id ?? payload.sg_message_id,
        ) ?? null;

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
