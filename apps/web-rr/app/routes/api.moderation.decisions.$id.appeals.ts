import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { handleModerationAppealCreateRequest } from "@no-wave/web-http";
import { apiProxyConfig } from "../lib/runtime.ts";

/** `POST /api/moderation/decisions/:id/appeals` — submit a subject appeal (ADR 0026). */
export async function loader({ request, params }: LoaderFunctionArgs) {
  return handleModerationAppealCreateRequest(request, params.id ?? "", apiProxyConfig());
}

export async function action({ request, params }: ActionFunctionArgs) {
  return handleModerationAppealCreateRequest(request, params.id ?? "", apiProxyConfig());
}
