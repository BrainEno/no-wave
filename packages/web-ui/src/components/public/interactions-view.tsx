import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "@/lib/framework/link.tsx";
import type { Locale } from "@/lib/content.ts";
import { getUi } from "@/lib/ui-copy.ts";
import { dateLabel } from "@/lib/format.ts";
import { INTERACTION_EXPECTED_ACTOR_HEADER } from "@no-wave/web-http";
import {
  commentExcerpt,
  commentWorkHref,
  commentWorkLabel,
  readInteractionComments,
  readInteractionGraph,
  type InteractionComment,
  type InteractionProfile,
} from "@/lib/interaction-lists.ts";
import { useMessagingActor } from "@/components/public/messaging-controls.tsx";
import { apiErrorCode } from "@/lib/api-error.ts";
import { EmptyState, PageIntro, SectionHeading } from "@/components/ui/parts.tsx";

/**
 * 我的互动 — the account's own side of 关注 and 评论 (ADR 0072).
 *
 * Three lists, one page, because they answer one question from three sides:
 * **who is reading me, and who am I reading?**
 *
 *   - **我关注的人** — the accounts this account follows. Unfollow from here;
 *     a follow is a relationship, so the button sends the verb that matches the
 *     state it wants and never "the opposite of what I think I have".
 *   - **关注我的人** — the accounts that follow this one. Follow back from
 *     here; `isFollowing` on each row is the viewer's state *towards* them.
 *   - **我写的评论** — the comments this account wrote. A comment is found on
 *     the work it belongs to, and that work may not be one the reader still
 *     visits, so the list is where a comment is found again — and withdrawn
 *     from.
 *
 * The page is private, so it is **not** server-rendered with the data: the
 * page shell cannot see the access token, which lives in an `HttpOnly` cookie
 * scoped below `/`. The loader therefore decides only that there is a session,
 * and the lists are fetched here with the browser's own cookie — the same
 * split the inbox and the following feed use, for the same reason.
 *
 * **The account is pinned, not assumed.** The privacy lease that the inbox
 * uses is used here too: it names the account this page was opened for, and
 * the BFF verifies it against `/me` with the same token. A reader who signed
 * in as somebody else in another tab is told the account changed instead of
 * being shown the other account's rows.
 */

type Profile = InteractionProfile;
type MyComment = InteractionComment;

type GraphState = { following: Profile[]; followers: Profile[] };
type CommentsState = { comments: MyComment[] };
type LoadState =
  | { kind: "loading" }
  | { kind: "ready"; graph: GraphState; comments: CommentsState }
  | { kind: "failed" };

const GRAPH_LIMIT = 50;
const COMMENT_LIMIT = 20;

/**
 * Did any of these answers say that the account changed?
 *
 * The BFF answers `409 ACCOUNT_CHANGED` when the account the page was pinned
 * to is no longer the account the cookie names. The body says which error it
 * is, because `409` is also what a **version conflict** answers — and a
 * conflict is a different thing to tell the reader about.
 *
 * The body is read once per response that claims to be a `409`; the rest are
 * not read at all.
 */
async function accountChangedAmong(responses: readonly Response[]): Promise<boolean> {
  for (const response of responses) {
    if (response.status !== 409) continue;
    const payload: unknown = await response.json().catch(() => null);
    if (apiErrorCode(payload) === "ACCOUNT_CHANGED") return true;
  }
  return false;
}

export function InteractionsView({ locale }: { locale: Locale }) {
  const ui = getUi(locale).interactions;
  const actor = useMessagingActor();
  const privacy = actor.privacy;
  const [loaded, setLoaded] = useState<{ epoch: number; state: LoadState }>({ epoch: -1, state: { kind: "loading" } });
  const [busyUserId, setBusyUserId] = useState<string | null>(null);
  const [followProblem, setFollowProblem] = useState<string | null>(null);
  const [deletingCommentId, setDeletingCommentId] = useState<string | null>(null);
  const [commentProblem, setCommentProblem] = useState<string | null>(null);
  const generation = useRef(0);

  const state: LoadState = loaded.epoch === actor.epoch ? loaded.state : { kind: "loading" };

  /**
   * Read all three lists.
   *
   * They are read together because they are one page: a reader who opens it
   * wants to see the whole picture, and three round trips that each land
   * separately would show three different moments.
   */
  const load = useCallback(async () => {
    const lease = privacy.beginRead();
    if (!lease) return;
    const mine = ++generation.current;
    const setState = (next: LoadState) => setLoaded({ epoch: lease.epoch, state: next });
    setState({ kind: "loading" });
    const headers: Record<string, string> = { accept: "application/json" };
    if (lease.actorId) headers[INTERACTION_EXPECTED_ACTOR_HEADER] = encodeURIComponent(lease.actorId);
    const query = `?locale=${encodeURIComponent(locale)}&limit=${GRAPH_LIMIT}`;
    try {
      const [followingResponse, followersResponse, commentsResponse] = await Promise.all([
        fetch(`/api/authoring/interactions/following${query}`, {
          headers, credentials: "same-origin", cache: "no-store", redirect: "error", signal: lease.signal,
        }),
        fetch(`/api/authoring/interactions/followers${query}`, {
          headers, credentials: "same-origin", cache: "no-store", redirect: "error", signal: lease.signal,
        }),
        fetch(`/api/authoring/interactions/comments?locale=${encodeURIComponent(locale)}&limit=${COMMENT_LIMIT}`, {
          headers, credentials: "same-origin", cache: "no-store", redirect: "error", signal: lease.signal,
        }),
      ]);
      if (mine !== generation.current || !lease.current()) return;
      // A signed-out reader and a reader with nothing are different states,
      // and the API says which one it is: `401` is not an empty list.
      if (followingResponse.status === 401) { lease.fail("unauthenticated"); return; }
      if (followersResponse.status === 401) { lease.fail("unauthenticated"); return; }
      if (commentsResponse.status === 401) { lease.fail("unauthenticated"); return; }
      // An account that changed under the reader is a third state again, and
      // it is not a read failure: the lists were read, but they belong to
      // somebody else now. The server says so — `409 ACCOUNT_CHANGED` — and
      // the page says it too, rather than showing another account's rows or
      // blaming the server for a read that succeeded.
      const changed = await accountChangedAmong([followingResponse, followersResponse, commentsResponse]);
      if (mine !== generation.current || !lease.current()) return;
      if (changed) { lease.fail("account-changed"); return; }
      if (!followingResponse.ok || !followersResponse.ok || !commentsResponse.ok) {
        setState({ kind: "failed" });
        return;
      }
      const [following, followers, comments] = await Promise.all([
        followingResponse.json().catch(() => null) as Promise<unknown>,
        followersResponse.json().catch(() => null) as Promise<unknown>,
        commentsResponse.json().catch(() => null) as Promise<unknown>,
      ]);
      if (mine !== generation.current || !lease.current()) return;
      const graph = readInteractionGraph(following, followers);
      const commentList = readInteractionComments(comments);
      if (graph === null || commentList === null) {
        setState({ kind: "failed" });
        return;
      }
      setState({ kind: "ready", graph, comments: { comments: commentList } });
    } catch {
      if (mine === generation.current && lease.current()) setState({ kind: "failed" });
    } finally {
      lease.finish();
    }
  }, [privacy, locale]);

  useEffect(() => {
    if (actor.readable) void load();
    else setLoaded({ epoch: actor.epoch, state: { kind: "loading" } });
    return () => { generation.current += 1; };
  }, [load, actor.readable, actor.epoch]);

  /**
   * Follow or unfollow one account.
   *
   * The verb is chosen from the row's own state, never from a toggle over a
   * stale read: `POST` twice is still followed, and `DELETE` twice is still
   * unfollowed. The row is only removed from the list once the server has
   * said so — an optimistic removal that the server refuses would leave the
   * reader looking at a list that is not theirs.
   */
  const changeFollow = useCallback(async (target: Profile, follow: boolean) => {
    if (busyUserId !== null) return;
    setBusyUserId(target.userId);
    setFollowProblem(null);
    try {
      const response = await fetch(`/api/authoring/users/${encodeURIComponent(target.userId)}/follow?locale=${encodeURIComponent(locale)}`, {
        method: follow ? "POST" : "DELETE",
        headers: { accept: "application/json" },
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
      });
      if (response.status === 401) { setFollowProblem(ui.accountChanged); return; }
      if (!response.ok) { setFollowProblem(ui.followFailed); return; }
      setLoaded((previous) => {
        if (previous.epoch !== actor.epoch || previous.state.kind !== "ready") return previous;
        const graph = previous.state.graph;
        return {
          epoch: previous.epoch,
          state: {
            kind: "ready",
            graph: {
              following: follow
                ? graph.following
                : graph.following.filter((row) => row.userId !== target.userId),
              followers: graph.followers.map((row) =>
                row.userId === target.userId ? { ...row, isFollowing: true } : row,
              ),
            },
            comments: previous.state.comments,
          },
        };
      });
    } catch {
      setFollowProblem(ui.followFailed);
    } finally {
      setBusyUserId(null);
    }
  }, [actor.epoch, busyUserId, locale, ui.accountChanged, ui.followFailed]);

  /**
   * Withdraw one of the account's own comments.
   *
   * The API refuses somebody else's comment with the same answer it gives for
   * a comment that does not exist, so this button is only offered for the
   * account's own comments — which is every row in this list.
   */
  const deleteComment = useCallback(async (comment: MyComment) => {
    if (deletingCommentId !== null) return;
    setDeletingCommentId(comment.id);
    setCommentProblem(null);
    try {
      const response = await fetch(`/api/authoring/comments/${encodeURIComponent(comment.id)}`, {
        method: "DELETE",
        headers: { accept: "application/json" },
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
      });
      if (response.status === 401) { setCommentProblem(ui.accountChanged); return; }
      if (!response.ok) { setCommentProblem(ui.commentDeleteFailed); return; }
      setLoaded((previous) => {
        if (previous.epoch !== actor.epoch || previous.state.kind !== "ready") return previous;
        return {
          epoch: previous.epoch,
          state: {
            kind: "ready",
            graph: previous.state.graph,
            comments: {
              comments: previous.state.comments.comments.filter((row) => row.id !== comment.id),
            },
          },
        };
      });
    } catch {
      setCommentProblem(ui.commentDeleteFailed);
    } finally {
      setDeletingCommentId(null);
    }
  }, [actor.epoch, deletingCommentId, ui.accountChanged, ui.commentDeleteFailed]);

  const signInHref = `/sign-in?next=${encodeURIComponent(locale === "zh-CN" ? "/interactions" : `/${locale}/interactions`)}`;

  if (!actor.readable) {
    return (
      <main id="top" tabIndex={-1} lang={locale} className="nw-w">
        <PageIntro kicker={ui.eyebrow} title={ui.title} latin={locale === "en" ? undefined : "Interactions"} />
        <p className="nw-m nw-thread-note" role={actor.status === "failed" ? "alert" : "status"}>
          {actor.status === "loading" || actor.status === "hidden"
            ? actor.status === "hidden" ? ui.accountHidden : ui.accountLoading
            : actor.status === "changed"
              ? ui.accountChanged
              : actor.status === "signed-out"
                ? ui.signIn
                : ui.accountFailed}{" "}
          {actor.status === "changed" || actor.status === "signed-out" ? (
            <Link target="_blank" rel="noopener noreferrer" href={signInHref}>{getUi(locale).reader.saveSignInAction}</Link>
          ) : null}{" "}
          <button type="button" className="nw-interaction-retry" onClick={() => void actor.retry()}>{ui.accountRetry}</button>
        </p>
      </main>
    );
  }

  if (state.kind === "loading") {
    return (
      <main id="top" tabIndex={-1} lang={locale} className="nw-w">
        <PageIntro kicker={ui.eyebrow} title={ui.title} latin={locale === "en" ? undefined : "Interactions"} />
        <p className="nw-m nw-thread-note">{ui.loading}</p>
      </main>
    );
  }

  if (state.kind === "failed") {
    return (
      <main id="top" tabIndex={-1} lang={locale} className="nw-w">
        <PageIntro kicker={ui.eyebrow} title={ui.title} latin={locale === "en" ? undefined : "Interactions"} />
        <div className="nw-thread-note" role="alert">
          <p>{ui.failed}</p>
          <button type="button" className="nw-thread-btn" onClick={() => void load()}>{ui.retry}</button>
        </div>
      </main>
    );
  }

  const { graph, comments } = state;
  const base = locale === "zh-CN" ? "" : `/${locale}`;

  return (
    <main id="top" tabIndex={-1} lang={locale} className="nw-w">
      <PageIntro kicker={ui.eyebrow} title={ui.title} latin={locale === "en" ? undefined : "Interactions"} lede={ui.intro} />

      <section className="nw-sec2">
        <SectionHeading zh={ui.followingTitle} latin="Following" locale={locale} aside={<span className="nw-m">{graph.following.length}</span>} />
        {followProblem ? <p className="nw-m nw-compose-error" role="alert">{followProblem}</p> : null}
        {graph.following.length === 0
          ? <EmptyState level={3} title={ui.followingEmpty} body={ui.followingEmptyHint} />
          : <ul className="nw-interaction-list">
            {graph.following.map((profile) => (
              <li key={profile.userId} className="nw-interaction-row">
                <span className="nw-interaction-name">
                  <Link href={`${base}/authors/${encodeURIComponent(profile.userId)}`}>{profile.displayName}</Link>
                  <span className="nw-m">{ui.followerCount(profile.followerCount)}</span>
                </span>
                <span className="nw-interaction-actions">
                  <Link className="nw-thread-btn" href={`${base}/messages?to=${encodeURIComponent(profile.userId)}`}>{ui.message}</Link>
                  <button
                    type="button"
                    className="nw-thread-btn"
                    disabled={busyUserId === profile.userId}
                    onClick={() => void changeFollow(profile, false)}
                  >
                    {ui.unfollow}
                  </button>
                </span>
              </li>
            ))}
          </ul>}
      </section>

      <section className="nw-sec2">
        <SectionHeading zh={ui.followersTitle} latin="Followers" locale={locale} aside={<span className="nw-m">{graph.followers.length}</span>} />
        {graph.followers.length === 0
          ? <EmptyState level={3} title={ui.followersEmpty} body={ui.followersEmptyHint} />
          : <ul className="nw-interaction-list">
            {graph.followers.map((profile) => (
              <li key={profile.userId} className="nw-interaction-row">
                <span className="nw-interaction-name">
                  <Link href={`${base}/authors/${encodeURIComponent(profile.userId)}`}>{profile.displayName}</Link>
                  <span className="nw-m">{ui.followerCount(profile.followerCount)}</span>
                </span>
                <span className="nw-interaction-actions">
                  <Link className="nw-thread-btn" href={`${base}/messages?to=${encodeURIComponent(profile.userId)}`}>{ui.message}</Link>
                  {profile.isFollowing ? null : (
                    <button
                      type="button"
                      className="nw-thread-btn"
                      disabled={busyUserId === profile.userId}
                      onClick={() => void changeFollow(profile, true)}
                    >
                      {ui.followBack}
                    </button>
                  )}
                </span>
              </li>
            ))}
          </ul>}
      </section>

      <section className="nw-sec2">
        <SectionHeading zh={ui.commentsTitle} latin="Your comments" locale={locale} aside={<span className="nw-m">{comments.comments.length}</span>} />
        {commentProblem ? <p className="nw-m nw-compose-error" role="alert">{commentProblem}</p> : null}
        {comments.comments.length === 0
          ? <EmptyState level={3} title={ui.commentsEmpty} body={ui.commentsEmptyHint} />
          : <ul className="nw-interaction-list">
            {comments.comments.map((comment) => (
              <li key={comment.id} className="nw-interaction-row nw-interaction-comment">
                <span className="nw-interaction-name">
                  <Link href={commentWorkHref(comment, locale)}>
                    {commentWorkLabel(comment, ui)}
                  </Link>
                  <span className="nw-m">
                    {dateLabel(comment.createdAt, locale)}
                    {comment.editedAt ? ` · ${ui.commentEdited}` : ""}
                    {comment.articleStatus === "deleted" ? ` · ${ui.commentDeletedWork}` : ""}
                  </span>
                  <span className="nw-interaction-excerpt">{commentExcerpt(comment.content)}</span>
                </span>
                <span className="nw-interaction-actions">
                  <button
                    type="button"
                    className="nw-thread-btn"
                    disabled={deletingCommentId === comment.id}
                    onClick={() => void deleteComment(comment)}
                  >
                    {deletingCommentId === comment.id ? ui.commentDeleting : ui.commentDelete}
                  </button>
                </span>
              </li>
            ))}
          </ul>}
      </section>
    </main>
  );
}

