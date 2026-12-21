import type { LoaderFunctionArgs } from "react-router";
import { handleMyCommentsRequest } from "@no-wave/web-http";
import { apiProxyConfig } from "../lib/runtime.ts";

/**
 * `GET /api/authoring/interactions/comments` — resource route, no component.
 *
 * The comments **this** account wrote, newest first. The cursor is the
 * browser's to carry: it is produced by the API and only the API can read it,
 * so this route forwards it unchanged and validates its shape on the way in.
 *
 * Under `/api/authoring/` because the access cookie is scoped to that
 * prefix — a private read outside it would arrive without a credential.
 */
export async function loader({ request, url }: LoaderFunctionArgs) {
  return handleMyCommentsRequest(
    request,
    {
      locale: url.searchParams.get("locale"),
      limit: url.searchParams.get("limit"),
      cursor: url.searchParams.get("cursor"),
    },
    apiProxyConfig(),
  );
}
