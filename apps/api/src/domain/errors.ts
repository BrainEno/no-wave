export class DomainError extends Error {
  readonly code: string;

  constructor(name: string, code: string, message: string) {
    super(message);
    this.name = name;
    this.code = code;
  }
}

export class IdempotencyConflictError extends DomainError {
  constructor(message = "The idempotency key was already used for a different request.") {
    super("IdempotencyConflictError", "IDEMPOTENCY_CONFLICT", message);
  }
}

export class IdentityInputError extends DomainError {
  constructor() { super("IdentityInputError", "BAD_USER_INPUT", "The identity request is invalid."); }
}
/**
 * One address cannot belong to two accounts: registering an address somebody
 * already holds, or moving an account onto an address somebody else holds.
 *
 * The code is `EMAIL_TAKEN` and not the generic `CONFLICT` on purpose. Both
 * reach the client as a 409, but only the specific code lets a client say what
 * happened — "that address is already registered" is actionable, "the request
 * conflicts with the current resource state" is not. Registration already
 * reveals whether an address has an account by refusing it, so naming the
 * reason leaks nothing that the status code did not leak already.
 */
export class IdentityConflictError extends DomainError {
  constructor() { super("IdentityConflictError", "EMAIL_TAKEN", "The email address is already registered."); }
}
export class IdentityAuthenticationError extends DomainError {
  constructor() { super("IdentityAuthenticationError", "UNAUTHENTICATED", "The credentials are invalid."); }
}
export class RateLimitError extends DomainError {
  readonly retryAfterSeconds: number;
  constructor(name: string, message: string, retryAfterSeconds: number) {
    super(name, "RATE_LIMITED", message);
    this.retryAfterSeconds = Math.max(1, Math.ceil(retryAfterSeconds));
  }
}
export class IdentityRateLimitError extends RateLimitError {
  constructor(retryAfterSeconds: number) {
    super("IdentityRateLimitError", "Too many authentication attempts.", retryAfterSeconds);
  }
}
export class WriteRateLimitError extends RateLimitError {
  constructor(retryAfterSeconds: number) {
    super("WriteRateLimitError", "Too many requests. Try again later.", retryAfterSeconds);
  }
}
/**
 * A public read was refused because the caller's address spent its budget.
 *
 * The same code and status as the write limiter (`RATE_LIMITED`, 429 with
 * `Retry-After`), because the advice is the same one: come back later. The
 * distinct class is what lets the transport and the tests tell a throttled
 * directory read from a throttled write without parsing a message.
 */
export class ReadRateLimitError extends RateLimitError {
  constructor(retryAfterSeconds: number) {
    super("ReadRateLimitError", "Too many requests. Try again later.", retryAfterSeconds);
  }
}
/**
 * A session that is not one of the account's live devices.
 *
 * Deliberately the same answer for "never existed", "already ended" and
 * "belongs to somebody else": telling them apart would let a caller use the
 * endpoint to find out which session ids exist.
 */
export class IdentitySessionNotFoundError extends DomainError {
  constructor() { super("IdentitySessionNotFoundError", "NOT_FOUND", "The session was not found."); }
}
export class IdentityUnavailableError extends DomainError {
  constructor() { super("IdentityUnavailableError", "SERVICE_UNAVAILABLE", "Identity is not configured."); }
}

/**
 * A feature that would deliver mail was asked for while mail is switched off.
 *
 * Not the same as "the relay is broken": this instance has deliberately not
 * enabled account mail at all, so there is nothing to retry and nothing to wait
 * for. It answers 409 — not 503, which would promise that trying again later
 * helps — so a client can say "this site cannot do that" instead of "your
 * request succeeded", which is what a swallowed failure would look like.
 */
export class MailDisabledError extends DomainError {
  constructor() { super("MailDisabledError", "MAIL_DISABLED", "Account mail is not enabled on this instance."); }
}

/**
 * A feature that would deliver mail was asked for while mail is switched on
 * but the chosen delivery service is not configured.
 *
 * A different fact from `MailDisabledError`, and it needs a different answer.
 * "Mail is off" is a decision the operator made and will not change by
 * waiting; "the provider is not configured" is a mistake in the configuration
 * that an operator may fix in a minute. The client can say that difference to
 * a visitor, and it should: "this site cannot mail" and "this site is not set
 * up to mail" are different sentences with different advice.
 *
 * It still answers 409 rather than 503: the request was refused on purpose,
 * and a client that retries immediately will be refused the same way.
 */
export class MailProviderNotReadyError extends DomainError {
  constructor() {
    super("MailProviderNotReadyError", "MAIL_PROVIDER_NOT_READY", "Account mail is enabled but the delivery service is not configured.");
  }
}

/**
 * Media deletion is switched off on this deployment (#156).
 *
 * The delete route scans every work's body to decide whether an image is still
 * referenced, and on PostgreSQL that scan and the delete are not serialised
 * against a concurrent save — so an image can be deleted in the window between
 * a work referencing it and that save committing. Until the reference table
 * (#163) makes that race impossible, the operation is off unless an operator
 * deliberately turns it on.
 *
 * It answers 409 like `MAIL_DISABLED`, and for the same reason: this is not an
 * outage, so a 503 would promise that retrying later helps. A client can say
 * "this site cannot do that yet" instead of retrying forever.
 */
export class MediaDeleteDisabledError extends DomainError {
  constructor() { super("MediaDeleteDisabledError", "MEDIA_DELETE_DISABLED", "Deleting images is not enabled on this instance."); }
}

export class ConversationAccessError extends DomainError {
  constructor(message = "The sender is not a participant in this conversation.") {
    super("ConversationAccessError", "FORBIDDEN", message);
  }
}
export class ConversationInputError extends DomainError {
  constructor(message = "The conversation input is invalid.") {
    super("ConversationInputError", "BAD_USER_INPUT", message);
  }
}
export class ConversationNotFoundError extends DomainError {
  constructor(message = "The conversation was not found.") {
    super("ConversationNotFoundError", "NOT_FOUND", message);
  }
}
export class InvalidMessageCursorError extends DomainError {
  constructor(message = "The message cursor does not belong to this conversation.") {
    super("InvalidMessageCursorError", "BAD_USER_INPUT", message);
  }
}
/**
 * ADR 0070 §2: a message cannot be sent because a block stands in the way.
 *
 * The message is deliberately generic. A blocked sender learns that the
 * conversation is not available for new messages, not *who* closed it — the
 * block stays a two-party fact.
 */
export class MessageBlockedError extends DomainError {
  constructor(message = "This conversation is not available for new messages.") {
    super("MessageBlockedError", "MESSAGE_BLOCKED", message);
  }
}

/**
 * ADR 0070 §6: the withdrawal window for this message has closed.
 *
 * A distinct code from the generic conflict, because the advice is different:
 * a client cannot retry, it can only let the message stand.
 */
export class MessageRevokeWindowClosedError extends DomainError {
  constructor(message = "This message can no longer be withdrawn.") {
    super("MessageRevokeWindowClosedError", "MESSAGE_REVOKE_WINDOW_CLOSED", message);
  }
}

/**
 * ADR 0070 §5: the message this request refers to has been withdrawn.
 *
 * A withdrawn message stays visible as a tombstone, but it can no longer be
 * replied to or quoted: the text it referred to is gone.
 */
export class MessageRevokedError extends DomainError {
  constructor(message = "The referenced message has been withdrawn.") {
    super("MessageRevokedError", "MESSAGE_REVOKED", message);
  }
}

/**
 * ADR 0070 §5: the referenced message is not there — or is not visible to the
 * caller, which is the same answer on purpose.
 */
export class MessageReferenceNotFoundError extends DomainError {
  constructor(message = "The referenced message was not found.") {
    super("MessageReferenceNotFoundError", "MESSAGE_REFERENCE_NOT_FOUND", message);
  }
}

/**
 * ADR 0070 §7: this account is deactivated.
 *
 * Its own code, not the generic `FORBIDDEN`, because the caller has to be able
 * to tell "you may not do this" from "this account is switched off". The
 * credentials were right; the account is not active.
 */
export class AccountDeactivatedError extends DomainError {
  constructor(message = "This account is deactivated.") {
    super("AccountDeactivatedError", "ACCOUNT_DEACTIVATED", message);
  }
}

export class ArticleInputError extends DomainError {
  constructor(message = "The article input is invalid.") {
    super("ArticleInputError", "BAD_USER_INPUT", message);
  }
}
/**
 * ADR 0071 §5: this account may not read the account lifecycle audit.
 *
 * The generic `FORBIDDEN`, because the caller has to be able to tell "you
 * may not do this" from "this account is switched off" — and the lifecycle
 * audit is about accounts, so a deactivated account must not look like the
 * reason it was refused.
 */
export class AccountLifecycleForbiddenError extends DomainError {
  constructor(message = "You are not allowed to read the account lifecycle audit on this instance.") {
    super("AccountLifecycleForbiddenError", "FORBIDDEN", message);
  }
}
/** A conditional write must never replace a version the caller did not read. */
export class ArticleVersionConflictError extends DomainError {
  constructor() { super("ArticleVersionConflictError", "ARTICLE_VERSION_CONFLICT", "The work changed. Reload it before saving again."); }
}
export class ImportPlanInvalidError extends DomainError {
  constructor() { super("ImportPlanInvalidError", "IMPORT_PLAN_INVALID", "The import preview is missing, invalid or expired. Preview again before applying."); }
}
export class ImportConflictError extends DomainError {
  readonly reason: "stale" | "ownership" | "provenance";
  constructor(reason: "stale" | "ownership" | "provenance" = "stale") {
    const detail = reason === "ownership" ? "This Notion page is already owned by another account." :
      reason === "provenance" ? "The Notion page is already linked to another work or account." :
      "The work or its import provenance changed.";
    super("ImportConflictError", "IMPORT_CONFLICT", `${detail} Nothing in this work was written; preview again.`);
    this.reason = reason;
  }
}
export class ArticleSlugConflictError extends DomainError {
  constructor(message = "An article with this slug already exists.") {
    super("ArticleSlugConflictError", "CONFLICT", message);
  }
}
export class ArticleAuthorizationError extends DomainError {
  constructor(message = "You cannot edit this article.") {
    super("ArticleAuthorizationError", "FORBIDDEN", message);
  }
}
export class ArticleNotFoundError extends DomainError {
  constructor(message = "The article was not found.") {
    super("ArticleNotFoundError", "NOT_FOUND", message);
  }
}
export class ProfileInputError extends DomainError {
  constructor(message = "The profile input is invalid.") {
    super("ProfileInputError", "BAD_USER_INPUT", message);
  }
}
/**
 * ADR 0016: the caller is authenticated but is not allowed to curate. Maps to 403
 * through the shared FORBIDDEN response, like every other authorization refusal.
 */
export class ProfileAuthorizationError extends DomainError {
  constructor(message = "Only an editor can change account roles.") {
    super("ProfileAuthorizationError", "FORBIDDEN", message);
  }
}
export class ProfileNotFoundError extends DomainError {
  constructor(message = "The user profile was not found.") {
    super("ProfileNotFoundError", "NOT_FOUND", message);
  }
}
export class TaxonomyConflictError extends DomainError {
  constructor(message = "The taxonomy slug is already in use.") {
    super("TaxonomyConflictError", "CONFLICT", message);
  }
}

/**
 * ADR 0026: the moderation input is not one the contract allows.
 *
 * A bad reason code, a target that does not exist for this caller, or a note
 * that is too long all land here, and they all answer 400 with the same shape.
 */
export class ModerationInputError extends DomainError {
  constructor(message = "The moderation input is invalid.") {
    super("ModerationInputError", "BAD_USER_INPUT", message);
  }
}

/**
 * ADR 0026: the case, report, decision or appeal is not there — or must not be
 * visible to this caller.
 *
 * A case that exists but that the caller may not see answers with this error
 * and not with 403: a reviewer who is not eligible for a case must not be able
 * to learn that the case exists.
 */
export class ModerationNotFoundError extends DomainError {
  constructor(message = "The requested moderation record was not found.") {
    super("ModerationNotFoundError", "NOT_FOUND", message);
  }
}

/**
 * ADR 0026: the caller is authenticated but holds no moderation authority.
 *
 * The capability comes from an environment allowlist, so it cannot be granted
 * by any endpoint; this is the refusal for a caller who is simply not on it.
 */
export class ModerationForbiddenError extends DomainError {
  constructor(message = "You are not allowed to moderate on this instance.") {
    super("ModerationForbiddenError", "FORBIDDEN", message);
  }
}

/**
 * ADR 0026: the record is in a state that does not allow this transition.
 *
 * A second decision on a decided case, a decision against a stale version, or
 * an appeal after the window closed all answer with this error rather than
 * quietly overwriting what happened before.
 */
export class ModerationConflictError extends DomainError {
  constructor(message = "The moderation record is not in a state that allows this action.") {
    super("ModerationConflictError", "CONFLICT", message);
  }
}

/**
 * ADR 0026: moderation is switched off on this instance.
 *
 * The feature is off by default. A route that belongs to it answers with this
 * error rather than pretending the record does not exist, so an operator can
 * tell a disabled feature from a missing case.
 */
export class ModerationUnavailableError extends DomainError {
  constructor(message = "Moderation is not enabled on this instance.") {
    super("ModerationUnavailableError", "MODERATION_UNAVAILABLE", message);
  }
}

