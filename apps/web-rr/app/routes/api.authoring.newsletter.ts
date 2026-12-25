import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import {
  errorResponse,
  forwardAuthoringRequest,
  isSameOriginRequest,
} from "@no-wave/web-http";
import { apiProxyConfig } from "../lib/runtime.ts";

const SAFE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

function buildStudioPath(url: URL): string | Response {
  const pubId = url.searchParams.get("publicationId");
  if (pubId === null || pubId.trim().length === 0) {
    return "api/v1/me/newsletter/studio";
  }
  const trimmed = pubId.trim();
  if (!SAFE_ID_PATTERN.test(trimmed)) {
    return errorResponse("BAD_USER_INPUT", "Invalid publicationId.", 400);
  }
  return `api/v1/me/newsletter/studio?publicationId=${encodeURIComponent(trimmed)}`;
}

/**
 * `GET /api/authoring/newsletter` — authenticated BFF read for Newsletter Studio.
 */
export async function loader({ request }: LoaderFunctionArgs) {
  const pathOrErr = buildStudioPath(new URL(request.url));
  if (pathOrErr instanceof Response) return pathOrErr;
  return forwardAuthoringRequest(request, pathOrErr, "GET", apiProxyConfig());
}

/**
 * `POST /api/authoring/newsletter` — authenticated BFF mutations for Newsletter Studio.
 *
 * Enforces exact same-origin check and forwards cookies as Bearer auth via
 * `forwardAuthoringRequest`. Never fabricates data when the API is unavailable.
 */
export async function action({ request }: ActionFunctionArgs) {
  if (request.method.toUpperCase() !== "POST") {
    return errorResponse("METHOD_NOT_ALLOWED", "Only POST is supported.", 405);
  }
  if (isSameOriginRequest(request) === false) {
    return errorResponse("FORBIDDEN_ORIGIN", "Cross-origin newsletter mutations are refused.", 403);
  }

  let payload: Record<string, unknown>;
  try {
    const parsed = (await request.json()) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return errorResponse("BAD_USER_INPUT", "Request body must be a JSON object.", 400);
    }
    payload = parsed as Record<string, unknown>;
  } catch {
    return errorResponse("BAD_USER_INPUT", "Invalid JSON payload.", 400);
  }

  const intent = typeof payload.intent === "string" ? payload.intent : "";
  const config = apiProxyConfig();

  if (intent === "save_draft") {
    return forwardAuthoringRequest(
      request,
      "api/v1/me/newsletter/drafts",
      "POST",
      config,
      JSON.stringify(payload),
    );
  }
  if (intent === "enqueue_campaign") {
    return forwardAuthoringRequest(
      request,
      "api/v1/me/newsletter/campaigns",
      "POST",
      config,
      JSON.stringify(payload),
    );
  }
  if (intent === "dispatch_pending") {
    return forwardAuthoringRequest(
      request,
      "api/v1/me/newsletter/dispatch",
      "POST",
      config,
      JSON.stringify(payload),
    );
  }
  if (intent === "save_calendar_event") {
    return forwardAuthoringRequest(
      request,
      "api/v1/me/newsletter/calendar",
      "POST",
      config,
      JSON.stringify(payload),
    );
  }
  if (intent === "delete_calendar_event") {
    const eventId = typeof payload.eventId === "string" ? payload.eventId.trim() : "";
    if (!SAFE_ID_PATTERN.test(eventId)) {
      return errorResponse("BAD_USER_INPUT", "Invalid eventId.", 400);
    }
    const pubId = typeof payload.publicationId === "string" ? payload.publicationId.trim() : "";
    const qs = pubId && SAFE_ID_PATTERN.test(pubId)
      ? `?publicationId=${encodeURIComponent(pubId)}`
      : "";
    return forwardAuthoringRequest(
      request,
      `api/v1/me/newsletter/calendar/${encodeURIComponent(eventId)}${qs}`,
      "DELETE",
      config,
    );
  }

  return errorResponse("BAD_USER_INPUT", "Unsupported newsletter studio action intent.", 400);
}
