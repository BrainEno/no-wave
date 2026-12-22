import type { ApiProxyConfig } from "./api.ts";
import { readLimitedJson } from "./body.ts";
import { forwardAuthoringRequest } from "./forward.ts";
import { errorResponse, isRecord } from "./http.ts";
import { isSameOriginRequest } from "./policy.ts";

/**
 * Moderation reporting, appeals, and administrator review proxy seam (ADR 0026).
 *
 * Mirrors the API's closed moderation vocabulary so malformed browser requests
 * fail fast at the BFF edge with `Cache-Control: no-store`, while keeping every
 * authorization, conflict-of-interest, and `MODERATION_ENABLED` feature-flag
 * decision authoritative inside the API service.
 *
 * Nothing in this module imports a web framework.
 */

export const MODERATION_TARGET_TYPES = [
  "article",
  "comment",
  "profile",
  "message",
] as const;
export type ModerationTargetType = (typeof MODERATION_TARGET_TYPES)[number];

export const MODERATION_REASON_CODES = [
  "spam",
  "harassment",
  "hate",
  "sexual_content",
  "violence",
  "self_harm",
  "misinformation",
  "copyright_or_privacy",
  "personal_data",
  "other",
] as const;
export type ModerationReasonCode = (typeof MODERATION_REASON_CODES)[number];

export const MODERATION_CASE_STATUSES = [
  "open",
  "decided",
  "appealed",
  "closed",
] as const;
export type ModerationCaseStatus = (typeof MODERATION_CASE_STATUSES)[number];

export const MODERATION_DECISION_ACTIONS = [
  "no_action",
  "visibility_hold",
] as const;
export type ModerationDecisionAction =
  (typeof MODERATION_DECISION_ACTIONS)[number];

export const MODERATION_REASON_CATEGORIES = [
  "no_action",
  "harmful_content",
  "harassment",
  "hate",
  "sexual_content",
  "violence",
  "self_harm",
  "misinformation",
  "privacy_or_copyright",
  "spam",
] as const;
export type ModerationReasonCategory =
  (typeof MODERATION_REASON_CATEGORIES)[number];

export const MODERATION_APPEAL_OUTCOMES = ["upheld", "reversed"] as const;
export type ModerationAppealOutcome =
  (typeof MODERATION_APPEAL_OUTCOMES)[number];

export const MODERATION_MAX_NOTE_LENGTH = 2_000;
export const MODERATION_QUEUE_PAGE_MAX = 100;
export const MODERATION_QUEUE_OFFSET_MAX = 1_000_000;
export const MODERATION_BODY_MAX_BYTES = 16 * 1024;

const MODERATION_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export function isModerationId(value: unknown): value is string {
  return typeof value === "string" && MODERATION_ID_PATTERN.test(value);
}

export function isModerationTargetType(
  value: unknown,
): value is ModerationTargetType {
  return (
    typeof value === "string" &&
    (MODERATION_TARGET_TYPES as readonly string[]).includes(value)
  );
}

export function isModerationReasonCode(
  value: unknown,
): value is ModerationReasonCode {
  return (
    typeof value === "string" &&
    (MODERATION_REASON_CODES as readonly string[]).includes(value)
  );
}

export function isModerationCaseStatus(
  value: unknown,
): value is ModerationCaseStatus {
  return (
    typeof value === "string" &&
    (MODERATION_CASE_STATUSES as readonly string[]).includes(value)
  );
}

export function isModerationDecisionAction(
  value: unknown,
): value is ModerationDecisionAction {
  return (
    typeof value === "string" &&
    (MODERATION_DECISION_ACTIONS as readonly string[]).includes(value)
  );
}

export function isModerationReasonCategory(
  value: unknown,
): value is ModerationReasonCategory {
  return (
    typeof value === "string" &&
    (MODERATION_REASON_CATEGORIES as readonly string[]).includes(value)
  );
}

export function isModerationAppealOutcome(
  value: unknown,
): value is ModerationAppealOutcome {
  return (
    typeof value === "string" &&
    (MODERATION_APPEAL_OUTCOMES as readonly string[]).includes(value)
  );
}

export function moderationReportsPath(): string {
  return "api/v1/reports";
}

export function moderationOwnReportPath(reportId: string): string {
  return `api/v1/me/reports/${encodeURIComponent(reportId)}`;
}

export function moderationOwnDecisionPath(decisionId: string): string {
  return `api/v1/me/moderation-decisions/${encodeURIComponent(decisionId)}`;
}

export function moderationOwnDecisionAppealsPath(decisionId: string): string {
  return `api/v1/me/moderation-decisions/${encodeURIComponent(decisionId)}/appeals`;
}

export function adminModerationCasesPath(options: {
  status?: ModerationCaseStatus | null;
  limit?: number;
  offset?: number;
} = {}): string {
  const params = new URLSearchParams();
  if (options.limit !== undefined) params.set("limit", String(options.limit));
  if (options.offset !== undefined) params.set("offset", String(options.offset));
  if (options.status) params.set("status", options.status);
  const query = params.toString();
  return query.length > 0
    ? `api/v1/admin/moderation/cases?${query}`
    : "api/v1/admin/moderation/cases";
}

export function adminModerationCasePath(caseId: string): string {
  return `api/v1/admin/moderation/cases/${encodeURIComponent(caseId)}`;
}

export function adminModerationCaseDecisionsPath(caseId: string): string {
  return `api/v1/admin/moderation/cases/${encodeURIComponent(caseId)}/decisions`;
}

export function adminModerationAppealResolutionsPath(appealId: string): string {
  return `api/v1/admin/moderation/appeals/${encodeURIComponent(appealId)}/resolutions`;
}

function rejectCrossOrigin(request: Request): boolean {
  return isSameOriginRequest(request) === false;
}

function hasIdempotencyKey(request: Request): boolean {
  const key = request.headers.get("idempotency-key");
  return typeof key === "string" && key.trim().length > 0 && key.trim().length <= 128;
}

function validateOptionalNote(value: unknown): string | null | "invalid" {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") return "invalid";
  if (value.length > MODERATION_MAX_NOTE_LENGTH) return "invalid";
  return value;
}

function parseBoundedInt(
  raw: string | null,
  fallback: number,
  min: number,
  max: number,
): number | null {
  if (raw === null || raw.trim() === "") return fallback;
  if (!/^\d+$/.test(raw)) return null;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) return null;
  return parsed;
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** `POST /api/moderation/reports` -> `POST /api/v1/reports`. */
export async function handleModerationReportCreateRequest(
  request: Request,
  config: ApiProxyConfig = {},
): Promise<Response> {
  if (request.method.toUpperCase() !== "POST") {
    return errorResponse("METHOD_NOT_ALLOWED", "Only POST is supported for moderation reports.", 405);
  }
  if (rejectCrossOrigin(request)) {
    return errorResponse("ORIGIN_REJECTED", "The request origin was rejected.", 403);
  }
  if (!hasIdempotencyKey(request)) {
    return errorResponse("BAD_INPUT", "A report needs an Idempotency-Key header.", 400);
  }
  const body = await readLimitedJson(request, MODERATION_BODY_MAX_BYTES);
  if (!body.ok) return body.response;
  const data = parseJsonObject(body.text);
  if (!data) {
    return errorResponse("BAD_INPUT", "A report body must be a JSON object.", 400);
  }
  const { targetType, targetId, reason, note } = data;
  if (!isModerationTargetType(targetType)) {
    return errorResponse("BAD_INPUT", "Invalid moderation target type.", 400);
  }
  if (!isModerationId(targetId)) {
    return errorResponse("BAD_INPUT", "Invalid moderation target ID.", 400);
  }
  if (!isModerationReasonCode(reason)) {
    return errorResponse("BAD_INPUT", "Invalid moderation reason code.", 400);
  }
  const normalizedNote = validateOptionalNote(note);
  if (normalizedNote === "invalid") {
    return errorResponse("BAD_INPUT", "Report note must be a string within 2000 characters.", 400);
  }
  const payload = JSON.stringify({
    targetType,
    targetId,
    reason,
    ...(normalizedNote !== null ? { note: normalizedNote } : {}),
  });
  return forwardAuthoringRequest(request, moderationReportsPath(), "POST", config, payload);
}

/** `GET /api/moderation/reports/:id` -> `GET /api/v1/me/reports/:reportId`. */
export async function handleModerationOwnReportRequest(
  request: Request,
  reportId: string,
  config: ApiProxyConfig = {},
): Promise<Response> {
  if (request.method.toUpperCase() !== "GET") {
    return errorResponse("METHOD_NOT_ALLOWED", "Only GET is supported for reading a report receipt.", 405);
  }
  if (!isModerationId(reportId)) {
    return errorResponse("BAD_INPUT", "Invalid report ID.", 400);
  }
  return forwardAuthoringRequest(request, moderationOwnReportPath(reportId), "GET", config);
}

/** `GET /api/moderation/decisions/:id` -> `GET /api/v1/me/moderation-decisions/:decisionId`. */
export async function handleModerationOwnDecisionRequest(
  request: Request,
  decisionId: string,
  config: ApiProxyConfig = {},
): Promise<Response> {
  if (request.method.toUpperCase() !== "GET") {
    return errorResponse("METHOD_NOT_ALLOWED", "Only GET is supported for reading a moderation decision.", 405);
  }
  if (!isModerationId(decisionId)) {
    return errorResponse("BAD_INPUT", "Invalid decision ID.", 400);
  }
  return forwardAuthoringRequest(request, moderationOwnDecisionPath(decisionId), "GET", config);
}

/** `POST /api/moderation/decisions/:id/appeals` -> `POST /api/v1/me/moderation-decisions/:decisionId/appeals`. */
export async function handleModerationAppealCreateRequest(
  request: Request,
  decisionId: string,
  config: ApiProxyConfig = {},
): Promise<Response> {
  if (request.method.toUpperCase() !== "POST") {
    return errorResponse("METHOD_NOT_ALLOWED", "Only POST is supported for moderation appeals.", 405);
  }
  if (rejectCrossOrigin(request)) {
    return errorResponse("ORIGIN_REJECTED", "The request origin was rejected.", 403);
  }
  if (!isModerationId(decisionId)) {
    return errorResponse("BAD_INPUT", "Invalid decision ID.", 400);
  }
  if (!hasIdempotencyKey(request)) {
    return errorResponse("BAD_INPUT", "An appeal needs an Idempotency-Key header.", 400);
  }
  const body = await readLimitedJson(request, MODERATION_BODY_MAX_BYTES);
  if (!body.ok) return body.response;
  const data = parseJsonObject(body.text);
  if (!data) {
    return errorResponse("BAD_INPUT", "An appeal body must be a JSON object.", 400);
  }
  const normalizedNote = validateOptionalNote(data.note);
  if (normalizedNote === "invalid") {
    return errorResponse("BAD_INPUT", "Appeal note must be a string within 2000 characters.", 400);
  }
  const payload = JSON.stringify(normalizedNote !== null ? { note: normalizedNote } : {});
  return forwardAuthoringRequest(
    request,
    moderationOwnDecisionAppealsPath(decisionId),
    "POST",
    config,
    payload,
  );
}

/** `GET /api/admin/moderation/cases` -> `GET /api/v1/admin/moderation/cases`. */
export async function handleAdminModerationCasesRequest(
  request: Request,
  config: ApiProxyConfig = {},
): Promise<Response> {
  if (request.method.toUpperCase() !== "GET") {
    return errorResponse("METHOD_NOT_ALLOWED", "Only GET is supported for the moderation queue.", 405);
  }
  const url = new URL(request.url);
  const limit = parseBoundedInt(url.searchParams.get("limit"), 50, 1, MODERATION_QUEUE_PAGE_MAX);
  const offset = parseBoundedInt(url.searchParams.get("offset"), 0, 0, MODERATION_QUEUE_OFFSET_MAX);
  if (limit === null || offset === null) {
    return errorResponse("BAD_INPUT", "Invalid limit or offset query parameter.", 400);
  }
  const statusParam = url.searchParams.get("status");
  if (statusParam !== null && statusParam !== "" && !isModerationCaseStatus(statusParam)) {
    return errorResponse("BAD_INPUT", "Invalid moderation case status.", 400);
  }
  const path = adminModerationCasesPath({
    limit,
    offset,
    status: statusParam && isModerationCaseStatus(statusParam) ? statusParam : null,
  });
  return forwardAuthoringRequest(request, path, "GET", config);
}

/** `GET /api/admin/moderation/cases/:id` -> `GET /api/v1/admin/moderation/cases/:caseId`. */
export async function handleAdminModerationCaseDetailRequest(
  request: Request,
  caseId: string,
  config: ApiProxyConfig = {},
): Promise<Response> {
  if (request.method.toUpperCase() !== "GET") {
    return errorResponse("METHOD_NOT_ALLOWED", "Only GET is supported for moderation case details.", 405);
  }
  if (!isModerationId(caseId)) {
    return errorResponse("BAD_INPUT", "Invalid case ID.", 400);
  }
  return forwardAuthoringRequest(request, adminModerationCasePath(caseId), "GET", config);
}

/** `POST /api/admin/moderation/cases/:id/decisions` -> `POST /api/v1/admin/moderation/cases/:caseId/decisions`. */
export async function handleAdminModerationDecisionCreateRequest(
  request: Request,
  caseId: string,
  config: ApiProxyConfig = {},
): Promise<Response> {
  if (request.method.toUpperCase() !== "POST") {
    return errorResponse("METHOD_NOT_ALLOWED", "Only POST is supported for recording moderation decisions.", 405);
  }
  if (rejectCrossOrigin(request)) {
    return errorResponse("ORIGIN_REJECTED", "The request origin was rejected.", 403);
  }
  if (!isModerationId(caseId)) {
    return errorResponse("BAD_INPUT", "Invalid case ID.", 400);
  }
  if (!hasIdempotencyKey(request)) {
    return errorResponse("BAD_INPUT", "A decision needs an Idempotency-Key header.", 400);
  }
  const body = await readLimitedJson(request, MODERATION_BODY_MAX_BYTES);
  if (!body.ok) return body.response;
  const data = parseJsonObject(body.text);
  if (!data) {
    return errorResponse("BAD_INPUT", "A decision body must be a JSON object.", 400);
  }
  const { action, reasonCategory, expectedVersion } = data;
  if (!isModerationDecisionAction(action)) {
    return errorResponse("BAD_INPUT", "Invalid moderation decision action.", 400);
  }
  if (!isModerationReasonCategory(reasonCategory)) {
    return errorResponse("BAD_INPUT", "Invalid moderation reason category.", 400);
  }
  if (typeof expectedVersion !== "number" || !Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
    return errorResponse("BAD_INPUT", "A decision needs a positive integer expectedVersion.", 400);
  }
  const payload = JSON.stringify({ action, reasonCategory, expectedVersion });
  return forwardAuthoringRequest(
    request,
    adminModerationCaseDecisionsPath(caseId),
    "POST",
    config,
    payload,
  );
}

/** `POST /api/admin/moderation/appeals/:id/resolutions` -> `POST /api/v1/admin/moderation/appeals/:appealId/resolutions`. */
export async function handleAdminModerationAppealResolveRequest(
  request: Request,
  appealId: string,
  config: ApiProxyConfig = {},
): Promise<Response> {
  if (request.method.toUpperCase() !== "POST") {
    return errorResponse("METHOD_NOT_ALLOWED", "Only POST is supported for resolving appeals.", 405);
  }
  if (rejectCrossOrigin(request)) {
    return errorResponse("ORIGIN_REJECTED", "The request origin was rejected.", 403);
  }
  if (!isModerationId(appealId)) {
    return errorResponse("BAD_INPUT", "Invalid appeal ID.", 400);
  }
  if (!hasIdempotencyKey(request)) {
    return errorResponse("BAD_INPUT", "An appeal resolution needs an Idempotency-Key header.", 400);
  }
  const body = await readLimitedJson(request, MODERATION_BODY_MAX_BYTES);
  if (!body.ok) return body.response;
  const data = parseJsonObject(body.text);
  if (!data) {
    return errorResponse("BAD_INPUT", "An appeal resolution body must be a JSON object.", 400);
  }
  const { outcome } = data;
  if (!isModerationAppealOutcome(outcome)) {
    return errorResponse("BAD_INPUT", "Invalid appeal resolution outcome.", 400);
  }
  const payload = JSON.stringify({ outcome });
  return forwardAuthoringRequest(
    request,
    adminModerationAppealResolutionsPath(appealId),
    "POST",
    config,
    payload,
  );
}
