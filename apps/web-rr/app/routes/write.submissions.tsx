import {
  redirect,
  useLoaderData,
  type HeadersFunction,
  type LoaderFunctionArgs,
  type MetaFunction,
} from "react-router";
import { hasUsableSession, sessionMarkerFrom } from "@no-wave/web-http";
import { SubmissionsDeskWorkbench } from "@/components/authoring/submissions-desk-workbench.tsx";
import { getSubmissionsDeskCopy } from "@/lib/submissions/submissions-copy.ts";
import { PRIVATE_PAGE_HEADERS } from "../lib/http-policy.ts";
import { localeFor } from "../lib/locale.ts";
import { loadSubmissionsDeskState } from "../lib/submissions-desk-loader.ts";

/**
 * Submissions Intake, Blind Peer Review & Serialization Desk (`/write/submissions`).
 *
 * Strictly backed by real persisted backend data via `loadSubmissionsDeskState`.
 */
export async function loader({ request, url }: LoaderFunctionArgs) {
  if (!hasUsableSession(sessionMarkerFrom(request))) {
    throw redirect("/sign-in?next=%2Fwrite%2Fsubmissions", {
      headers: PRIVATE_PAGE_HEADERS,
    });
  }
  const locale: "zh" | "en" = localeFor(url) === "en" ? "en" : "zh";
  const loadState = await loadSubmissionsDeskState(request);
  return { locale, loadState };
}

export const headers: HeadersFunction = () => PRIVATE_PAGE_HEADERS;

export const meta: MetaFunction<typeof loader> = ({ loaderData }) => {
  const copy = getSubmissionsDeskCopy(loaderData?.locale === "en" ? "en" : "zh");
  return [
    { title: `${copy.heading} · ${copy.kicker}` },
    { name: "robots", content: "noindex, nofollow" },
  ];
};

export default function WriteSubmissionsRoute() {
  const { locale, loadState } = useLoaderData<typeof loader>();
  return (
    <main
      id="top"
      tabIndex={-1}
      className="nw-w nw-head nw-private-page"
      data-route="write-submissions"
    >
      <SubmissionsDeskWorkbench locale={locale} loadState={loadState} />
    </main>
  );
}
