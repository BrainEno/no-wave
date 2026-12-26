import type { LoaderFunctionArgs } from "react-router";
import { errorResponse, forwardAuthoringRequest } from "@no-wave/web-http";
import { apiProxyConfig } from "../lib/runtime.ts";

/**
 * `GET /api/authoring/moderation/me?kind=decisions|reports`
 *
 * Authenticated BFF proxy for subject & reporter self-service portals (ADR 0026).
 */
export async function loader({ request }: LoaderFunctionArgs) {
  const url = new URL(request.url);
  const kind = url.searchParams.get("kind") ?? "decisions";
  const limit = url.searchParams.get("limit");
  const offset = url.searchParams.get("offset");

  const qs = new URLSearchParams();
  if (limit && /^\d+$/.test(limit)) qs.set("limit", limit);
  if (offset && /^\d+$/.test(offset)) qs.set("offset", offset);
  const suffix = qs.size > 0 ? `?${qs.toString()}` : "";

  if (kind === "decisions") {
    return forwardAuthoringRequest(
      request,
      `api/v1/me/moderation-decisions${suffix}`,
      "GET",
      apiProxyConfig(),
    );
  }
  if (kind === "reports") {
    return forwardAuthoringRequest(
      request,
      `api/v1/me/reports${suffix}`,
      "GET",
      apiProxyConfig(),
    );
  }
  return errorResponse("BAD_USER_INPUT", "Invalid self-service kind.", 400);
}
