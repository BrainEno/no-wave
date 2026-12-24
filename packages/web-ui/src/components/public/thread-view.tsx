import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "@/lib/framework/link.tsx";
import type { Locale } from "@/lib/content.ts";
import { getUi } from "@/lib/ui-copy.ts";
import { apiErrorCode } from "@/lib/api-error.ts";
import type { MessagingController } from "@/lib/messaging-intent.ts";
import { MessagingActorNotice, MessagingPendingGuard, useMessagingActor, useMessagingWrite } from "@/components/public/messaging-controls.tsx";
import { PageIntro } from "@/components/ui/parts.tsx";
import { MarkConversationRead } from "@/components/public/mark-conversation-read.tsx";
import { ChatMessageList } from "@/components/messaging/chat-message-list.tsx";
import { ChatComposer } from "@/components/messaging/chat-composer.tsx";
import { ChatSearchNavigator } from "@/components/messaging/chat-search-navigator.tsx";
import { ChatExportButton } from "@/components/messaging/chat-export-button.tsx";
import { searchThreadMessages, stepSearchMatchIndex } from "@/lib/messaging/message-search.ts";
import {
  buildThreadTimeline,
  mergeIncomingMessages,
  type ThreadMessageRecord,
} from "@/lib/messaging/thread-model.ts";
import {
  clearChatDraft,
  readChatDraft,
  writeChatDraft,
} from "@/lib/messaging/draft-store.ts";
import {
  createLiveSyncController,
  formatSyncStatusLabel,
  type LiveSyncSnapshot,
} from "@/lib/messaging/live-sync.ts";

/**
 * 私信线程 — one conversation's messages (#198).
 *
 * Four states, and the interesting one is the third:
 *
 *   - **401** — signed out. Sign-in link.
 *   - **404** — no such conversation *or* not a member. The API deliberately
 *     makes these indistinguishable, and so does this view: saying "you are not
 *     part of this" would confirm the conversation exists to anyone holding its
 *     id. It is also not a failure — retrying will not help.
 *   - **403 on the message list** — the API's own asymmetry: the header hides
 *     membership, the message list does not. Rendered as "not found or not
 *     yours" for the reader, because that is what it means to them, without
 *     pretending the API answered 404.
 *   - **failed** — the read broke. Say so, offer a retry.
 *
 * Paging walks *backwards*: the API returns the newest page first and takes a
 * `before` cursor for everything older. So the list renders in the order it
 * arrives (oldest at the top of the page) and "older" prepends.
 *
 * Each attempted reply retains its key and body until it succeeds or the
 * reader explicitly abandons it. A lost response is not proof of failure.
 */

type Message = {
  id: string;
  senderId: string;
  body: string;
  createdAt: string;
  /**
   * When the author withdrew this message, or `null` for a message as written
   * (ADR 0070 §6). A withdrawn message is read as an **empty body plus this
   * marker** — the database holds a tombstone text, but a client never has to
   * recognise a magic string to know the message is gone.
   */
  revokedAt: string | null;
  replyToMessageId?: string | null;
  quotedMessageId?: string | null;
};

type ThreadState =
  | { kind: "loading" }
  | { kind: "signed-out" }
  | { kind: "missing" }
  | { kind: "ready"; messages: Message[]; more: boolean; cursor: string | null }
  | { kind: "failed" };

const PAGE_SIZE = 100;

export function ThreadView({
  locale,
  conversationId,
}: {
  locale: Locale;
  conversationId: string;
}) {
  const ui = getUi(locale).messages;
  const [loaded, setLoaded] = useState<{ epoch: number; state: ThreadState }>({ epoch: -1, state: { kind: "loading" } });
  const [loadingOlder, setLoadingOlder] = useState(false);
  const actor = useMessagingActor();
  const viewerId = actor.id;
  const privacy = actor.privacy;
  const currentId = actor.currentId;
  // The state is memoized because a callback below reads it: a fresh object on
  // every render would rebuild that callback on every render too.
  const state: ThreadState = useMemo(
    () => (loaded.epoch === actor.epoch ? loaded.state : { kind: "loading" }),
    [loaded, actor.epoch],
  );
  const [draft, setDraft] = useState("");
  const [replyTarget, setReplyTarget] = useState<ThreadMessageRecord | null>(null);
  const [draftRestored, setDraftRestored] = useState(false);
  const [threadQuery, setThreadQuery] = useState("");
  const [activeMatchIndex, setActiveMatchIndex] = useState(0);
  const [syncSnapshot, setSyncSnapshot] = useState<LiveSyncSnapshot>({
    status: "idle",
    pollCount: 0,
    successCount: 0,
    errorCount: 0,
    consecutiveErrors: 0,
    consecutiveNoChange: 0,
    currentIntervalMs: 4_000,
    lastSyncedAt: null,
    lastErrorAt: null,
  });
  const syncRef = useRef<ReturnType<typeof createLiveSyncController> | null>(null);
  const [withdrawing, setWithdrawing] = useState<string | null>(null);
  const [withdrawProblem, setWithdrawProblem] = useState<"failed" | "closed" | "missing" | "signed-out" | null>(null);
  const [blocking, setBlocking] = useState(false);
  const [blockProblem, setBlockProblem] = useState<"failed" | null>(null);
  const [blocked, setBlocked] = useState(false);
  /** The people this account has blocked, as the server records them (ADR 0070 §2). */
  const [blockedUsers, setBlockedUsers] = useState<string[]>([]);
  const { controller: write, snapshot: writeState } = useMessagingWrite({ kind: "reply", conversationId }, privacy);
  // Keep the original explicit read intent even while private history is hidden.
  const readWriter = useMessagingWrite({ kind: "read", conversationId }, privacy);
  const sending = writeState.busy;
  const problem = writeState.problem;
  const sendError = problem === null ? "none" : problem === "account-changed" || problem === "unauthenticated" ? "signed-out"
    : problem === "invalid" || problem === "missing" ? "invalid" : problem === "changed" || problem === "conflict" || problem === "too-long" ? problem : "failed";
  const generation = useRef(0);

  const load = useCallback(
    async (before: string | null, prepend: boolean) => {
      const lease = privacy.beginRead();
      if (!lease) return;
      const mine = ++generation.current;
      const setState = (next: ThreadState | ((previous: ThreadState) => ThreadState)) => setLoaded((previous) => {
        if (mine !== generation.current || !privacy.accepts(lease.epoch)) return previous;
        const ownState: ThreadState = previous.epoch === lease.epoch ? previous.state : { kind: "loading" };
        return { epoch: lease.epoch, state: typeof next === "function" ? next(ownState) : next };
      });
      if (prepend) setLoadingOlder(true);
      else setState({ kind: "loading" });

      const query = `/api/authoring/inbox/${encodeURIComponent(conversationId)}/messages?limit=${PAGE_SIZE}${
        before === null ? "" : `&before=${encodeURIComponent(before)}`
      }`;
      try {
        const response = await fetch(query, {
          headers: lease.headers,
          credentials: "same-origin",
          cache: "no-store",
          redirect: "error",
          signal: lease.signal,
        });
        if (mine !== generation.current || !lease.current()) return;

        if (response.status === 401) {
          setState({ kind: "signed-out" });
          lease.fail("unauthenticated");
          return;
        }
        if (response.status === 409) {
          const payload: unknown = await response.json().catch(() => null);
          if (mine !== generation.current || !lease.current()) return;
          if (apiErrorCode(payload) === "ACCOUNT_CHANGED") lease.fail("account-changed");
          else setState({ kind: "failed" });
          return;
        }
        // 404 and 403 both mean "this is not yours to read". Neither is a
        // transient failure, so neither gets a retry button that would lie.
        if (response.status === 404 || response.status === 403) {
          setState({ kind: "missing" });
          return;
        }
        if (!response.ok) {
          setState({ kind: "failed" });
          return;
        }

        const payload: unknown = await response.json().catch(() => null);
        if (mine !== generation.current || !lease.current()) return;
        const page = readMessages(payload);
        if (page === null) {
          setState({ kind: "failed" });
          return;
        }

        setState((previous) => {
          if (prepend && previous.kind === "ready") {
            return { kind: "ready", messages: [...page, ...previous.messages], more: page.length === PAGE_SIZE, cursor: page[0]?.id ?? previous.cursor };
          }
          return { kind: "ready", messages: page, more: page.length === PAGE_SIZE, cursor: page[0]?.id ?? null };
        });
      } catch {
        if (mine === generation.current && lease.current()) setState({ kind: "failed" });
      } finally {
        if (mine === generation.current && lease.current()) setLoadingOlder(false);
        lease.finish();
      }
    },
    [conversationId, privacy],
  );

  useEffect(() => {
    if (!viewerId) return;
    const saved = readChatDraft(viewerId, conversationId);
    if (saved && saved.body.trim().length > 0) {
      setDraft(saved.body);
      setDraftRestored(true);
    } else {
      setDraftRestored(false);
    }
  }, [viewerId, conversationId]);

  const updateDraft = useCallback(
    (next: string) => {
      setDraft(next);
      setDraftRestored(false);
      write.dismissProblem();
      if (!viewerId) return;
      if (next.trim().length === 0) {
        clearChatDraft(viewerId, conversationId);
      } else {
        writeChatDraft(viewerId, conversationId, {
          body: next,
          replyToMessageId: replyTarget?.id ?? null,
        });
      }
    },
    [viewerId, conversationId, replyTarget, write],
  );

  useEffect(() => {
    if (actor.readable) void load(null, false);
    else { setLoaded({ epoch: actor.epoch, state: { kind: "loading" } }); setLoadingOlder(false); }
    return () => { generation.current += 1; };
  }, [load, actor.readable, actor.epoch]);

  useEffect(() => {
    if (!actor.readable) {
      syncRef.current?.stop();
      syncRef.current = null;
      return;
    }
    const controller = createLiveSyncController(
      async () => {
        const lease = privacy.beginRead();
        if (!lease) return { ok: false, changed: false };
        try {
          const response = await fetch(`/api/authoring/inbox/${encodeURIComponent(conversationId)}/messages?limit=${PAGE_SIZE}`, {
            headers: lease.headers,
            credentials: "same-origin",
            cache: "no-store",
            redirect: "error",
            signal: lease.signal,
          });
          if (!lease.current() || !response.ok) return { ok: false, changed: false };
          const payload: unknown = await response.json().catch(() => null);
          const page = readMessages(payload);
          if (!page || !lease.current()) return { ok: false, changed: false };
          let changed = false;
          setLoaded((previous) => {
            if (previous.epoch !== lease.epoch || previous.state.kind !== "ready") return previous;
            const merged = mergeIncomingMessages(previous.state.messages, page);
            if (merged.addedCount === 0 && merged.updatedCount === 0) return previous;
            changed = true;
            return { epoch: previous.epoch, state: { ...previous.state, messages: [...merged.messages] } };
          });
          return { ok: true, changed };
        } catch {
          return { ok: false, changed: false };
        } finally {
          lease.finish();
        }
      },
      {
        baseIntervalMs: 4_000,
        maxIdleIntervalMs: 24_000,
        maxErrorBackoffMs: 45_000,
        onStatusChange: (snap) => setSyncSnapshot(snap),
      },
    );
    syncRef.current = controller;
    controller.start();
    const onVisibility = () => {
      if (typeof document !== "undefined") {
        if (document.visibilityState === "hidden") controller.pause();
        else controller.resume(true);
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibility);
    }
    return () => {
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
      controller.stop();
      syncRef.current = null;
    };
  }, [actor.readable, conversationId, privacy]);

  const send = useCallback(async () => {
    const epoch = privacy.getSnapshot().epoch;
    const receipt = await write.attempt(draft, currentId());
    if (receipt?.kind !== "reply") return;
    const created = receipt.message;
    setDraft("");
    setReplyTarget(null);
    setDraftRestored(false);
    if (viewerId) clearChatDraft(viewerId, conversationId);
    if (!privacy.accepts(epoch)) return;
    setLoaded((previous) => {
      if (!privacy.accepts(epoch) || previous.epoch !== epoch || previous.state.kind !== "ready" || previous.state.messages.some((message) => message.id === created.id)) return previous;
      return { epoch, state: { ...previous.state, messages: [...previous.state.messages, created] } };
    });
  }, [write, draft, currentId, privacy, viewerId, conversationId]);

  /**
   * Withdraw one of your own messages (ADR 0070 §6).
   *
   * The request goes out with the read lease's headers, so it is fenced to the
   * account this page pinned — a withdrawal made for another account would be
   * the one write this screen must never perform by accident.
   *
   * The window is not decided here. The client clock and the server clock are
   * two clocks, and a button that vanishes at the wrong moment is worse than
   * an honest `409`: the server answers `MESSAGE_REVOKE_WINDOW_CLOSED`, and
   * that answer is shown as what it is.
   */
  const withdraw = useCallback(async (messageId: string) => {
    const lease = privacy.beginRead();
    if (!lease) return;
    const epoch = lease.epoch;
    setWithdrawing(messageId);
    setWithdrawProblem(null);
    try {
      const response = await fetch(
        `/api/authoring/inbox/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}/revoke`,
        {
          method: "POST",
          headers: { ...lease.headers, accept: "application/json" },
          credentials: "same-origin",
          cache: "no-store",
          redirect: "error",
          signal: lease.signal,
        },
      );
      if (!privacy.accepts(epoch)) return;
      if (response.status === 200) {
        const payload: unknown = await response.json().catch(() => null);
        const revokedAt = readRevokedAt(payload);
        if (revokedAt === null) { setWithdrawProblem("failed"); return; }
        setLoaded((previous) => {
          if (!privacy.accepts(epoch) || previous.epoch !== epoch || previous.state.kind !== "ready") return previous;
          return {
            epoch,
            state: {
              ...previous.state,
              messages: previous.state.messages.map((message) =>
                message.id === messageId ? { ...message, body: "", revokedAt } : message,
              ),
            },
          };
        });
        return;
      }
      if (response.status === 401) { lease.fail("unauthenticated"); setWithdrawProblem("signed-out"); return; }
      if (response.status === 404) { setWithdrawProblem("missing"); return; }
      if (response.status === 409) {
        const payload: unknown = await response.json().catch(() => null);
        setWithdrawProblem(apiErrorCode(payload) === "MESSAGE_REVOKE_WINDOW_CLOSED" ? "closed" : "failed");
        return;
      }
      setWithdrawProblem("failed");
    } catch {
      if (privacy.accepts(epoch)) setWithdrawProblem("failed");
    } finally {
      if (privacy.accepts(epoch)) setWithdrawing(null);
      lease.finish();
    }
  }, [conversationId, privacy]);

  /**
   * Block the other person in this conversation (ADR 0070 §2).
   *
   * A block is symmetric, so one button is enough: it stops messages both
   * ways and hides both sides' history. The server decides what it means; the
   * button only says "block this person".
   *
   * The other participant is whoever wrote a message here and is not the
   * reader — in a direct conversation that is exactly one person, and a
   * conversation with nobody else has nobody to block.
   */
  const block = useCallback(async () => {
    const lease = privacy.beginRead();
    if (!lease) return;
    const epoch = lease.epoch;
    const other = state.kind === "ready"
      ? state.messages.find((message) => message.senderId !== currentId())?.senderId
      : undefined;
    if (!other) { lease.finish(); return; }
    setBlocking(true);
    setBlockProblem(null);
    try {
      const response = await fetch("/api/authoring/blocks", {
        method: "POST",
        headers: { ...lease.headers, "content-type": "application/json", accept: "application/json" },
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        body: JSON.stringify({ userId: other }),
        signal: lease.signal,
      });
      if (!privacy.accepts(epoch)) return;
      if (!response.ok) { setBlockProblem("failed"); return; }
      setBlocked(true);
      setBlockedUsers((previous) => previous.includes(other) ? previous : [...previous, other]);
    } catch {
      if (privacy.accepts(epoch)) setBlockProblem("failed");
    } finally {
      if (privacy.accepts(epoch)) setBlocking(false);
      lease.finish();
    }
  }, [privacy, state, currentId]);

  /**
   * Lift the block on the other person (ADR 0070 §2).
   *
   * The record was never destroyed, so lifting it restores both sides at
   * once — there is nothing to rebuild. The reader is told what happened
   * rather than being left to guess whether the button worked.
   */
  const unblock = useCallback(async (userId: string) => {
    const lease = privacy.beginRead();
    if (!lease) return;
    const epoch = lease.epoch;
    setBlocking(true);
    setBlockProblem(null);
    try {
      const response = await fetch(`/api/authoring/blocks/${encodeURIComponent(userId)}`, {
        method: "DELETE",
        headers: { ...lease.headers, accept: "application/json" },
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        signal: lease.signal,
      });
      if (!privacy.accepts(epoch)) return;
      if (!response.ok) { setBlockProblem("failed"); return; }
      setBlockedUsers((previous) => previous.filter((id) => id !== userId));
      setBlocked(false);
    } catch {
      if (privacy.accepts(epoch)) setBlockProblem("failed");
    } finally {
      if (privacy.accepts(epoch)) setBlocking(false);
      lease.finish();
    }
  }, [privacy]);

  /**
   * Read the block list, so the thread knows the state it is in.
   *
   * A block made in another tab — or before this page was opened — is a fact
   * the server holds, and the view has to ask for it rather than assume the
   * conversation was never blocked. The answer is a list of ids; everything
   * else about the other party stays where it belongs, on the server.
   */
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const response = await fetch("/api/authoring/blocks", {
          credentials: "same-origin",
          cache: "no-store",
          redirect: "error",
        });
        if (!active) return;
        if (!response.ok) return;
        const payload: unknown = await response.json().catch(() => null);
        const data = typeof payload === "object" && payload !== null && "data" in payload
          ? (payload as { data: unknown }).data
          : null;
        if (!Array.isArray(data)) return;
        const ids = data
          .map((entry) => (typeof entry === "object" && entry !== null && "blockedId" in entry
            ? (entry as { blockedId: unknown }).blockedId
            : undefined))
          .filter((id): id is string => typeof id === "string" && id.length > 0);
        if (active) setBlockedUsers(ids);
      } catch {
        // A block list that cannot be read is not a reason to hide the
        // conversation; the server still enforces whatever is blocked.
      }
    })();
    return () => { active = false; };
  }, []);

  // The other party in this conversation, if the thread has named one.
  const otherParticipant = state.kind === "ready"
    ? state.messages.find((message) => message.senderId !== currentId())?.senderId
    : undefined;
  const blockedOther = otherParticipant !== undefined && blockedUsers.includes(otherParticipant);

  const backHref = `${locale === "zh-CN" ? "" : `/${locale}`}/messages`;

  const composer = (
    <>
      <MessagingActorNotice actor={actor} locale={locale} />
      <ChatComposer
        locale={locale}
        draft={draft}
        onDraftChange={updateDraft}
        onSubmit={() => { void send(); }}
        sending={sending}
        disabled={!viewerId}
        replyTarget={replyTarget}
        replyAuthorLabel={replyTarget ? (replyTarget.senderId === viewerId ? ui.you : replyTarget.senderId) : ""}
        onClearReply={() => setReplyTarget(null)}
        label={ui.compose}
        placeholder={ui.placeholder}
        submitLabel={ui.send}
        sendingLabel={ui.sending}
        draftRestored={draftRestored}
      />
      <div className="nw-compose-actions">
        {sendError === "failed" ? (
          <p className="nw-m nw-compose-error" role="alert">{ui.sendFailed}{" "}
            <button type="button" className="nw-compose-retry" onClick={() => void send()}>{ui.sendRetry}</button>
          </p>
        ) : null}
        {sendError === "too-long" ? <p className="nw-m nw-compose-error" role="alert">{ui.sendTooLong}</p> : null}
        {sendError === "invalid" ? <p className="nw-m nw-compose-error" role="alert">{ui.sendInvalid}</p> : null}
        {sendError === "signed-out" ? (
          <p className="nw-m nw-compose-error" role="alert">{ui.sendSignIn}{" "}
            <Link target="_blank" rel="noopener noreferrer" href={`/sign-in?next=${encodeURIComponent(`${backHref}/${conversationId}`)}`}>
              {getUi(locale).reader.saveSignInAction}
            </Link>
          </p>
        ) : null}
        {sendError === "changed" || sendError === "conflict" ? (
          <div className="nw-m nw-compose-error" role="alert">
            <p>{sendError === "changed" ? ui.sendChanged : ui.sendConflict}</p>
            {sendError === "changed" ? (
              <button type="button" className="nw-compose-retry" onClick={() => {
                const original = write.getSnapshot().intent;
                if (original) setDraft(original.value);
                write.dismissProblem();
              }}>{ui.restoreMessage}</button>
            ) : null}
          </div>
        ) : null}
        {writeState.intent && !sending ? <button type="button" className="nw-compose-retry" onClick={() => write.discard()}>{ui.discardPending}</button> : null}
      </div>
    </>
  );

  if (!actor.readable) {
    return <main id="top" tabIndex={-1} lang={locale} className="nw-w">
      <Shell ui={ui} backHref={backHref} locale={locale} controller={write}>
        <MessagingActorNotice actor={actor} locale={locale} signInHref={`/sign-in?next=${encodeURIComponent(`${backHref}/${conversationId}`)}`} />
      </Shell>
    </main>;
  }

  if (state.kind === "loading") {
    return <main id="top" tabIndex={-1} lang={locale} className="nw-w"><Shell ui={ui} backHref={backHref} locale={locale} controller={write}><p className="nw-m nw-thread-note">{ui.threadLoading}</p></Shell></main>;
  }

  if (state.kind === "signed-out") {
    return (
      <main id="top" tabIndex={-1} lang={locale} className="nw-w">
        <Shell ui={ui} backHref={backHref} locale={locale} controller={write}>
          <p className="nw-m nw-thread-note">
            {ui.signIn}{" "}
            <Link href={`/sign-in?next=${encodeURIComponent(`${backHref}/${conversationId}`)}`}>
              {getUi(locale).reader.saveSignInAction}
            </Link>
          </p>
        </Shell>
      </main>
    );
  }

  if (state.kind === "missing") {
    return (
      <main id="top" tabIndex={-1} lang={locale} className="nw-w">
        <Shell ui={ui} backHref={backHref} locale={locale} controller={write}>
          {/* No retry: this is an answer, not a failure. */}
          <p className="nw-m nw-thread-note" role="status">{ui.conversationMissing}</p>
        </Shell>
      </main>
    );
  }

  if (state.kind === "failed") {
    return (
      <main id="top" tabIndex={-1} lang={locale} className="nw-w">
        <Shell ui={ui} backHref={backHref} locale={locale} controller={write}>
          <div className="nw-thread-note" role="alert">
            <p>{ui.threadFailed}</p>
            <button type="button" className="nw-thread-btn" onClick={() => void load(null, false)}>{ui.retry}</button>
          </div>
        </Shell>
      </main>
    );
  }

  if (state.messages.length === 0) {
    return (
      <main id="top" tabIndex={-1} lang={locale} className="nw-w">
        <Shell ui={ui} backHref={backHref} locale={locale} controller={write}>
          <p className="nw-m nw-thread-note">{ui.threadEmpty}</p>
          {composer}
        </Shell>
      </main>
    );
  }

  return (
    <main id="top" tabIndex={-1} lang={locale} className="nw-w">
      <Shell ui={ui} backHref={backHref} locale={locale} controller={write}>
        <div className="nw-thread">
          {/* The block is a server-enforced decision, and the button is only
              the way to ask for it (ADR 0070 §2). */}
          <div className="nw-m nw-thread-safety">
            {blocked || blockedOther
              ? <>
                  <span className="nw-thread-hint" role="status">{ui.blocked}</span>
                  {otherParticipant ? (
                    <button
                      type="button"
                      className="nw-thread-btn"
                      disabled={blocking}
                      data-thread-unblock={otherParticipant}
                      onClick={() => void unblock(otherParticipant)}
                    >
                      {ui.unblock}
                    </button>
                  ) : null}
                </>
              : <button type="button" className="nw-thread-btn" disabled={blocking} onClick={() => void block()}>
                  {blocking ? ui.blocking : ui.block}
                </button>}
            <span className="nw-thread-hint">{ui.blockHint}</span>
            {blockProblem !== null ? <span className="nw-compose-error" role="alert">{ui.blockFailed}</span> : null}
          </div>
          {state.more ? (
            <div className="nw-thread-more">
              <button
                type="button"
                className="nw-thread-btn"
                disabled={loadingOlder}
                onClick={() => void load(state.cursor, true)}
              >
                {loadingOlder ? ui.threadLoading : ui.older}
              </button>
            </div>
          ) : (
            <p className="nw-m nw-thread-end">{ui.oldest}</p>
          )}
          {(() => {
            const searchResult = searchThreadMessages(state.messages, { query: threadQuery });
            const safeMatchIndex = searchResult.matches.length === 0
              ? 0
              : Math.min(activeMatchIndex, searchResult.matches.length - 1);
            const jumpToMatch = (nextIndex: number) => {
              setActiveMatchIndex(nextIndex);
              const match = searchResult.matches[nextIndex];
              if (match && typeof document !== "undefined") {
                document.getElementById(`chat-msg-${match.messageId}`)?.scrollIntoView({
                  behavior: "smooth",
                  block: "center",
                });
              }
            };
            const filtered = threadQuery.trim()
              ? state.messages.filter((m) => searchResult.matchedIds.has(m.id))
              : state.messages;
            const entries = buildThreadTimeline({
              messages: filtered,
              viewerId,
              locale,
            });
            return (
              <>
                <div className="nw-chat-thread-bar">
                  <ChatSearchNavigator
                    locale={locale}
                    query={threadQuery}
                    result={searchResult}
                    activeIndex={safeMatchIndex}
                    onQueryChange={(next) => {
                      setThreadQuery(next);
                      setActiveMatchIndex(0);
                    }}
                    onStep={(dir) => {
                      const nextIdx = stepSearchMatchIndex(safeMatchIndex, searchResult.matches.length, dir);
                      if (nextIdx >= 0) jumpToMatch(nextIdx);
                    }}
                    onClear={() => {
                      setThreadQuery("");
                      setActiveMatchIndex(0);
                    }}
                  />
                  <ChatExportButton conversationId={conversationId} messages={state.messages} viewerId={viewerId} locale={locale} />
                  <span className="nw-m nw-chat-sync-status">
                    <span className={`nw-sync-dot is-${syncSnapshot.status}`} aria-hidden="true" />
                    {formatSyncStatusLabel(locale, syncSnapshot)}
                  </span>
                </div>
            return (
              <ChatMessageList
                entries={entries}
                locale={locale}
                senderLabels={new Map()}
                withdrawingId={withdrawing}
                onReplyTo={(msg) => setReplyTarget(msg)}
                onWithdraw={(id) => { void withdraw(id); }}
                onJumpToMessage={(id) => {
                  const target = typeof document !== "undefined" ? document.getElementById(`msg-${id}`) : null;
                  target?.scrollIntoView({ behavior: "smooth", block: "center" });
                }}
                withdrawButtonLabel={withdrawing ? ui.withdrawing : ui.withdraw}
                withdrawnNotice={ui.withdrawn}
                youLabel={ui.you}
              />
              </>
            );
          })()}
          {withdrawProblem !== null ? (
            <p className="nw-m nw-compose-error" role="alert">
              {withdrawProblem === "closed" ? ui.withdrawClosed
                : withdrawProblem === "missing" ? ui.withdrawMissing
                : withdrawProblem === "signed-out" ? ui.withdrawSignIn
                : ui.withdrawFailed}
            </p>
          ) : null}
        </div>
        <MarkConversationRead key={conversationId} locale={locale} conversationId={conversationId} actor={actor} writer={readWriter} />
        {composer}
      </Shell>
    </main>
  );
}

function Shell({
  ui,
  backHref,
  locale,
  controller,
  children,
}: {
  ui: ReturnType<typeof getUi>["messages"];
  backHref: string;
  locale: Locale;
  controller: MessagingController;
  children: React.ReactNode;
}) {
  return (
    <>
      <PageIntro kicker={ui.eyebrow} title={ui.title} latin={locale === "en" ? undefined : "Conversation"} />
      <Link className="nw-m nw-thread-back" href={backHref}>← {ui.back}</Link>
      <div lang={locale}>{children}</div>
      <MessagingPendingGuard controller={controller} locale={locale} />
    </>
  );
}

/**
 * The withdrawal time of a withdrawn message.
 *
 * `null` means "the answer was not a withdrawn message" — which is a failure
 * here, not an empty message. The API answers an empty body plus `revokedAt`
 * for a withdrawn message, and a reply without that marker is a reply this
 * screen cannot trust.
 */
function readRevokedAt(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null) return null;
  const data = (payload as { data?: unknown }).data;
  if (typeof data !== "object" || data === null) return null;
  const revokedAt = (data as { revokedAt?: unknown }).revokedAt;
  return typeof revokedAt === "string" && revokedAt.length > 0 ? revokedAt : null;
}

/**
 * Read a message page.
 *
 * The API returns the newest page in ascending order; a malformed entry is
 * dropped rather than rendered as an empty bubble, and a page that was entirely
 * malformed is a failed read rather than an empty conversation — telling a
 * reader "no messages yet" when the parse broke would be a lie about their
 * correspondence.
 */
function readMessages(payload: unknown): Message[] | null {
  if (typeof payload !== "object" || payload === null) return null;
  const data = (payload as { data?: unknown }).data;
  if (!Array.isArray(data)) return null;

  const messages: Message[] = [];
  for (const entry of data) {
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    if (typeof record.id !== "string" || typeof record.body !== "string") continue;
    messages.push({
      id: record.id,
      senderId: typeof record.senderId === "string" ? record.senderId : "",
      body: record.body,
      createdAt: typeof record.createdAt === "string" ? record.createdAt : "",
      // A withdrawn message is read as an empty body plus this marker; the
      // tombstone text the database holds never reaches the browser.
      revokedAt: typeof record.revokedAt === "string" && record.revokedAt.length > 0 ? record.revokedAt : null,
      replyToMessageId: typeof record.replyToMessageId === "string" ? record.replyToMessageId : null,
      quotedMessageId: typeof record.quotedMessageId === "string" ? record.quotedMessageId : null,
    });
  }
  if (data.length > 0 && messages.length === 0) return null;
  return messages;
}
