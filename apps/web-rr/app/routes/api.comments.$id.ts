import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { handleCommentDeleteRequest, handleCommentUpdateRequest } from "@no-wave/web-http";
import { apiProxyConfig } from "../lib/runtime.ts";

/**
 * `PATCH`/`DELETE /api/comments/:id` — resource route, no component.
 *
 * The endpoint `ArticleComments` calls when its author corrects a comment
 * (ADR 0031), and the endpoint the interactions page calls when its author
 * withdraws one (ADR 0072). It is a separate address from the thread's
 * `/api/articles/:slug/comments` on purpose: a comment is addressed by id, and
 * a handler that accepted both shapes would have to guess which of two routes
 * a request is aiming at from its path.
 *
 * The two verbs are two handlers, not one with a branch: a correction carries
 * a body and a withdrawal does not, and the body limit and the body check
 * belong to exactly one of them.
 *
 * The implementation is the shared `@no-wave/web-http` handler: id/locale
 * validation, the exact-Origin check, the bounded body and cookie-attached
 * forwarding exist once, and the API still decides who may edit and who may
 * withdraw.
 */
function comment(request: Request, url: URL, id: string | undefined) {
  const params = { id: id ?? "", locale: url.searchParams.get("locale") };
  if (request.method === "DELETE") {
    return handleCommentDeleteRequest(request, params, apiProxyConfig());
  }
  return handleCommentUpdateRequest(request, params, apiProxyConfig());
}

export async function loader({ request, params, url }: LoaderFunctionArgs) {
  return comment(request, url, params.id);
}

export async function action({ request, params, url }: ActionFunctionArgs) {
  return comment(request, url, params.id);
}
