import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { handleAdminModerationCaseDetailRequest } from "@no-wave/web-http";
import { apiProxyConfig } from "../lib/runtime.ts";

/** `GET /api/admin/moderation/cases/:id` — inspect one moderation case (ADR 0026). */
export async function loader({ request, params }: LoaderFunctionArgs) {
  return handleAdminModerationCaseDetailRequest(request, params.id ?? "", apiProxyConfig());
}

export async function action({ request, params }: ActionFunctionArgs) {
  return handleAdminModerationCaseDetailRequest(request, params.id ?? "", apiProxyConfig());
}
