import { redirect } from "react-router";
import {
  forwardAuthoringRequest,
  hasUsableSession,
  sessionMarkerFrom,
} from "@no-wave/web-http";
import type {
  NewsletterStudioLoadState,
  NewsletterStudioSnapshotView,
} from "@no-wave/web-ui/src/components/authoring/newsletter-studio-workbench.tsx";
import { PRIVATE_PAGE_HEADERS } from "./http-policy.ts";
import { apiProxyConfig } from "./runtime.ts";

const SAFE_PUBLICATION_ID = /^[A-Za-z0-9._:-]{1,128}$/;

/**
 * Pure server-side loader for `/write/newsletter`.
 *
 * Strictly backed by `GET /api/v1/me/newsletter/studio` via `forwardAuthoringRequest`.
 * Never returns hardcoded demo data.
 */
export async function loadNewsletterStudioState(
  request: Request,
): Promise<NewsletterStudioLoadState> {
  if (!hasUsableSession(sessionMarkerFrom(request))) {
    throw redirect("/sign-in?next=%2Fwrite%2Fnewsletter", {
      headers: PRIVATE_PAGE_HEADERS,
    });
  }

  const url = new URL(request.url);
  const rawPubId = url.searchParams.get("publicationId");
  let upstreamPath = "api/v1/me/newsletter/studio";
  if (rawPubId && rawPubId.trim().length > 0) {
    const trimmed = rawPubId.trim();
    if (!SAFE_PUBLICATION_ID.test(trimmed)) {
      return {
        status: "not_found",
        errorCode: "INVALID_PUBLICATION_ID",
      };
    }
    upstreamPath = `api/v1/me/newsletter/studio?publicationId=${encodeURIComponent(trimmed)}`;
  }

  try {
    const response = await forwardAuthoringRequest(
      request,
      upstreamPath,
      "GET",
      apiProxyConfig(),
    );
    if (response.status === 401) {
      throw redirect("/sign-in?next=%2Fwrite%2Fnewsletter", {
        headers: PRIVATE_PAGE_HEADERS,
      });
    }
    const payload = (await response.json().catch(() => ({}))) as {
      data?: NewsletterStudioSnapshotView;
      error?: { code?: string; message?: string };
    };
    if (response.status === 403) {
      return {
        status: "forbidden",
        errorCode: payload.error?.code ?? "PUBLICATION_FORBIDDEN",
        errorMessage: payload.error?.message,
      };
    }
    if (response.status === 404) {
      return {
        status: "not_found",
        errorCode: payload.error?.code ?? "PUBLICATION_NOT_FOUND",
        errorMessage: payload.error?.message,
      };
    }
    if (!response.ok || !payload.data) {
      return {
        status: "unavailable",
        errorCode: payload.error?.code ?? `HTTP_${response.status}`,
        errorMessage: payload.error?.message,
      };
    }
    return {
      status: "ready",
      snapshot: payload.data,
    };
  } catch (error: unknown) {
    if (error instanceof Response) {
      throw error;
    }
    return {
      status: "unavailable",
      errorCode: "UPSTREAM_UNAVAILABLE",
    };
  }
}
