import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { handleBlockRequest } from "@no-wave/web-http";
import { apiProxyConfig } from "../lib/runtime.ts";

/**
 * `DELETE /api/blocks/:userId` — lift a block (ADR 0070 §2).
 *
 * Lifting a block restores both sides at once: the record was never destroyed,
 * so there is nothing to rebuild.
 */
export async function action({ request, params }: ActionFunctionArgs) {
  return handleBlockRequest(request, { userId: params.userId ?? "" }, apiProxyConfig());
}

export async function loader({ request, params }: LoaderFunctionArgs) {
  return handleBlockRequest(request, { userId: params.userId ?? "" }, apiProxyConfig());
}
