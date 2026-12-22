import { redirect, useLoaderData, type LoaderFunctionArgs } from "react-router";
import type { HeadersFunction, MetaFunction } from "react-router";
import { AccountPanel } from "@/components/auth/account-panel.tsx";
import { SESSION_MARKER_COOKIE, hasUsableSession, sessionMarkerFrom } from "@no-wave/web-http";
import { mailCapability } from "../lib/runtime.ts";
import { mailBlockReason } from "@no-wave/web-ui/src/lib/mail-capability.ts";
import { localeFor } from "../lib/locale.ts";
import { PRIVATE_PAGE_HEADERS } from "../lib/http-policy.ts";

/**
 * Private route.
 *
 * The token cookies are scoped below `/`, so this loader cannot read them and
 * must not try. What it *can* read is the session marker: a non-secret cookie
 * scoped to `/` whose value is the moment the session can no longer be renewed.
 * It is readable by page JavaScript (the top bar needs it) but carries no
 * credential and grants nothing — it decides only between "redirect to sign-in"
 * and "render the shell" (ADR 0025).
 *
 * The account itself is resolved by `AccountPanel` from
 * `/api/authoring/session`, which is the request that can present the access
 * token to the API. Everything the visitor sees therefore comes from a response
 * the API verified, and nothing here has to trust the browser.
 */
/** Private: no shared cache may keep a copy, and the page is never indexed. */
const PRIVATE_HEADERS = PRIVATE_PAGE_HEADERS;

export async function loader({ request, url }: LoaderFunctionArgs) {
  // The redirect is decided by a cookie, so it is per-visitor too: a shared
  // cache that held it would send a signed-in reader to the sign-in page. That
  // is why the headers travel with the redirect and not only with the page.
  if (!hasUsableSession(sessionMarkerFrom(request))) {
    throw redirect("/sign-in?next=%2Faccount", { headers: PRIVATE_HEADERS });
  }
  // The panel needs both: the switch (does the mail-dependent interface exist
  // at all?) and the reason (is this site off, or is its delivery service
  // simply not configured?). The capability answers the second, and the first
  // falls out of it.
  const capability = await mailCapability(request.signal);
  const reason = mailBlockReason(capability);
  return { mailEnabled: reason === null, mailReason: reason, locale: localeFor(url) };
}

export const headers: HeadersFunction = () => PRIVATE_HEADERS;

export const meta: MetaFunction = () => [
  { title: "我的账户 | 无浪潮" },
  { name: "robots", content: "noindex, nofollow" },
];

export default function AccountRoute() {
  const { mailEnabled, mailReason, locale } = useLoaderData<typeof loader>();
  return (
    <main id="top" tabIndex={-1} className="nw-w nw-head nw-private-page" data-route="account">
      <AccountPanel mailEnabled={mailEnabled} mailReason={mailReason} locale={locale} />
    </main>
  );
}

/** Re-exported so tests can name the marker without importing the package. */
export { SESSION_MARKER_COOKIE };
