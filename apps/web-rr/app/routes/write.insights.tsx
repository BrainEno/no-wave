import {
  redirect,
  type HeadersFunction,
  type LoaderFunctionArgs,
  type MetaFunction,
} from "react-router";
import { hasUsableSession, sessionMarkerFrom } from "@no-wave/web-http";
import { CreatorInsightsWorkbench } from "@/components/authoring/creator-insights-workbench.tsx";
import { CREATOR_STUDIO_COPY } from "@/lib/creator/creator-studio-copy.ts";
import { PRIVATE_PAGE_HEADERS } from "../lib/http-policy.ts";

/**
 * Creator Insights & Editorial Preflight Studio (`/write/insights`).
 *
 * Private and unindexed; the loader checks the session marker to choose the
 * shell while all authoring data is independently owner-checked by the API.
 */
export function loader({ request }: LoaderFunctionArgs) {
  if (!hasUsableSession(sessionMarkerFrom(request))) {
    throw redirect("/sign-in?next=%2Fwrite%2Finsights", {
      headers: PRIVATE_PAGE_HEADERS,
    });
  }
  return null;
}

export const headers: HeadersFunction = () => PRIVATE_PAGE_HEADERS;

export const meta: MetaFunction = () => [
  { title: CREATOR_STUDIO_COPY.pageTitle },
  { name: "robots", content: "noindex, nofollow" },
];

export default function WriteInsightsRoute() {
  return (
    <main
      id="top"
      tabIndex={-1}
      className="nw-w nw-head nw-private-page"
      data-route="write-insights"
    >
      <CreatorInsightsWorkbench />
    </main>
  );
}
