/**
 * The visibility hold, applied to the reads that serve it (ADR 0026).
 *
 * A hold hides one target — one work, one comment, one profile or one
 * message — from the readers who would otherwise see it. It does not delete
 * anything, and it does not need to: the author keeps the work, the editor
 * keeps the draft, and the appeal can put it back.
 *
 * The four targets are not hidden the same way, because they are not the same
 * kind of thing. ADR 0026 §4 states what each one means:
 *
 * - a **work** leaves every reader-facing surface — list, detail, search,
 *   related, the author's shelf — while its author may still read and edit
 *   it privately;
 * - a **comment** loses its body but keeps its place in the thread, so the
 *   replies below it still have something to reply to;
 * - a **profile** loses its content fields but keeps its identity, so the
 *   account can still take part in a conversation;
 * - a **message** loses its body and nothing else, for the participants who
 *   could already read it.
 *
 * The predicate is one set of ids per target kind, read once per response.
 * It is applied *after* the row is read and *before* it is serialized, so the
 * held content never reaches the wire — but it is applied to the response,
 * not to the query, because a hold must not change the pagination: a reader
 * who pages through a list of twenty sees twenty entries, one of which may
 * have been hidden.
 *
 * An instance where moderation is switched off never asks the database: the
 * read paths call this on every public read, and a feature that is off must
 * not cost anything.
 */
import type { ModerationTargetType } from "../../domain/moderation.ts";
import {
  MODERATION_HIDDEN_COMMENT_TEXT,
  MODERATION_HIDDEN_MESSAGE_TEXT,
  MODERATION_HIDDEN_PROFILE_FIELDS,
  MODERATION_HIDDEN_PROFILE_TEXT,
} from "../../domain/moderation.ts";
import type { RestServices } from "./http.ts";

/** The ids of every target under an active hold of one kind. */
export async function heldTargetIds(
  services: RestServices,
  targetType: ModerationTargetType,
): Promise<ReadonlySet<string>> {
  const held = await services.listHeldModerationTargets({ targetType });
  return held.length === 0 ? new Set<string>() : new Set(held);
}

/** Is this one target hidden? */
export async function isTargetHeld(
  services: RestServices,
  targetType: ModerationTargetType,
  id: string | null | undefined,
): Promise<boolean> {
  if (!id) return false;
  const held = await heldTargetIds(services, targetType);
  return held.has(id);
}

/**
 * Drop the held entries from a list.
 *
 * Only for the targets that leave the surface entirely — a work. A comment
 * and a message are masked, not dropped: their thread and their conversation
 * keep their shape.
 */
export function withoutHeld<T extends { id: string }>(
  values: readonly T[],
  held: ReadonlySet<string>,
): T[] {
  if (held.size === 0) return values as T[];
  return values.filter((value) => !held.has(value.id));
}

/**
 * Mask the body of a held comment, keeping the comment itself.
 *
 * The replies under a hidden comment still have a parent to reply to, and a
 * reader can still see that somebody said something here — only the words
 * are gone.
 */
export function maskHeldComments<T extends { id: string; content?: unknown; contentBlocks?: unknown }>(
  values: readonly T[],
  held: ReadonlySet<string>,
): T[] {
  if (held.size === 0) return values as T[];
  return values.map((value) =>
    held.has(value.id)
      ? { ...value, content: MODERATION_HIDDEN_COMMENT_TEXT, contentBlocks: [] }
      : value,
  );
}

/**
 * Mask the body of a held message.
 *
 * Only the body. Who sent it, when, and the rest of the conversation are
 * unchanged: a hold on one message is not a hold on the thread.
 */
export function maskHeldMessages<T extends { id: string; body?: unknown }>(
  values: readonly T[],
  held: ReadonlySet<string>,
): T[] {
  if (held.size === 0) return values as T[];
  return values.map((value) =>
    held.has(value.id) ? { ...value, body: MODERATION_HIDDEN_MESSAGE_TEXT } : value,
  );
}

/**
 * Mask the content fields of a held profile, keeping its identity.
 *
 * The account stays: it can still follow, be followed, and take part in a
 * conversation. What goes is the content the account published — the bio and
 * the links — because that is what a report about a profile is about.
 */
export function maskHeldProfile<T extends { userId: string }>(profile: T, held: ReadonlySet<string>): T {
  if (!held.has(profile.userId)) return profile;
  const masked: Record<string, unknown> = { ...profile };
  for (const field of MODERATION_HIDDEN_PROFILE_FIELDS) {
    if (field in masked) masked[field] = MODERATION_HIDDEN_PROFILE_TEXT;
  }
  return masked as T;
}
