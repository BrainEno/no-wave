import {
  redirect,
  useLoaderData,
  type HeadersFunction,
  type LoaderFunctionArgs,
  type MetaFunction,
} from "react-router";
import { hasUsableSession, sessionMarkerFrom } from "@no-wave/web-http";
import { NewsletterStudioWorkbench } from "@/components/authoring/newsletter-studio-workbench.tsx";
import { getNewsletterStudioCopy } from "@/lib/newsletter/newsletter-copy.ts";
import { PRIVATE_PAGE_HEADERS } from "../lib/http-policy.ts";
import { localeFor } from "../lib/locale.ts";
import { loadNewsletterStudioState } from "../lib/newsletter-studio-loader.ts";

/**
 * Newsletter Digest, Subscriber Analytics & Editorial Calendar Studio (`/write/newsletter`).
 *
 * Strictly backed by real authenticated backend persistence (`GET /api/v1/me/newsletter/studio`).
 * Contains ZERO hardcoded demo drafts, subscribers, stats, or calendar events.
 */
export async function loader({ request, url }: LoaderFunctionArgs) {
  if (!hasUsableSession(sessionMarkerFrom(request))) {
    throw redirect("/sign-in?next=%2Fwrite%2Fnewsletter", {
      headers: PRIVATE_PAGE_HEADERS,
    });
  }
  const locale: "zh" | "en" = localeFor(url) === "en" ? "en" : "zh";
  const loadState = await loadNewsletterStudioState(request);
  return { locale, loadState };
}

export const headers: HeadersFunction = () => PRIVATE_PAGE_HEADERS;

export const meta: MetaFunction<typeof loader> = ({ loaderData }) => {
  const copy = getNewsletterStudioCopy(loaderData?.locale === "en" ? "en" : "zh");
  return [
    { title: `${copy.heading} · ${copy.kicker}` },
    { name: "robots", content: "noindex, nofollow" },
  ];
};

export default function WriteNewsletterRoute() {
  const { locale, loadState } = useLoaderData<typeof loader>();
  return (
    <main
      id="top"
      tabIndex={-1}
      className="nw-w nw-head nw-private-page"
      data-route="write-newsletter"
    >
      <NewsletterStudioWorkbench locale={locale} loadState={loadState} />
    </main>
  );
}
