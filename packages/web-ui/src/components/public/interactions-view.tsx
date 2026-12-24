import { useCallback, useEffect, useRef, useState } from "react";
import { InteractionsTabs } from "@/components/social/interactions-tabs.tsx";
import { SocialProfileCard } from "@/components/social/social-profile-card.tsx";
import { SocialFollowBackBanner } from "@/components/social/social-follow-back-banner.tsx";
import { SocialStatsStrip } from "@/components/social/social-stats-strip.tsx";
import {
  computeMutualGraphMetrics,
  rankFollowBackSuggestions,
} from "@/lib/social/mutual-graph-analytics.ts";
import {
  applyFollowMutationToGraph,
  summarizeFollowGraph,
} from "@/lib/social/relationship-state.ts";
import {
  filterAndSortProfiles,
  filterInteractionComments,
  type InteractionsTab,
  type ProfileSortMode,
} from "@/lib/social/interactions-filter.ts";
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
  const [activeTab, setActiveTab] = useState<InteractionsTab>("mutuals");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<ProfileSortMode>("recent");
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
            graph: applyFollowMutationToGraph(graph, target, follow),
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
  const graphSummary = summarizeFollowGraph(graph);
  const graphMetrics = computeMutualGraphMetrics(graph);
  const followBackSuggestions = rankFollowBackSuggestions(graph, 4);
  const followerIds = new Set(graph.followers.map((row) => row.userId));
  const filteredMutuals = filterAndSortProfiles({
    profiles: graphSummary.mutuals,
    query,
    sort,
    locale,
  });
  const filteredFollowing = filterAndSortProfiles({
    profiles: graph.following,
    query,
    sort,
    locale,
  });
  const filteredFollowers = filterAndSortProfiles({
    profiles: graph.followers,
    query,
    sort,
    locale,
  });
  const filteredComments = filterInteractionComments(comments.comments, query);
  const isEn = locale === "en";

  return (
    <main id="top" tabIndex={-1} lang={locale} className="nw-w">
      <PageIntro kicker={ui.eyebrow} title={ui.title} latin={locale === "en" ? undefined : "Interactions"} lede={ui.intro} />

      <SocialStatsStrip locale={locale} metrics={graphMetrics} commentCount={comments.comments.length} />

      <InteractionsTabs
        locale={locale}
        activeTab={activeTab}
        onTabChange={setActiveTab}
        counts={{
          mutuals: graphSummary.mutuals.length,
          following: graph.following.length,
          followers: graph.followers.length,
          comments: comments.comments.length,
        }}
        query={query}
        onQueryChange={setQuery}
        sort={sort}
        onSortChange={setSort}
      />

      <SocialFollowBackBanner
        locale={locale}
        metrics={graphMetrics}
        suggestions={followBackSuggestions}
        busyUserId={busyUserId}
        onFollowBack={(target) => void changeFollow(target, true)}
      />

      {followProblem ? <p className="nw-m nw-compose-error" role="alert">{followProblem}</p> : null}

      {activeTab === "mutuals" ? (
        <section className="nw-sec2" role="tabpanel" aria-label={isEn ? "Mutual follows" : "互相关注"}>
          <SectionHeading
            zh={isEn ? "Mutual follows" : "互相关注"}
            latin="Mutuals"
            locale={locale}
            aside={<span className="nw-m">{graphSummary.mutuals.length}</span>}
          />
          {graphSummary.mutuals.length === 0 ? (
            <EmptyState
              level={3}
              title={isEn ? "No mutual follows yet" : "还没有互相关注的读者或作者"}
              body={
                isEn
                  ? "When you and another reader follow each other, they appear here for quick messaging."
                  : "当你与某位作者或读者彼此关注后，对方会出现在这里，方便直接发私信交流。"
              }
            />
          ) : filteredMutuals.length === 0 ? (
            <p className="nw-m nw-thread-note">{isEn ? "No matching mutual follows." : "没有符合搜索条件的互关好友。"}</p>
          ) : (
            <div className="nw-social-grid">
              {filteredMutuals.map((profile) => (
                <SocialProfileCard
                  key={profile.userId}
                  profile={profile}
                  followsViewer={true}
                  locale={locale}
                  busy={busyUserId === profile.userId}
                  onToggleFollow={(target, next) => void changeFollow(target, next)}
                />
              ))}
            </div>
          )}
        </section>
      ) : null}

      {activeTab === "following" ? (
        <section className="nw-sec2" role="tabpanel" aria-label={ui.followingTitle}>
          <SectionHeading zh={ui.followingTitle} latin="Following" locale={locale} aside={<span className="nw-m">{graph.following.length}</span>} />
          {graph.following.length === 0 ? (
            <EmptyState level={3} title={ui.followingEmpty} body={ui.followingEmptyHint} />
          ) : filteredFollowing.length === 0 ? (
            <p className="nw-m nw-thread-note">{isEn ? "No matching accounts." : "没有符合搜索条件的关注对象。"}</p>
          ) : (
            <div className="nw-social-grid">
              {filteredFollowing.map((profile) => (
                <SocialProfileCard
                  key={profile.userId}
                  profile={profile}
                  followsViewer={followerIds.has(profile.userId)}
                  locale={locale}
                  busy={busyUserId === profile.userId}
                  onToggleFollow={(target, next) => void changeFollow(target, next)}
                />
              ))}
            </div>
          )}
        </section>
      ) : null}

      {activeTab === "followers" ? (
        <section className="nw-sec2" role="tabpanel" aria-label={ui.followersTitle}>
          <SectionHeading zh={ui.followersTitle} latin="Followers" locale={locale} aside={<span className="nw-m">{graph.followers.length}</span>} />
          {graph.followers.length === 0 ? (
            <EmptyState level={3} title={ui.followersEmpty} body={ui.followersEmptyHint} />
          ) : filteredFollowers.length === 0 ? (
            <p className="nw-m nw-thread-note">{isEn ? "No matching followers." : "没有符合搜索条件的关注者。"}</p>
          ) : (
            <div className="nw-social-grid">
              {filteredFollowers.map((profile) => (
                <SocialProfileCard
                  key={profile.userId}
                  profile={profile}
                  followsViewer={true}
                  locale={locale}
                  busy={busyUserId === profile.userId}
                  onToggleFollow={(target, next) => void changeFollow(target, next)}
                />
              ))}
            </div>
          )}
        </section>
      ) : null}

      {activeTab === "comments" ? (
        <section className="nw-sec2" role="tabpanel" aria-label={ui.commentsTitle}>
          <SectionHeading zh={ui.commentsTitle} latin="Your comments" locale={locale} aside={<span className="nw-m">{comments.comments.length}</span>} />
          {commentProblem ? <p className="nw-m nw-compose-error" role="alert">{commentProblem}</p> : null}
          {comments.comments.length === 0 ? (
            <EmptyState level={3} title={ui.commentsEmpty} body={ui.commentsEmptyHint} />
          ) : filteredComments.length === 0 ? (
            <p className="nw-m nw-thread-note">{isEn ? "No matching comments." : "没有符合搜索条件的评论。"}</p>
          ) : (
            <ul className="nw-interaction-list">
              {filteredComments.map((comment) => (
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
            </ul>
          )}
        </section>
      ) : null}
    </main>
  );
}
