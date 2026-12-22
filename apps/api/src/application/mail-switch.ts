/**
 * The switch for every feature that would put mail in somebody's inbox.
 *
 * It lives in its own file because two layers need it and neither may depend
 * on the other: the API's application layer asks before it issues a token,
 * and the infrastructure layer asks before it builds a provider. A shared
 * switch in a shared file is the only shape that keeps both honest.
 *
 * Off by default, and off means off: an instance that has not enabled mail
 * does not send, does not queue and does not pretend. A configured provider is
 * not enough on its own — this is the operator's decision, not a side effect
 * of having filled in `MAIL_SENDGRID_API_KEY`, so a deployment can hold
 * working credentials while keeping recovery switched off.
 *
 * The variable is read at request time by both tiers (the API here, the Web app
 * for what it shows), so it can be changed without a rebuild. Unset, empty and
 * unrecognised values all mean "off": a typo must not switch mail on.
 */
export function isMailEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = typeof env.MAIL_ENABLED === "string" ? env.MAIL_ENABLED.trim().toLowerCase() : "";
  return raw === "true" || raw === "1" || raw === "yes" || raw === "on";
}
