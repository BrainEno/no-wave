/**
 * What a visitor is told about each account-mail state.
 *
 * Its own module, for the same reason as `mail-copy.ts`: this copy is read by
 * client components, and it must not drag in anything that reads `process`.
 *
 * There are three states a visitor can meet, and they are **not** the same
 * thing:
 *
 *   - **Off.** The site has not enabled account mail. Nothing is wrong with
 *     the visitor's account, and saying so is part of the message.
 *   - **Not ready.** Mail is switched on but the chosen transport is not
 *     configured. The site is misconfigured, the visitor is not, and the
 *     honest thing to say is that a letter cannot be sent right now — not
 *     "check your mailbox", which would be a promise the deployment cannot
 *     keep.
 *   - **Ready.** A letter would be sent. The forms appear.
 *
 * The wording is deliberately calm in every case: an address that is not
 * verified loses nothing (ADR 0014), and a site that cannot mail today is not
 * a site whose accounts are broken.
 */
import type { Locale } from "./content.ts";
import type { MailNotReadyReason } from "./mail-capability.ts";

/** One state's wording, in both languages this interface ships. */
export type MailStateCopy = {
  /** The headline. */
  title: string;
  titleEn: string;
  /** The explanation. */
  body: string;
  bodyEn: string;
};

/** The copy for each reason a letter would not be sent. */
export const MAIL_STATE_COPY: Readonly<Record<MailNotReadyReason, MailStateCopy>> = Object.freeze({
  MAIL_DISABLED: {
    title: "未启用邮件功能",
    titleEn: "Mail is off",
    body: "这个站点没有启用邮件功能，因此无法发送找回密码或验证邮箱的链接。账号本身不受影响：未验证邮箱也可以登录、写作和发布。",
    bodyEn: "This site has not enabled account mail, so it cannot send password-reset or verification links. Your account is unaffected: an unverified address can sign in, write and publish.",
  },
  MAIL_PROVIDER_UNSET: {
    title: "邮件发送尚未配置",
    titleEn: "Mail sending is not configured",
    body: "这个站点启用了邮件功能，但还没有选定发送服务，因此找回密码和验证邮箱的链接暂时发不出去。账号本身不受影响：未验证邮箱也可以登录、写作和发布。",
    bodyEn: "This site has enabled account mail but has not chosen a delivery service yet, so password-reset and verification links cannot go out for now. Your account is unaffected: an unverified address can sign in, write and publish.",
  },
  MAIL_PROVIDER_INCOMPLETE: {
    title: "邮件发送尚未配置完成",
    titleEn: "Mail sending is not fully configured",
    body: "这个站点启用了邮件功能，但发送服务的配置还不完整，因此找回密码和验证邮箱的链接暂时发不出去。账号本身不受影响：未验证邮箱也可以登录、写作和发布。",
    bodyEn: "This site has enabled account mail but the delivery service is not fully configured, so password-reset and verification links cannot go out for now. Your account is unaffected: an unverified address can sign in, write and publish.",
  },
});

/**
 * The wording for a reason.
 *
 * `MAIL_DISABLED` is the fallback: an answer the interface does not
 * understand must not read as a different (and possibly wrong) fact, and
 * "this site cannot mail" is the safe reading of every unknown state.
 */
export function mailStateCopy(reason: MailNotReadyReason | null | undefined): MailStateCopy {
  return MAIL_STATE_COPY[reason ?? "MAIL_DISABLED"] ?? MAIL_STATE_COPY.MAIL_DISABLED;
}

/**
 * The error the recovery form shows when the API refuses because mail is off.
 *
 * The two switches are read by two processes and can disagree while somebody
 * is editing an env file: the page thinks mail is on and offers the form, the
 * API knows better and refuses. The API's own message is in English, so the
 * form answers in the visitor's language instead of echoing it.
 */
export const MAIL_DISABLED_FORM_ERROR = "这个站点没有启用邮件功能，无法发送找回密码的链接。";

/**
 * The error the recovery form shows when the API refuses because the chosen
 * provider is not configured.
 *
 * A different sentence from the "off" one, because the advice is different:
 * "this site cannot mail" is a fact the visitor cannot change, while "this
 * site is not set up to mail" is a fact about the deployment.
 */
export const MAIL_NOT_READY_FORM_ERROR = "这个站点的邮件发送服务还没有配置完成，暂时无法发送链接，请稍后再试。";

/** The same refusal, in English. */
export const MAIL_DISABLED_FORM_ERROR_EN = "This site has not enabled account mail, so it cannot send a password-reset link.";

/** The same refusal, in English. */
export const MAIL_NOT_READY_FORM_ERROR_EN = "This site's mail delivery service is not configured yet, so the link cannot be sent for now. Please try again later.";

/**
 * The error the recovery form shows, in the visitor's language.
 *
 * Two API codes, two sentences, one lookup. The API answers in English, and
 * echoing an English sentence into a Chinese page is not an answer a reader
 * can use.
 */
export function mailFormError(code: string | null | undefined, locale: Locale): string {
  if (code === "MAIL_PROVIDER_NOT_READY") {
    return locale === "en" ? MAIL_NOT_READY_FORM_ERROR_EN : MAIL_NOT_READY_FORM_ERROR;
  }
  return locale === "en" ? MAIL_DISABLED_FORM_ERROR_EN : MAIL_DISABLED_FORM_ERROR;
}
