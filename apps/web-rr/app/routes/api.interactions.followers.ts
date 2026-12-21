import type { LoaderFunctionArgs } from "react-router";
import { handleMyFollowGraphRequest } from "@no-wave/web-http";
import { apiProxyConfig } from "../lib/runtime.ts";

/**
 * `GET /api/authoring/interactions/followers` — resource route, no component.
 *
 * The accounts that follow **this** one. The other direction of the same
 * graph, and the same rule: the account comes from the session, never from
 * the browser.
 */
export async function loader({ request, url }: LoaderFunctionArgs) {
  return handleMyFollowGraphRequest(
    request,
    {
      relation: "followers",
      locale: url.searchParams.get("locale"),
      limit: url.searchParams.get("limit"),
    },
    apiProxyConfig(),
  );
}
