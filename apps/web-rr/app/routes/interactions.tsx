import { redirect, useLoaderData, type LoaderFunctionArgs } from "react-router";
import type { HeadersFunction, MetaFunction } from "react-router";
import { hasUsableSession, sessionMarkerFrom } from "@no-wave/web-http";
import { InteractionsView } from "@/components/public/interactions-view.tsx";
import { localeFor } from "../lib/locale.ts";
import { PRIVATE_PAGE_HEADERS } from "../lib/http-policy.ts";

/**
 * 我的互动 — `/interactions` and `/en/interactions`.
 *
 * Private, and built the same way as `/feed` and `/messages`: the loader reads
 * the session **marker** (no credential, only "is this still renewable") and
 * chooses between a redirect and the shell. The lists come from
 * `/api/authoring/interactions/*` with the browser's own cookie, which is the
 * only request that can present the access token.
 *
 * `no-store` on the shell matters here as it does on the inbox: every
 * signed-in reader gets byte-identical HTML, and a shared cache that kept it
 * would show one reader another reader's page.
 */
export async function loader({ request, url }: LoaderFunctionArgs) {
  const locale = localeFor(url);
  const base = locale === "zh-CN" ? "/interactions" : `/${locale}/interactions`;
  if (!hasUsableSession(sessionMarkerFrom(request))) {
    throw redirect(`/sign-in?next=${encodeURIComponent(base)}`, { headers: PRIVATE_PAGE_HEADERS });
  }
  return { locale };
}

export const headers: HeadersFunction = () => PRIVATE_PAGE_HEADERS;

export const meta: MetaFunction = () => [
  { title: "我的互动 | 无浪潮" },
  { name: "robots", content: "noindex, nofollow" },
];

export default function InteractionsRoute() {
  const { locale } = useLoaderData<typeof loader>();
  return <InteractionsView locale={locale} />;
}
