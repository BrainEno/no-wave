import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { handleRevokeMessageRequest } from "@no-wave/web-http";
import { apiProxyConfig } from "../lib/runtime.ts";

/**
 * `POST /api/inbox/:id/messages/:messageId/revoke` — withdraw one of your own
 * messages (ADR 0070 §6).
 *
 * A resource route with no component: the browser gets the answer and updates
 * the thread it is already showing. The withdrawal needs no
 * `Idempotency-Key` — withdrawing twice is idempotent upstream, which answers
 * with the same withdrawn message both times.
 */
export async function action({ request, params }: ActionFunctionArgs) {
  return handleRevokeMessageRequest(
    request,
    { conversationId: params.id ?? "", messageId: params.messageId ?? "" },
    apiProxyConfig(),
  );
}

/**
 * Every other verb is a read of nothing, and the handler refuses it.
 */
export async function loader({ request, params }: LoaderFunctionArgs) {
  return handleRevokeMessageRequest(
    request,
    { conversationId: params.id ?? "", messageId: params.messageId ?? "" },
    apiProxyConfig(),
  );
}
