import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { handleBlocksRequest } from "@no-wave/web-http";
import { apiProxyConfig } from "../lib/runtime.ts";

/**
 * `GET /api/blocks` — the people you have blocked.
 * `POST /api/blocks` — block somebody (ADR 0070 §2).
 *
 * The block is recorded from the caller's side, so the body names only the
 * person to block. The blocker is the account the cookie belongs to, and the
 * API decides that — not the browser.
 */
export async function loader({ request }: LoaderFunctionArgs) {
  return handleBlocksRequest(request, apiProxyConfig());
}

export async function action({ request }: ActionFunctionArgs) {
  return handleBlocksRequest(request, apiProxyConfig());
}
