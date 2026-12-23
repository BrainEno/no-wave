import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { handleModerationOwnDecisionRequest } from "@no-wave/web-http";
import { apiProxyConfig } from "../lib/runtime.ts";

/** `GET /api/moderation/decisions/:id` — read the subject's own decision notice (ADR 0026). */
export async function loader({ request, params }: LoaderFunctionArgs) {
  return handleModerationOwnDecisionRequest(request, params.id ?? "", apiProxyConfig());
}

export async function action({ request, params }: ActionFunctionArgs) {
  return handleModerationOwnDecisionRequest(request, params.id ?? "", apiProxyConfig());
}
