import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { handleDeactivationRequest } from "@no-wave/web-http";
import { apiProxyConfig } from "../lib/runtime.ts";

/**
 * `POST /api/me/deactivation` — switch the signed-in account off (ADR 0070 §7).
 *
 * The upstream ends every session of the account in the same operation, so the
 * browser is signed out everywhere. Nothing is deleted: the messages, the
 * conversations and the other people's records stay exactly where they are.
 *
 * Switching the account back on is a different route, on purpose: it needs
 * the password, and the password is the only proof left once the sessions are
 * gone.
 */
export async function action({ request }: ActionFunctionArgs) {
  return handleDeactivationRequest(request, apiProxyConfig());
}

export async function loader({ request }: LoaderFunctionArgs) {
  return handleDeactivationRequest(request, apiProxyConfig());
}
