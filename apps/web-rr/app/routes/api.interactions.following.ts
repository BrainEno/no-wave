import type { LoaderFunctionArgs } from "react-router";
import { handleMyFollowGraphRequest } from "@no-wave/web-http";
import { apiProxyConfig } from "../lib/runtime.ts";

/**
 * `GET /api/authoring/interactions/following` — resource route, no component.
 *
 * The accounts **this** account follows. The API derives the account from the
 * bearer token, so the browser never names it: there is no id in this path
 * and no query parameter that could become one.
 *
 * It lives under `/api/authoring/` because the access cookie is scoped to
 * that prefix — a private read outside it would arrive without a credential
 * and look like a signed-out reader.
 */
export async function loader({ request, url }: LoaderFunctionArgs) {
  return handleMyFollowGraphRequest(
    request,
    {
      relation: "following",
      locale: url.searchParams.get("locale"),
      limit: url.searchParams.get("limit"),
    },
    apiProxyConfig(),
  );
}
