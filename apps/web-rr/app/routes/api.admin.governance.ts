import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import {
  errorResponse,
  forwardAuthoringRequest,
  isSameOriginRequest,
} from "@no-wave/web-http";
import { apiProxyConfig } from "../lib/runtime.ts";

const SAFE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

/**
 * `GET /api/authoring/admin/governance?view=overview|holds|escalations|audit`
 *
 * Authenticated BFF read proxy for the Platform Governance Closed-Loop Console.
 */
export async function loader({ request }: LoaderFunctionArgs) {
  const url = new URL(request.url);
  const view = url.searchParams.get("view") ?? "overview";
  const config = apiProxyConfig();

  if (view === "overview") {
    return forwardAuthoringRequest(
      request,
      "api/v1/admin/governance/overview",
      "GET",
      config,
    );
  }

  if (view === "holds") {
    const qs = new URLSearchParams();
    if (url.searchParams.get("activeOnly") === "true") {
      qs.set("activeOnly", "true");
    }
    const limit = url.searchParams.get("limit");
    const offset = url.searchParams.get("offset");
    if (limit && /^\d+$/.test(limit)) qs.set("limit", limit);
    if (offset && /^\d+$/.test(offset)) qs.set("offset", offset);
    const suffix = qs.size > 0 ? `?${qs.toString()}` : "";
    return forwardAuthoringRequest(
      request,
      `api/v1/admin/governance/holds${suffix}`,
      "GET",
      config,
    );
  }

  if (view === "escalations") {
    const qs = new URLSearchParams();
    const status = url.searchParams.get("status");
    if (status === "open" || status === "acknowledged" || status === "resolved") {
      qs.set("status", status);
    }
    const limit = url.searchParams.get("limit");
    const offset = url.searchParams.get("offset");
    if (limit && /^\d+$/.test(limit)) qs.set("limit", limit);
    if (offset && /^\d+$/.test(offset)) qs.set("offset", offset);
    const suffix = qs.size > 0 ? `?${qs.toString()}` : "";
    return forwardAuthoringRequest(
      request,
      `api/v1/admin/governance/escalations${suffix}`,
      "GET",
      config,
    );
  }

  if (view === "audit") {
    const qs = new URLSearchParams();
    const actorId = url.searchParams.get("actorId")?.trim();
    const actionName = url.searchParams.get("action")?.trim();
    const caseId = url.searchParams.get("caseId")?.trim();
    const limit = url.searchParams.get("limit");
    const offset = url.searchParams.get("offset");
    if (actorId && SAFE_ID_PATTERN.test(actorId)) qs.set("actorId", actorId);
    if (actionName && SAFE_ID_PATTERN.test(actionName)) qs.set("action", actionName);
    if (caseId && SAFE_ID_PATTERN.test(caseId)) qs.set("caseId", caseId);
    if (limit && /^\d+$/.test(limit)) qs.set("limit", limit);
    if (offset && /^\d+$/.test(offset)) qs.set("offset", offset);
    const suffix = qs.size > 0 ? `?${qs.toString()}` : "";
    return forwardAuthoringRequest(
      request,
      `api/v1/admin/governance/audit${suffix}`,
      "GET",
      config,
    );
  }

  return errorResponse("BAD_USER_INPUT", "Invalid governance view parameter.", 400);
}

/**
 * `POST /api/authoring/admin/governance`
 *
 * Authenticated, same-origin CSRF-checked BFF mutation proxy for admin governance actions.
 */
export async function action({ request }: ActionFunctionArgs) {
  if (request.method.toUpperCase() !== "POST") {
    return errorResponse("METHOD_NOT_ALLOWED", "Only POST is supported.", 405);
  }
  if (isSameOriginRequest(request) === false) {
    return errorResponse(
      "FORBIDDEN_ORIGIN",
      "Cross-origin governance mutations are refused.",
      403,
    );
  }

  let payload: Record<string, unknown>;
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return errorResponse("BAD_USER_INPUT", "Request body must be a JSON object.", 400);
    }
    payload = parsed as Record<string, unknown>;
  } catch {
    return errorResponse("BAD_USER_INPUT", "Invalid JSON payload.", 400);
  }

  const intent = typeof payload.intent === "string" ? payload.intent : "";
  const config = apiProxyConfig();

  if (intent === "sweep_escalations") {
    return forwardAuthoringRequest(
      request,
      "api/v1/admin/governance/escalations/sweep",
      "POST",
      config,
      JSON.stringify({}),
    );
  }

  if (intent === "update_escalation_status") {
    const escalationId =
      typeof payload.escalationId === "string" ? payload.escalationId.trim() : "";
    if (!SAFE_ID_PATTERN.test(escalationId)) {
      return errorResponse("BAD_USER_INPUT", "Invalid escalationId.", 400);
    }
    return forwardAuthoringRequest(
      request,
      `api/v1/admin/governance/escalations/${encodeURIComponent(escalationId)}/status`,
      "POST",
      config,
      JSON.stringify({
        status: payload.status,
        note: payload.note,
      }),
    );
  }

  if (intent === "reassess_hold") {
    const holdId = typeof payload.holdId === "string" ? payload.holdId.trim() : "";
    if (!SAFE_ID_PATTERN.test(holdId)) {
      return errorResponse("BAD_USER_INPUT", "Invalid holdId.", 400);
    }
    return forwardAuthoringRequest(
      request,
      `api/v1/admin/governance/holds/${encodeURIComponent(holdId)}/reassess`,
      "POST",
      config,
      JSON.stringify({
        outcome: payload.outcome,
        rationale: payload.rationale,
        nextReviewDays: payload.nextReviewDays,
      }),
    );
  }

  if (intent === "publish_policy") {
    return forwardAuthoringRequest(
      request,
      "api/v1/admin/governance/policy",
      "POST",
      config,
      JSON.stringify({
        holdReassessmentIntervalDays: payload.holdReassessmentIntervalDays,
        caseSlaWarningDays: payload.caseSlaWarningDays,
        caseEscalationDays: payload.caseEscalationDays,
        appealWindowDays: payload.appealWindowDays,
        evidenceRetentionDays: payload.evidenceRetentionDays,
        auditRetentionDays: payload.auditRetentionDays,
        rubricSummary: payload.rubricSummary,
        brightLines: payload.brightLines,
      }),
    );
  }

  if (intent === "publish_snapshot") {
    return forwardAuthoringRequest(
      request,
      "api/v1/admin/governance/transparency/snapshots",
      "POST",
      config,
      JSON.stringify({
        periodLabel: payload.periodLabel,
        periodStart: payload.periodStart,
        periodEnd: payload.periodEnd,
      }),
    );
  }

  return errorResponse("BAD_USER_INPUT", "Unknown governance mutation intent.", 400);
}
