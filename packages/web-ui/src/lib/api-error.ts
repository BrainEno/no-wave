import type { Locale } from "./content.ts";
import { getUi, type UiCopy } from "./ui-copy.ts";

/**
 * The shape the API answers with when it refuses a request.
 *
 * Every field is optional on purpose: the payload arrives from the network and
 * this module's job is to survive a body that is missing, empty, or not JSON at
 * all, which is what a proxy answers with when the API is down.
 */
export type ApiErrorPayload = { error?: { code?: unknown; message?: unknown } };

export type ApiErrorOptions = {
  /**
   * `"auth"` maps `UNAUTHENTICATED` to a credential-check hint (login/restore);
   * `"general"` (default) maps it to a session-expired hint for signed-in pages.
   */
  context?: "auth" | "general";
};

/**
 * Known backend error codes mapped to clear, reader-friendly copy in the
 * page's own language.
 *
 * The API answers with a stable code and a deliberately generic English
 * sentence: it cannot know what the page around it is doing, and it must not
 * leak internals. Every domain error code defined by `DOMAIN_ERROR_RESPONSES`
 * is translated here so readers never see raw English backend jargon.
 */
const CODE_MESSAGES: Readonly<Record<string, (ui: UiCopy, options?: ApiErrorOptions) => string>> = Object.freeze({
  UNAUTHENTICATED: (ui, options) =>
    options?.context === "auth" ? ui.auth.invalidCredentials : ui.errors.sessionExpired,
  BAD_USER_INPUT: (ui) => ui.errors.badInput,
  EMAIL_TAKEN: (ui) => ui.auth.emailTaken,
  RATE_LIMITED: (ui) => ui.auth.rateLimited,
  FORBIDDEN: (ui) => ui.errors.forbidden,
  NOT_FOUND: (ui) => ui.errors.notFound,
  CONFLICT: (ui) => ui.errors.conflict,
  ARTICLE_VERSION_CONFLICT: (ui) => ui.errors.articleVersionConflict,
  IMPORT_PLAN_INVALID: (ui) => ui.errors.importPlanInvalid,
  IDEMPOTENCY_CONFLICT: (ui) => ui.errors.idempotencyConflict,
  ACCOUNT_DEACTIVATED: (ui) => ui.errors.accountDeactivated,
  SERVICE_UNAVAILABLE: (ui) => ui.errors.serviceUnavailable,
  UNAVAILABLE: (ui) => ui.errors.serviceUnavailable,
  MAIL_DISABLED: (ui) => ui.errors.mailDisabled,
  MAIL_PROVIDER_NOT_READY: (ui) => ui.errors.mailProviderNotReady,
  MEDIA_DELETE_DISABLED: (ui) => ui.errors.mediaDeleteDisabled,
  MODERATION_UNAVAILABLE: (ui) => ui.errors.moderationUnavailable,
  COMMENT_DEPTH_EXCEEDED: (ui) => ui.errors.commentDepthExceeded,
  MESSAGE_BLOCKED: (ui) => ui.errors.messageBlocked,
  MESSAGE_REVOKE_WINDOW_CLOSED: (ui) => ui.errors.messageRevokeWindowClosed,
  MESSAGE_REVOKED: (ui) => ui.errors.messageRevoked,
  MESSAGE_REFERENCE_NOT_FOUND: (ui) => ui.errors.messageReferenceNotFound,
  PAYLOAD_TOO_LARGE: (ui) => ui.errors.payloadTooLarge,
  UNSUPPORTED_MEDIA_TYPE: (ui) => ui.errors.unsupportedMediaType,
  INTERNAL: (ui) => ui.errors.internal,
  INTERNAL_SERVER_ERROR: (ui) => ui.errors.internal,
});

const NETWORK_ERROR_PATTERNS = [
  /^failed to fetch$/i,
  /^load failed$/i,
  /^fetch failed$/i,
  /^networkerror\b/i,
  /^network request failed$/i,
  /the internet connection appears to be offline/i,
];

/** The code the API answered with, or `""` when the body has none. */
export function apiErrorCode(payload: unknown): string {
  if (typeof payload !== "object" || payload === null || !("error" in payload)) return "";
  const error = (payload as ApiErrorPayload).error;
  if (typeof error !== "object" || error === null) return "";
  return typeof error.code === "string" ? error.code : "";
}

/**
 * Words to show a reader for a refused request.
 *
 * A known code is answered from the interface copy, so the sentence matches the
 * page around it. Unrecognised custom codes still pass through their message so
 * novel clues are not silently swallowed, and an unusable body falls back to
 * `fallback`.
 */
export function apiErrorMessage(
  payload: unknown,
  locale: Locale,
  fallback?: string,
  options?: ApiErrorOptions,
): string {
  const ui = getUi(locale);
  const resolved = fallback ?? ui.auth.failed;
  if (typeof payload !== "object" || payload === null || !("error" in payload)) return resolved;
  const error = (payload as ApiErrorPayload).error;
  if (typeof error !== "object" || error === null) return resolved;
  const known = CODE_MESSAGES[apiErrorCode(payload)];
  if (known) return known(ui, options);
  return typeof error.message === "string" && error.message ? error.message : resolved;
}

/**
 * Turns a caught client-side exception (such as a browser `TypeError: Failed to
 * fetch` or `AbortError`) into a clear localized sentence instead of leaking
 * raw English engine text into the UI.
 */
export function friendlyErrorMessage(caught: unknown, locale: Locale, fallback?: string): string {
  const ui = getUi(locale);
  const resolved = fallback ?? ui.auth.failed;
  if (!(caught instanceof Error) || !caught.message) return resolved;
  const trimmed = caught.message.trim();
  if (!trimmed) return resolved;
  if (caught.name === "AbortError" || NETWORK_ERROR_PATTERNS.some((pattern) => pattern.test(trimmed))) {
    return ui.errors.network;
  }
  return trimmed;
}
