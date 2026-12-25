import type { ActionFunctionArgs } from "react-router";
import { errorResponse, isSameOriginRequest } from "@no-wave/web-http";
import { apiBaseUrl, apiTimeoutMs } from "../lib/runtime.ts";

/**
 * `POST /api/newsletter/confirm` — public, cookie-less BFF proxy for Double Opt-In.
 *
 * Intentionally exports ONLY `action` (no `loader`): `GET` requests are rejected
 * and can never mutate subscription state. No session cookie or login is
 * required; the confirmation token is forwarded strictly in the JSON request
 * body to `POST /api/v1/newsletter/confirm` and never logged.
 */
export async function action({ request }: ActionFunctionArgs) {
  if (request.method.toUpperCase() !== "POST") {
    return errorResponse("METHOD_NOT_ALLOWED", "Only POST is supported.", 405);
  }
  if (isSameOriginRequest(request) === false) {
    return errorResponse("FORBIDDEN_ORIGIN", "Cross-origin confirmation requests are refused.", 403);
  }

  let body: Record<string, unknown>;
  try {
    const parsed = (await request.json()) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return errorResponse("BAD_USER_INPUT", "Request body must be a JSON object.", 400);
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return errorResponse("BAD_USER_INPUT", "Invalid JSON payload.", 400);
  }

  const email = typeof body.email === "string" ? body.email.trim() : "";
  const token = typeof body.token === "string" ? body.token.trim() : "";
  const publicationId =
    typeof body.publicationId === "string" && body.publicationId.trim().length > 0
      ? body.publicationId.trim()
      : undefined;
  if (email.length === 0 || token.length === 0) {
    return errorResponse("BAD_USER_INPUT", "Both email and token are required.", 400);
  }

  const base = apiBaseUrl();
  if (!base) {
    return errorResponse("API_UNAVAILABLE", "Newsletter API endpoint is not configured.", 503);
  }

  const targetUrl = `${base.replace(/\/+$/, "")}/api/v1/newsletter/confirm`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), apiTimeoutMs());
  try {
    const upstream = await fetch(targetUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(publicationId ? { email, token, publicationId } : { email, token }),
      signal: controller.signal,
    });
    const text = await upstream.text();
    return new Response(text, {
      status: upstream.status,
      headers: {
        "Content-Type": upstream.headers.get("content-type") ?? "application/json; charset=utf-8",
        "Cache-Control": "no-store, max-age=0",
      },
    });
  } catch {
    return errorResponse(
      "API_UNAVAILABLE",
      "Newsletter confirmation service is temporarily unavailable.",
      503,
    );
  } finally {
    clearTimeout(timer);
  }
}
