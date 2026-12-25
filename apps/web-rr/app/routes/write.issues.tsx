import {
  redirect,
  type HeadersFunction,
  type LoaderFunctionArgs,
  type MetaFunction,
} from "react-router";
import { hasUsableSession, sessionMarkerFrom } from "@no-wave/web-http";
import { IssueCuratorWorkbench } from "@/components/authoring/issue-curator-workbench.tsx";
import { getPublishingStudioCopy } from "@/lib/publishing/publishing-copy.ts";
import { PRIVATE_PAGE_HEADERS } from "../lib/http-policy.ts";

/**
 * Literary Issue & Anthology Curation, EPUB 3.3 & Print Monograph Studio (`/write/issues`).
 */
export function loader({ request }: LoaderFunctionArgs) {
  if (!hasUsableSession(sessionMarkerFrom(request))) {
    throw redirect("/sign-in?next=%2Fwrite%2Fissues", {
      headers: PRIVATE_PAGE_HEADERS,
    });
  }
  return null;
}

export const headers: HeadersFunction = () => PRIVATE_PAGE_HEADERS;

export const meta: MetaFunction = () => {
  const copy = getPublishingStudioCopy("zh-CN");
  return [
    { title: `${copy.heading} · 无浪潮` },
    { name: "robots", content: "noindex, nofollow" },
  ];
};

export default function WriteIssuesRoute() {
  return (
    <main
      id="top"
      tabIndex={-1}
      className="nw-w nw-head nw-private-page"
      data-route="write-issues"
    >
      <IssueCuratorWorkbench locale="zh-CN" />
    </main>
  );
}
