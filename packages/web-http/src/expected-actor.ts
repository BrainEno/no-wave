import { errorResponse } from "./http.ts";

/**
 * The account a private screen pinned — a precondition, never an identity.
 *
 * A private page opens for one account. While it is open, the browser's
 * session cookie may come to belong to somebody else: the reader signed in
 * again in another tab, or signed out and signed in as another account. The
 * page still shows the old account's name in its heading, and a request that
 * simply forwarded the cookie would answer with the *new* account's data.
 *
 * So the page states which account it was opened for, in a header, and the
 * proxy verifies it against `/me` **using the same token** it is about to use.
 * A mismatch is `409 ACCOUNT_CHANGED`, and the page says the account changed
 * instead of rendering somebody else's rows.
 *
 * The header is a **precondition**, not a credential: it never decides who the
 * caller is. A caller that names an account it is not gets the same `409` a
 * stale page gets — which is the point.
 *
 * The id is percent-encoded by the browser and decoded here, so an id that
 * contains a slash or a space survives the round trip and cannot be confused
 * with a header that carries more than one value.
 */
export type ExpectedActor = {
  /** The pinned account, when the caller stated one. */
  actorId?: string;
  /** The refusal to send upstream, when the stated value is unusable. */
  response?: Response;
};

/**
 * Read the pinned account from one header.
 *
 * The header name is passed in rather than fixed here because each private
 * surface names its own: the messaging surface and the interaction surface
 * pin the same account for different pages, and a page that mixes them would
 * otherwise have to choose one name for two meanings.
 */
export function expectedActorFrom(
  request: Request,
  headerName: string,
  message = "Invalid expected account.",
): ExpectedActor {
  const raw = request.headers.get(headerName);
  if (raw === null) return {};
  const invalid = (): ExpectedActor => ({
    response: errorResponse("BAD_USER_INPUT", message, 400),
  });
  // Encode ids as one URI component, just as the article actor precondition
  // does. This preserves Unicode/percent/space IDs without accepting a comma-
  // coalesced duplicate header or silently dropping a malformed precondition.
  if (raw.length > 3600 || !/^(?:[A-Za-z0-9_.!~*'()-]|%[0-9a-f]{2})+$/i.test(raw)) return invalid();
  let actorId: string;
  try {
    actorId = decodeURIComponent(raw);
  } catch {
    return invalid();
  }
  if (!actorId || actorId.length > 300 || actorId.trim() !== actorId || /[\u0000-\u001f\u007f]/u.test(actorId)) {
    return invalid();
  }
  return { actorId };
}
