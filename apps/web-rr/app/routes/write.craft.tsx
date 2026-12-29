import {
  redirect,
  type HeadersFunction,
  type LoaderFunctionArgs,
  type MetaFunction,
} from "react-router";
import { hasUsableSession, sessionMarkerFrom } from "@no-wave/web-http";
import { AuthoringCraftStudio } from "@/components/authoring/authoring-craft-studio.tsx";
import { getAuthoringCraftStudioCopy } from "@/lib/authoring-craft/studio-copy.ts";
import { PRIVATE_PAGE_HEADERS } from "../lib/http-policy.ts";

/**
 * Local-First Literary Authoring Craft Studio (`/write/craft`).
 * Combines narrative storyboard & foreshadowing audit, prose cadence & echo
 * diagnostics, multi-branch snapshot time-machine, and Shunn/CJK journal
 * submission compiler.
 */
export function loader({ request }: LoaderFunctionArgs) {
  if (!hasUsableSession(sessionMarkerFrom(request))) {
    throw redirect("/sign-in?next=%2Fwrite%2Fcraft", {
      headers: PRIVATE_PAGE_HEADERS,
    });
  }
  return null;
}

export const headers: HeadersFunction = () => PRIVATE_PAGE_HEADERS;

export const meta: MetaFunction = () => {
  const copy = getAuthoringCraftStudioCopy("zh-CN");
  return [
    { title: `${copy.heading} · 无浪潮` },
    { name: "robots", content: "noindex, nofollow" },
  ];
};

export default function WriteCraftRoute() {
  return (
    <main
      id="top"
      tabIndex={-1}
      className="nw-w nw-head nw-private-page"
      data-route="write-craft"
    >
      <AuthoringCraftStudio initialLocale="zh-CN" />
    </main>
  );
}
