import { useLoaderData } from "react-router";
import type { HeadersFunction, LoaderFunctionArgs, MetaFunction } from "react-router";
import { VerifyEmailPanel } from "@/components/auth/verify-email-panel.tsx";
import { MailDisabledNotice } from "@/components/auth/mail-disabled-notice.tsx";
import { mailCapability } from "../lib/runtime.ts";
import { localeFor } from "../lib/locale.ts";
import { titleWithSite } from "../lib/meta.ts";
import { PRIVATE_PAGE_HEADERS } from "../lib/http-policy.ts";
import { mailBlockReason } from "@no-wave/web-ui/src/lib/mail-capability.ts";

/**
 * Where a verification link lands.
 *
 * Same shape as the reset page, for the same reason: the token comes out of
 * the query string and goes back in a request body. Verification is a stamp, not
 * a gate (ADR 0014), so nothing on this page promises the visitor anything their
 * account could not already do.
 *
 * The panel spends the token on arrival rather than on a button press; that is
 * the shared component's behaviour and it is unchanged here.
 *
 * The capability decides whether the panel or the notice is shown, and the
 * notice says which of the two reasons applies.
 */
export async function loader({ url, request }: LoaderFunctionArgs) {
  const token = url.searchParams.get("token")?.trim() ?? "";
  const capability = await mailCapability(request.signal);
  return { token, reason: mailBlockReason(capability), locale: localeFor(url) };
}

/** Private: the URL carries a single-use token until it is spent. */
export const headers: HeadersFunction = () => PRIVATE_PAGE_HEADERS;

export const meta: MetaFunction = () => [
  { title: titleWithSite("验证邮箱") },
  { name: "robots", content: "noindex, nofollow" },
];

export default function VerifyEmailRoute() {
  const { token, reason, locale } = useLoaderData<typeof loader>();
  return (
    <main id="top" tabIndex={-1} className="nw-w nw-head nw-auth-page" data-route="verify-email">
      {reason ? <MailDisabledNotice locale={locale} reason={reason} /> : <VerifyEmailPanel token={token} locale={locale} />}
    </main>
  );
}
