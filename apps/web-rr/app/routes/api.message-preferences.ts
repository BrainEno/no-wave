import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { handleMessagePreferencesRequest } from "@no-wave/web-http";
import { apiProxyConfig } from "../lib/runtime.ts";

/**
 * `GET /api/message-preferences` — your effective receiving preference.
 * `PUT /api/message-preferences` — set it (ADR 0070 §3).
 *
 * The `conversationId` query parameter narrows the answer to one conversation;
 * without it the answer is the global preference. The API decides which row
 * wins, so the browser never has to know which rows exist.
 */
export async function loader({ request, url }: LoaderFunctionArgs) {
  return handleMessagePreferencesRequest(request, url, apiProxyConfig());
}

export async function action({ request, url }: ActionFunctionArgs) {
  return handleMessagePreferencesRequest(request, url, apiProxyConfig());
}
