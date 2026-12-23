import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { handleModerationOwnReportRequest } from "@no-wave/web-http";
import { apiProxyConfig } from "../lib/runtime.ts";

/** `GET /api/moderation/reports/:id` — read the reporter's own receipt (ADR 0026). */
export async function loader({ request, params }: LoaderFunctionArgs) {
  return handleModerationOwnReportRequest(request, params.id ?? "", apiProxyConfig());
}

export async function action({ request, params }: ActionFunctionArgs) {
  return handleModerationOwnReportRequest(request, params.id ?? "", apiProxyConfig());
}
