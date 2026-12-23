import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { handleAdminModerationCasesRequest } from "@no-wave/web-http";
import { apiProxyConfig } from "../lib/runtime.ts";

/** `GET /api/admin/moderation/cases` — administrator moderation queue (ADR 0026). */
export async function loader({ request }: LoaderFunctionArgs) {
  return handleAdminModerationCasesRequest(request, apiProxyConfig());
}

export async function action({ request }: ActionFunctionArgs) {
  return handleAdminModerationCasesRequest(request, apiProxyConfig());
}
