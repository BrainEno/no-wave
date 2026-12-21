import type { Locale } from "./content.ts";

/**
 * 我的互动 — reading the account's own follow graph and comments
 * (ADR 0072).
 *
 * The parsing rules live here rather than in the component, because they are
 * the kind of rule that gets duplicated and then disagrees: what counts as a
 * usable row, what a malformed page means, and what a comment's work is called
 * when the work is gone.
 *
 * Two rules matter more than the rest:
 *
 *   - **A missing field is not a value.** A profile without an id cannot be
 *     linked to, unfollowed or messaged, so it is dropped rather than rendered
 *     as a row that does nothing.
 *   - **A page where every row was malformed is a broken read.** Answering
 *     "you follow nobody" when the parse broke would be a lie about the
 *     reader's own relationships — the same rule the inbox and the thread
 *     follow.
 */

/** One account in the follow graph, as the API answers it. */
export type InteractionProfile = {
  userId: string;
  displayName: string;
  bio: string;
  followerCount: number;
  followingCount: number;
  isFollowing: boolean;
};

/** One of the account's own comments, as the API answers it. */
export type InteractionComment = {
  id: string;
  articleSlug: string;
  articleTitle: string;
  articleStatus: string;
  content: string;
  createdAt: string;
  editedAt: string | null;
};

/** The two directions of the follow graph. */
export type InteractionGraph = {
  following: InteractionProfile[];
  followers: InteractionProfile[];
};

/** The `data` array of one `{ data: … }` envelope, or `null` when it is not one. */
function dataArray(payload: unknown): unknown[] | null {
  if (typeof payload !== "object" || payload === null) return null;
  const data = (payload as { data?: unknown }).data;
  return Array.isArray(data) ? data : null;
}

/**
 * Read one direction of the follow graph.
 *
 * `null` means "the read broke"; an empty array means "there is nothing there".
 */
export function readInteractionProfiles(payload: unknown): InteractionProfile[] | null {
  const data = dataArray(payload);
  if (data === null) return null;
  const profiles: InteractionProfile[] = [];
  for (const entry of data) {
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    if (typeof record.userId !== "string" || record.userId.length === 0) continue;
    profiles.push({
      userId: record.userId,
      displayName: typeof record.displayName === "string" ? record.displayName : record.userId,
      bio: typeof record.bio === "string" ? record.bio : "",
      followerCount: typeof record.followerCount === "number" && record.followerCount >= 0 ? record.followerCount : 0,
      followingCount: typeof record.followingCount === "number" && record.followingCount >= 0 ? record.followingCount : 0,
      isFollowing: record.isFollowing === true,
    });
  }
  if (data.length > 0 && profiles.length === 0) return null;
  return profiles;
}

/**
 * Read both directions at once.
 *
 * One page reads both, so they are read together: a reader looking at the
 * page wants one picture, and two answers taken at two moments are two
 * pictures.
 */
export function readInteractionGraph(
  followingPayload: unknown,
  followersPayload: unknown,
): InteractionGraph | null {
  const following = readInteractionProfiles(followingPayload);
  const followers = readInteractionProfiles(followersPayload);
  if (following === null || followers === null) return null;
  return { following, followers };
}

/**
 * Read the account's own comments.
 *
 * `null` means "the read broke"; an empty array means "you have written
 * nothing". The distinction is the whole point of the page: a reader who is
 * told "you have not written a comment" when the parse broke will go looking
 * for a comment that is there.
 */
export function readInteractionComments(payload: unknown): InteractionComment[] | null {
  const data = dataArray(payload);
  if (data === null) return null;
  const comments: InteractionComment[] = [];
  for (const entry of data) {
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    if (typeof record.id !== "string" || record.id.length === 0) continue;
    comments.push({
      id: record.id,
      articleSlug: typeof record.articleSlug === "string" ? record.articleSlug : "",
      articleTitle: typeof record.articleTitle === "string" ? record.articleTitle : "",
      articleStatus: typeof record.articleStatus === "string" ? record.articleStatus : "",
      content: typeof record.content === "string" ? record.content : "",
      createdAt: typeof record.createdAt === "string" ? record.createdAt : "",
      editedAt: typeof record.editedAt === "string" ? record.editedAt : null,
    });
  }
  if (data.length > 0 && comments.length === 0) return null;
  return comments;
}

/**
 * The work a comment belongs to, as the page names it.
 *
 * A withdrawn work keeps its comments, and the comment list says so: the work
 * is named as removed rather than as a title that is no longer there.
 */
export function commentWorkLabel(
  comment: InteractionComment,
  copy: { commentOn: (title: string) => string; commentUntitled: string },
): string {
  return comment.articleTitle ? copy.commentOn(comment.articleTitle) : copy.commentUntitled;
}

/**
 * The excerpt of a comment.
 *
 * Bounded, because a list of twenty comments must not become a list of twenty
 * five-thousand-character comments. The cut happens on a character boundary
 * and the ellipsis says that something was left out.
 */
export function commentExcerpt(text: string, limit = 160): string {
  if (limit <= 0) return "";
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

/**
 * The address of the work a comment belongs to.
 *
 * The fragment is the comment section's own anchor, so a reader who follows
 * the link lands on the thread the comment is in rather than on the top of a
 * long work.
 */
export function commentWorkHref(comment: InteractionComment, locale: Locale): string {
  const base = locale === "zh-CN" ? "" : `/${locale}`;
  return `${base}/articles/${encodeURIComponent(comment.articleSlug)}#nw-comments-title`;
}
