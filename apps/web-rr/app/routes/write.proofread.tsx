import {
  redirect,
  type HeadersFunction,
  type LoaderFunctionArgs,
  type MetaFunction,
} from "react-router";
import { hasUsableSession, sessionMarkerFrom } from "@no-wave/web-http";
import { EditorialProofreadWorkbench } from "@/components/authoring/editorial-proofread-workbench.tsx";
import { getEditorialWorkbenchCopy } from "@/lib/editorial/editorial-copy.ts";
import { PRIVATE_PAGE_HEADERS } from "../lib/http-policy.ts";

/**
 * Literary Revision Diff, Style Linter & Margin Proofreading Studio (`/write/proofread`).
 */
export function loader({ request }: LoaderFunctionArgs) {
  if (!hasUsableSession(sessionMarkerFrom(request))) {
    throw redirect("/sign-in?next=%2Fwrite%2Fproofread", {
      headers: PRIVATE_PAGE_HEADERS,
    });
  }
  return null;
}

export const headers: HeadersFunction = () => PRIVATE_PAGE_HEADERS;

export const meta: MetaFunction = () => {
  const copy = getEditorialWorkbenchCopy("zh-CN");
  return [
    { title: `${copy.heading} · 无浪潮` },
    { name: "robots", content: "noindex, nofollow" },
  ];
};

export default function WriteProofreadRoute() {
  return (
    <main
      id="top"
      tabIndex={-1}
      className="nw-w nw-head nw-private-page"
      data-route="write-proofread"
    >
      <EditorialProofreadWorkbench locale="zh-CN" />
    </main>
  );
}
