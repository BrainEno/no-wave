import { useLoaderData } from "react-router";
import type { HeadersFunction, LoaderFunctionArgs, MetaFunction } from "react-router";
import { ResetPasswordForm } from "@/components/auth/reset-password-form.tsx";
import { MailDisabledNotice } from "@/components/auth/mail-disabled-notice.tsx";
import { mailCapability } from "../lib/runtime.ts";
import { localeFor } from "../lib/locale.ts";
import { titleWithSite } from "../lib/meta.ts";
import { PRIVATE_PAGE_HEADERS } from "../lib/http-policy.ts";
import { mailBlockReason } from "@no-wave/web-ui/src/lib/mail-capability.ts";

/**
 * Where a recovery link lands.
 *
 * The token arrives in the query string because that is what a mail can carry,
 * and it leaves in a **request body**: paths are logged by proxies, CDNs and
 * browsers, and a reset link in an access log is a reset link anyone can use.
 * Reading it server-side also means the client component never has to subscribe
 * to the URL itself.
 *
 * An absent token is *not* an error the loader throws: the shared component
 * already renders "链接不完整" for it, and that wording is the same in both
 * applications.
 *
 * The capability is read here for the same reason as on the recovery page: a
 * reset link can only have arrived by mail, so a deployment that cannot send
 * a letter has no token to redeem and the form would only ever answer "invalid
 * link". The notice names which of the two it is — off, or on but not
 * configured — so the visitor is not told "this site has no mail" when the
 * truth is "this site has not finished setting it up".
 */
export async function loader({ url, request }: LoaderFunctionArgs) {
  const token = url.searchParams.get("token")?.trim() ?? "";
  const capability = await mailCapability(request.signal);
  return { token, reason: mailBlockReason(capability), locale: localeFor(url) };
}

/**
 * Private, and for a stronger reason than the other two: the URL *is* the
 * credential until the token is spent. A shared cache that stored this page
 * would store a working password reset.
 */
export const headers: HeadersFunction = () => PRIVATE_PAGE_HEADERS;

export const meta: MetaFunction = () => [
  { title: titleWithSite("设置新密码") },
  { name: "robots", content: "noindex, nofollow" },
];

export default function ResetPasswordRoute() {
  const { token, reason, locale } = useLoaderData<typeof loader>();
  return (
    <main id="top" tabIndex={-1} className="nw-w nw-head nw-auth-page" data-route="reset-password">
      {reason ? <MailDisabledNotice locale={locale} reason={reason} /> : <ResetPasswordForm token={token} locale={locale} />}
    </main>
  );
}
