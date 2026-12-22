import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { handleAdminModerationAppealResolveRequest } from "@no-wave/web-http";
import { apiProxyConfig } from "../lib/runtime.ts";

/** `POST /api/admin/moderation/appeals/:id/resolutions` — resolve an appeal independently (ADR 0026). */
export async function loader({ request, params }: LoaderFunctionArgs) {
  return handleAdminModerationAppealResolveRequest(request, params.id ?? "", apiProxyConfig());
}

export async function action({ request, params }: ActionFunctionArgs) {
  return handleAdminModerationAppealResolveRequest(request, params.id ?? "", apiProxyConfig());
}
