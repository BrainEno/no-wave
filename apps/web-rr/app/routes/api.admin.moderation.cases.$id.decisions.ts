import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { handleAdminModerationDecisionCreateRequest } from "@no-wave/web-http";
import { apiProxyConfig } from "../lib/runtime.ts";

/** `POST /api/admin/moderation/cases/:id/decisions` — record a moderation decision (ADR 0026). */
export async function loader({ request, params }: LoaderFunctionArgs) {
  return handleAdminModerationDecisionCreateRequest(request, params.id ?? "", apiProxyConfig());
}

export async function action({ request, params }: ActionFunctionArgs) {
  return handleAdminModerationDecisionCreateRequest(request, params.id ?? "", apiProxyConfig());
}
