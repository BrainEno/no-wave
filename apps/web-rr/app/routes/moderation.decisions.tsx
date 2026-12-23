import { redirect, useLoaderData, type HeadersFunction, type LinksFunction, type LoaderFunctionArgs, type MetaFunction } from "react-router";
import { ModerationDecisionsPanel } from "@/components/moderation/moderation-decisions-panel.tsx";
import moderationStyles from "../../../../packages/web-ui/src/components/moderation/moderation.css?url";
import { SESSION_MARKER_COOKIE, hasUsableSession, sessionMarkerFrom } from "@no-wave/web-http";
import { PRIVATE_PAGE_HEADERS } from "../lib/http-policy.ts";

export const links: LinksFunction = () => [{ rel: "stylesheet", href: moderationStyles }];

const PRIVATE_HEADERS = PRIVATE_PAGE_HEADERS;

export async function loader({ request }: LoaderFunctionArgs) {
  if (!hasUsableSession(sessionMarkerFrom(request))) {
    throw redirect("/sign-in?next=%2Fmoderation%2Fdecisions", {
      headers: PRIVATE_HEADERS,
    });
  }
  const url = new URL(request.url);
  const initialDecisionId = url.searchParams.get("decisionId")?.trim() ?? "";
  return { initialDecisionId };
}

export const headers: HeadersFunction = () => PRIVATE_HEADERS;

export const meta: MetaFunction = () => [
  { title: "处理决定与申诉 | 无浪潮" },
  { name: "robots", content: "noindex, nofollow" },
];

export default function ModerationDecisionsRoute() {
  const { initialDecisionId } = useLoaderData<typeof loader>();
  return (
    <main id="top" tabIndex={-1} className="nw-w nw-head" data-route="moderation-decisions">
      <ModerationDecisionsPanel initialDecisionId={initialDecisionId} />
    </main>
  );
}

export { SESSION_MARKER_COOKIE };
