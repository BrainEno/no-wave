import { useLoaderData } from "react-router";
import type { HeadersFunction, LoaderFunctionArgs, MetaFunction } from "react-router";
// Unmodified shared components: they import the navigation seam, which this
// app answers from `app/framework/link.tsx`.
import { ForgotPasswordForm } from "@/components/auth/forgot-password-form.tsx";
import { MailDisabledNotice } from "@/components/auth/mail-disabled-notice.tsx";
import { mailCapability } from "../lib/runtime.ts";
import { localeFor } from "../lib/locale.ts";
import { titleWithSite } from "../lib/meta.ts";
import { PRIVATE_PAGE_HEADERS } from "../lib/http-policy.ts";
import { mailBlockReason } from "@no-wave/web-ui/src/lib/mail-capability.ts";

/**
 * Ask for a recovery link.
 *
 * The capability is read in the loader, per request, for two reasons: it is
 * an operator's decision and must be changeable without a rebuild, and a form
 * that collects an address in order to send nothing is worse than a page that
 * says so.
 *
 * What the loader asks for is not the old boolean but the **capability**: not
 * "did the operator switch mail on?" but "would a letter actually be sent?".
 * The two differ in exactly the state that used to produce the worst
 * experience — mail on, a transport chosen, its configuration incomplete — where
 * the API accepts the request and no letter ever arrives. The page now says
 * that instead of offering a form it cannot honour.
 *
 * Mail is read per request, and every render here is per request by default,
 * which is why that trap has no framework-shaped fix to copy.
 */
export async function loader({ url, request }: LoaderFunctionArgs) {
  const capability = await mailCapability(request.signal);
  return { capability, reason: mailBlockReason(capability), locale: localeFor(url) };
}

/**
 * Private: a page reached while trying to prove ownership of an account must
 * never be held by a shared cache, and it must never be indexed.
 */
export const headers: HeadersFunction = () => PRIVATE_PAGE_HEADERS;

export const meta: MetaFunction = () => [
  { title: titleWithSite("找回密码") },
  { name: "robots", content: "noindex, nofollow" },
];

export default function ForgotPasswordRoute() {
  const { reason, locale } = useLoaderData<typeof loader>();
  return (
    <main id="top" tabIndex={-1} className="nw-w nw-head nw-auth-page" data-route="forgot-password">
      {reason ? <MailDisabledNotice locale={locale} reason={reason} /> : <ForgotPasswordForm locale={locale} />}
    </main>
  );
}
