import {
  redirect,
  type HeadersFunction,
  type LinksFunction,
  type LoaderFunctionArgs,
  type MetaFunction,
} from "react-router";
import { AdminGovernanceConsole } from "@/components/governance/admin-governance-console.tsx";
import governanceStyles from "../../../../packages/web-ui/src/components/governance/governance.css?url";
import {
  SESSION_MARKER_COOKIE,
  hasUsableSession,
  sessionMarkerFrom,
} from "@no-wave/web-http";
import { PRIVATE_PAGE_HEADERS } from "../lib/http-policy.ts";

export const links: LinksFunction = () => [
  { rel: "stylesheet", href: governanceStyles },
];

const PRIVATE_HEADERS = PRIVATE_PAGE_HEADERS;

export async function loader({ request }: LoaderFunctionArgs) {
  if (!hasUsableSession(sessionMarkerFrom(request))) {
    throw redirect("/sign-in?next=%2Fadmin%2Fgovernance", {
      headers: PRIVATE_HEADERS,
    });
  }
  return {};
}

export const headers: HeadersFunction = () => PRIVATE_HEADERS;

export const meta: MetaFunction = () => [
  { title: "平台治理中枢 | 无浪潮" },
  { name: "robots", content: "noindex, nofollow" },
];

export default function AdminGovernanceRoute() {
  return (
    <main
      id="top"
      tabIndex={-1}
      className="nw-w nw-head nw-private-page"
      data-route="admin-governance"
    >
      <AdminGovernanceConsole />
    </main>
  );
}

export { SESSION_MARKER_COOKIE };
