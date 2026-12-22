import type { LoaderFunctionArgs } from "react-router";
import { handleMailCapabilityRequest } from "@no-wave/web-http";
import { apiProxyConfig } from "../lib/runtime.ts";

/**
 * `GET /api/mail` — resource route, no component.
 *
 * A read of a fact about the deployment: the switch, the chosen transport and
 * whether a letter would actually be sent. The browser needs it before a
 * visitor has an account, so it cannot depend on a session.
 *
 * No Origin check, because it is a read that carries nothing about the
 * caller — the same reasoning as the public article routes.
 */
export async function loader({ request }: LoaderFunctionArgs) {
  return handleMailCapabilityRequest(request, apiProxyConfig());
}
