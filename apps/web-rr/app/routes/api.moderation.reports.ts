import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { handleModerationReportCreateRequest } from "@no-wave/web-http";
import { apiProxyConfig } from "../lib/runtime.ts";

/** `POST /api/moderation/reports` — file a moderation report (ADR 0026). */
export async function loader({ request }: LoaderFunctionArgs) {
  return handleModerationReportCreateRequest(request, apiProxyConfig());
}

export async function action({ request }: ActionFunctionArgs) {
  return handleModerationReportCreateRequest(request, apiProxyConfig());
}
