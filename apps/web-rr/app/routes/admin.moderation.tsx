import { redirect, type HeadersFunction, type LinksFunction, type LoaderFunctionArgs, type MetaFunction } from "react-router";
import { AdminModerationQueue } from "@/components/moderation/admin-moderation-queue.tsx";
import moderationStyles from "../../../../packages/web-ui/src/components/moderation/moderation.css?url";
import { SESSION_MARKER_COOKIE, hasUsableSession, sessionMarkerFrom } from "@no-wave/web-http";
import { PRIVATE_PAGE_HEADERS } from "../lib/http-policy.ts";

export const links: LinksFunction = () => [{ rel: "stylesheet", href: moderationStyles }];

const PRIVATE_HEADERS = PRIVATE_PAGE_HEADERS;

export async function loader({ request }: LoaderFunctionArgs) {
  if (!hasUsableSession(sessionMarkerFrom(request))) {
    throw redirect("/sign-in?next=%2Fadmin%2Fmoderation", {
      headers: PRIVATE_HEADERS,
    });
  }
  return {};
}

export const headers: HeadersFunction = () => PRIVATE_HEADERS;

export const meta: MetaFunction = () => [
  { title: "内容治理复核 | 无浪潮" },
  { name: "robots", content: "noindex, nofollow" },
];

export default function AdminModerationRoute() {
  return (
    <main id="top" tabIndex={-1} className="nw-w nw-head" data-route="admin-moderation">
      <AdminModerationQueue />
    </main>
  );
}

export { SESSION_MARKER_COOKIE };
