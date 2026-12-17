/**
 * The rules of production-grade messaging (ADR 0070).
 *
 * Everything in this file is a *domain* rule: it decides what a request means,
 * not how a provider stores it. The persistence layer enforces the same rules
 * against the database, and the two providers have to answer identically — that
 * is what the shared persistence contract fixture checks.
 */
import { ConversationInputError } from "./errors.ts";
import { isUuid } from "./validation.ts";

/**
 * How much of a sender's traffic a recipient accepts (ADR 0070 §3).
 *
 * - `all` — everything is delivered (the default).
 * - `following_only` — only messages from people the recipient follows.
 * - `none` — nothing is delivered; the messages are still stored, they are
 *   simply not delivered, not notified about and not counted as unread.
 */
export const MESSAGE_RECEIVING_MODES = ["all", "following_only", "none"] as const;

export type MessageReceivingMode = (typeof MESSAGE_RECEIVING_MODES)[number];

/** The mode a recipient has when they never chose one. */
export const DEFAULT_MESSAGE_RECEIVING_MODE: MessageReceivingMode = "all";

/**
 * The scope key of the global preference row.
 *
 * A preference is either about one conversation or about every conversation.
 * The empty string is the global scope: it is a primary-key component, and a
 * nullable one would mean "no row" and "the global row" are the same value in
 * every unique index that has to look at it.
 */
export const GLOBAL_PREFERENCE_SCOPE = "";

/** The mode a recipient has, or `null` when the value is not one of them. */
export function normalizeReceivingMode(value: unknown): MessageReceivingMode | null {
  return typeof value === "string" && (MESSAGE_RECEIVING_MODES as readonly string[]).includes(value)
    ? (value as MessageReceivingMode)
    : null;
}

/**
 * The body a withdrawn message carries in the database (ADR 0070 §6).
 *
 * The row survives the withdrawal — the record of what was said and when it
 * was withdrawn is part of the conversation's history — but the text itself
 * does not. The tombstone is a non-empty string because both providers
 * constrain `messages.body` to be non-empty, and SQLite cannot drop a CHECK
 * constraint afterwards. The API never returns it: a withdrawn message is
 * answered as an empty body plus the withdrawal marker.
 */
export const REVOKED_MESSAGE_BODY = "[withdrawn]";

/** How long after sending a message its author may still withdraw it. */
export const DEFAULT_MESSAGE_REVOKE_WINDOW_SECONDS = 900;

/**
 * The withdrawal window, from the environment.
 *
 * A deployment may widen or narrow it; an operator who sets nonsense gets the
 * default rather than a window of zero seconds (which would make the feature
 * unusable) or an unbounded one (which would make it meaningless).
 */
export function messageRevokeWindowSeconds(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.MESSAGE_REVOKE_WINDOW_SECONDS;
  if (typeof raw !== "string" || raw.trim().length === 0) return DEFAULT_MESSAGE_REVOKE_WINDOW_SECONDS;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > 86_400) return DEFAULT_MESSAGE_REVOKE_WINDOW_SECONDS;
  return parsed;
}

/**
 * A reference to another message: the reply target or the quoted target.
 *
 * `null` means "no reference". A value that is not a message id is refused
 * here rather than at the provider, so both providers refuse exactly the same
 * inputs — and a reference that could not be a message id never reaches a
 * query that would have to cast it.
 */
export function normalizeMessageReference(value: unknown, name: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || !isUuid(value)) {
    throw new ConversationInputError(`${name} must be a message id.`);
  }
  return value;
}
