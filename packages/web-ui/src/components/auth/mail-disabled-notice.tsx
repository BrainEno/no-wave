import { Link } from "@/lib/framework/link.tsx";
import { MAIL_DISABLED_NOTICE } from "@/lib/mail-copy.ts";
import { mailStateCopy } from "@/lib/mail-capability-copy.ts";
import type { MailNotReadyReason } from "@/lib/mail-capability.ts";
import { getUi } from "@/lib/ui-copy.ts";
import type { Locale } from "@/lib/content.ts";

/**
 * What the mail-dependent pages show instead of a form that cannot work.
 *
 * No hooks and no state, so it renders on the server and the copy is in the
 * HTML for a visitor who arrived from a link in an old mail. It is also imported
 * by interactive components (`AccountPanel`), which is why it only imports copy
 * — never anything that reads `process.env`.
 *
 * The two links are not decoration. A visitor who needs their password back has
 * been sent here by something, and "no" without a next step is the least useful
 * answer a page can give.
 *
 * **Three states, one component.** There used to be one — "mail is off" — and
 * now there are three: off, on but with no transport chosen, and on with a
 * transport that is not configured. The last two are the deployment's problem,
 * not the visitor's, and saying so is the whole point: a visitor must never be
 * told "check your mailbox" by a site that cannot send.
 */
export function MailDisabledNotice({
  locale = "zh-CN",
  reason = "MAIL_DISABLED",
}: {
  locale?: Locale;
  reason?: MailNotReadyReason;
}) {
  const en = locale === "en";
  const backToDesk = getUi(locale).account.unavailable.backToDesk;
  // The "off" wording is the historical one and is kept verbatim in
  // `mail-copy.ts`; the two new reasons have their own.
  const copy = reason === "MAIL_DISABLED"
    ? {
      title: MAIL_DISABLED_NOTICE.title,
      titleEn: MAIL_DISABLED_NOTICE.titleEn,
      body: MAIL_DISABLED_NOTICE.body,
      bodyEn: MAIL_DISABLED_NOTICE.bodyEn,
    }
    : mailStateCopy(reason);
  return (
    <section className="nw-auth-panel" aria-labelledby="nw-mail-off">
      <h1 id="nw-mail-off">
        <span className="nw-zh">{copy.title}</span> <i>{copy.titleEn}</i>
      </h1>
      <p className="nw-ep nw-mt-24">
        {en ? copy.bodyEn : copy.body}
      </p>
      <div className="nw-auth-switch">
        <Link className="nw-btn nw-pri" href="/sign-in">{en ? MAIL_DISABLED_NOTICE.actionEn : MAIL_DISABLED_NOTICE.action}</Link>
        <Link className="nw-btn" href="/write">{backToDesk}</Link>
      </div>
    </section>
  );
}
