import type { RestRouteContext, RestRouteHandler } from "./context.ts";
import { sendJson } from "../http.ts";
import { resolveMailCapability } from "../../../infrastructure/mail/mail-provider-resolver.ts";

/**
 * What this deployment can do about account mail (`mail`).
 *
 * The Web tier needs to know more than "is the switch on". Before there was
 * more than one provider, `MAIL_ENABLED` was the whole story: on meant the
 * form could be shown, off meant it could not. With several providers there
 * is a third state that the old boolean could not express — **on, but the
 * chosen provider is not configured** — and it is the state that produces the
 * worst experience: the visitor fills in the form, is told "check your
 * mailbox", and nothing ever arrives because the key was never filled in.
 *
 * So the answer here is a fact about the deployment, not a guess:
 *
 *   - `enabled` — the operator switched account mail on.
 *   - `provider` — which provider they chose (`smtp`, `sendgrid`, `resend`,
 *     `brevo`), or `null` when the choice is not one this service knows.
 *   - `ready` — a letter would actually be sent right now.
 *   - `reason` — why not, when it is not: `MAIL_DISABLED`,
 *     `MAIL_PROVIDER_UNSET` or `MAIL_PROVIDER_INCOMPLETE`.
 *
 * Nothing here is a secret. The provider's **name** is not a credential, the
 * endpoint never reveals whether a key is present in any form beyond the
 * `ready` boolean, and it never names a host, an account or an address. It is
 * safe to serve publicly, which is what lets the sign-in page explain itself
 * before a visitor has an account.
 */
const MAIL_ROUTE_HANDLERS: Readonly<Record<string, RestRouteHandler>> = Object.freeze({
  "mail": async (ctx: RestRouteContext): Promise<void> => {
    const { response, env } = ctx;
    const capability = resolveMailCapability(env);
    sendJson(response, 200, { data: capability });
  },
});

export const MAIL_ROUTE_IDS: readonly string[] = Object.freeze(Object.keys(MAIL_ROUTE_HANDLERS));

export async function handleMailRoute(ctx: RestRouteContext): Promise<boolean> {
  const handler = MAIL_ROUTE_HANDLERS[ctx.routeId ?? ""];
  if (!handler) return false;
  await handler(ctx);
  return true;
}
