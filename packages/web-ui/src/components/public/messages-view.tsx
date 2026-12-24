import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "@/lib/framework/link.tsx";
import type { Locale } from "@/lib/content.ts";
import { getUi } from "@/lib/ui-copy.ts";
import { apiErrorCode } from "@/lib/api-error.ts";
import { EmptyState, PageIntro } from "@/components/ui/parts.tsx";
import { StartConversation } from "@/components/public/start-conversation.tsx";
import { MessagingActorNotice, useMessagingActor } from "@/components/public/messaging-controls.tsx";
import { ReceivingPreferences } from "@/components/public/receiving-preferences.tsx";
import { ChatInboxToolbar } from "@/components/messaging/chat-inbox-toolbar.tsx";
import { ChatInboxRow } from "@/components/messaging/chat-inbox-row.tsx";
import {
  computeInboxSignature,
  enrichInboxRows,
  filterAndSortInbox,
  summarizeInbox,
  type InboxConversationRow,
  type InboxFilterTab,
  type InboxParticipantProfile,
  type InboxSortMode,
} from "@/lib/messaging/inbox-model.ts";
import {
  createLiveSyncController,
  type LiveSyncSnapshot,
} from "@/lib/messaging/live-sync.ts";
import { readInteractionGraph } from "@/lib/interaction-lists.ts";
import { summarizeFollowGraph } from "@/lib/social/relationship-state.ts";

/**
 * 私信收件箱 — the read half of messages (#198) + Round 7 live sync, search,
 * mutual-follow enrichment, and v3 "铅字与朱印" inbox polish.
 */

type ConversationRow = {
  id: string;
  participantIds: readonly string[];
  unreadCount: number;
  lastActivityAt: string;
  lastMessageBody: string;
  lastMessageSenderId: string;
  lastMessageRevokedAt?: string | null;
};
type InboxState =
  | { kind: "loading" }
  | { kind: "signed-out" }
  | { kind: "ready"; rows: ConversationRow[] }
  | { kind: "failed" };
const INBOX_LIMIT = 50;

const INITIAL_SYNC_SNAPSHOT: LiveSyncSnapshot = {
  status: "idle",
  pollCount: 0,
  successCount: 0,
  errorCount: 0,
  consecutiveErrors: 0,
  consecutiveNoChange: 0,
  currentIntervalMs: 6_000,
  lastSyncedAt: null,
  lastErrorAt: null,
};

export function MessagesView({ locale, initialRecipient = "" }: { locale: Locale; initialRecipient?: string }) {
  const ui = getUi(locale).messages;
  const actor = useMessagingActor();
  const viewerId = actor.id;
  const [loaded, setLoaded] = useState<{ epoch: number; state: InboxState }>({ epoch: -1, state: { kind: "loading" } });
  const state: InboxState = useMemo(
    () => (loaded.epoch === actor.epoch ? loaded.state : { kind: "loading" }),
    [loaded, actor.epoch],
  );
  const [tab, setTab] = useState<InboxFilterTab>("all");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<InboxSortMode>("recent");
  const [profilesById, setProfilesById] = useState<ReadonlyMap<string, InboxParticipantProfile>>(() => new Map());
  const [mutualIds, setMutualIds] = useState<ReadonlySet<string>>(() => new Set());
  const [syncSnapshot, setSyncSnapshot] = useState<LiveSyncSnapshot>(INITIAL_SYNC_SNAPSHOT);
  const generation = useRef(0);
  const signatureRef = useRef("");
  const syncRef = useRef<ReturnType<typeof createLiveSyncController> | null>(null);
  const privacy = actor.privacy;

  const hydrateParticipantGraph = useCallback(async () => {
    try {
      const q = `?locale=${encodeURIComponent(locale)}&limit=100`;
      const [followingRes, followersRes] = await Promise.all([
        fetch(`/api/authoring/interactions/following${q}`, {
          headers: { accept: "application/json" },
          credentials: "same-origin",
          cache: "no-store",
        }),
        fetch(`/api/authoring/interactions/followers${q}`, {
          headers: { accept: "application/json" },
          credentials: "same-origin",
          cache: "no-store",
        }),
      ]);
      if (!followingRes.ok || !followersRes.ok) return;
      const [followingPayload, followersPayload]: [unknown, unknown] = await Promise.all([
        followingRes.json().catch(() => null),
        followersRes.json().catch(() => null),
      ]);
      const graph = readInteractionGraph(followingPayload, followersPayload);
      if (!graph) return;
      const summary = summarizeFollowGraph(graph);
      const nextProfiles = new Map<string, InboxParticipantProfile>();
      for (const entry of [...graph.following, ...graph.followers]) {
        nextProfiles.set(entry.userId, {
          id: entry.userId,
          displayName: entry.displayName,
          username: entry.userId,
          isMutual: summary.mutualIds.has(entry.userId),
        });
      }
      setProfilesById(nextProfiles);
      setMutualIds(summary.mutualIds);
    } catch {
      // Enrichment is best-effort; inbox rows fall back to participant IDs.
    }
  }, [locale]);

  const load = useCallback(async (options?: { silent?: boolean }): Promise<{ ok: boolean; changed: boolean }> => {
    const lease = privacy.beginRead();
    if (!lease) return { ok: false, changed: false };
    const mine = ++generation.current;
    // Store the generation with its payload: a deferred React update cannot
    // relabel an old response with the epoch of a later successful check.
    const setState = (next: InboxState) => setLoaded({ epoch: lease.epoch, state: next });
    if (!options?.silent) setState({ kind: "loading" });
    try {
      const response = await fetch(`/api/authoring/inbox?limit=${INBOX_LIMIT}`, {
        headers: lease.headers,
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        signal: lease.signal,
      });
      if (mine !== generation.current || !lease.current()) return { ok: false, changed: false };
      if (response.status === 401) {
        setState({ kind: "signed-out" });
        lease.fail("unauthenticated");
        return { ok: false, changed: false };
      }
      if (response.status === 409) {
        const payload: unknown = await response.json().catch(() => null);
        if (mine !== generation.current || !lease.current()) return { ok: false, changed: false };
        if (apiErrorCode(payload) === "ACCOUNT_CHANGED") lease.fail("account-changed");
        else if (!options?.silent) setState({ kind: "failed" });
        return { ok: false, changed: false };
      }
      if (!response.ok) {
        if (!options?.silent) setState({ kind: "failed" });
        return { ok: false, changed: false };
      }
      const payload: unknown = await response.json().catch(() => null);
      if (mine !== generation.current || !lease.current()) return { ok: false, changed: false };
      const rows = readInbox(payload);
      if (rows === null) {
        if (!options?.silent) setState({ kind: "failed" });
        return { ok: false, changed: false };
      }
      const nextSignature = computeInboxSignature(rows);
      const changed = nextSignature !== signatureRef.current;
      signatureRef.current = nextSignature;
      setState({ kind: "ready", rows });
      return { ok: true, changed };
    } catch {
      if (mine === generation.current && lease.current() && !options?.silent) setState({ kind: "failed" });
      return { ok: false, changed: false };
    } finally { lease.finish(); }
  }, [privacy]);

  useEffect(() => {
    if (actor.readable) {
      void load();
      void hydrateParticipantGraph();
    } else {
      signatureRef.current = "";
      setLoaded({ epoch: actor.epoch, state: { kind: "loading" } });
    }
    return () => { generation.current += 1; };
  }, [load, hydrateParticipantGraph, actor.readable, actor.epoch]);

  useEffect(() => {
    if (!actor.readable) {
      syncRef.current?.stop();
      syncRef.current = null;
      return;
    }
    const controller = createLiveSyncController(
      async () => load({ silent: true }),
      {
        baseIntervalMs: 6_000,
        maxIdleIntervalMs: 30_000,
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
  }, [actor.readable, load]);

  const enrichedRows = useMemo(() => {
    if (state.kind !== "ready") return [];
    return enrichInboxRows({
      rows: state.rows,
      viewerId,
      locale,
      profiles: profilesById,
      mutualUserIds: mutualIds,
    });
  }, [state, viewerId, locale, profilesById, mutualIds]);

  const summary = useMemo(() => summarizeInbox(enrichedRows), [enrichedRows]);

  const visibleRows = useMemo(
    () => filterAndSortInbox({ rows: enrichedRows, tab, query, sort }),
    [enrichedRows, tab, query, sort],
  );

  const signInHref = `/sign-in?next=${encodeURIComponent(locale === "zh-CN" ? "/messages" : `/${locale}/messages`)}`;
  function body() {
    if (!actor.readable) return <MessagingActorNotice actor={actor} locale={locale} signInHref={signInHref} />;
    if (state.kind === "loading") return <p className="nw-m nw-thread-note">{ui.loading}</p>;
    if (state.kind === "signed-out") {
      return <EmptyState title={ui.signIn} body={ui.intro} href={signInHref} action={getUi(locale).reader.saveSignInAction} />;
    }
    if (state.kind === "failed") {
      return <div className="nw-thread-note" role="alert">
        <p>{ui.failed}</p>
        <button type="button" className="nw-thread-btn" onClick={() => void load()}>{ui.retry}</button>
      </div>;
    }
    if (state.rows.length === 0) return <EmptyState title={ui.empty} body={ui.emptyHint} />;
    return <p className="nw-m nw-thread-intro">{ui.intro}</p>;
  }
  return (
    <main id="top" tabIndex={-1} lang={locale} className="nw-w">
      {locale === "en"
        ? <PageIntro kicker={ui.eyebrow} title={ui.title} />
        : <PageIntro kicker={ui.title} title={ui.eyebrow} latin="Inbox" />}
      {body()}
      {actor.readable ? <MessagingActorNotice actor={actor} locale={locale} signInHref={signInHref} /> : null}
      {/* The receiving preference is the account's own, not the inbox's: it
          decides what may reach this account at all (ADR 0070 §3). */}
      {actor.readable ? <ReceivingPreferences locale={locale} actor={actor} /> : null}
      {/* Keep the controller and its navigation guard mounted when history is concealed. */}
      <StartConversation locale={locale} initialRecipient={initialRecipient} actor={actor} visible={actor.readable && state.kind === "ready"} />
      {actor.readable && state.kind === "ready" && state.rows.length > 0 ? (
        <>
          <ChatInboxToolbar
            locale={locale}
            summary={summary}
            tab={tab}
            onTabChange={setTab}
            query={query}
            onQueryChange={setQuery}
            sort={sort}
            onSortChange={setSort}
            syncSnapshot={syncSnapshot}
            onRefresh={() => {
              if (syncRef.current) void syncRef.current.triggerNow();
              else void load();
            }}
          />
          {visibleRows.length === 0 ? (
            <p className="nw-m nw-thread-note">
              {locale === "en" ? "No matching conversations." : "没有符合当前筛选条件的会话。"}
            </p>
          ) : (
            <div className="nw-chat-inbox-list">
              {visibleRows.map((item) => {
                const row = item.row;
                const others = row.participantIds.filter((id) => id !== viewerId);
                const unreadText = row.unreadCount > 0 ? ui.unread(row.unreadCount) : ui.none;
                return (
                  <ChatInboxRow
                    key={row.id}
                    item={{
                      ...item,
                      primaryLabel: item.primaryLabel || (others.length > 0 ? others.join("、") : ui.you),
                    }}
                    locale={locale}
                    unreadLabel={() => unreadText}
                    noneLabel={ui.none}
                    participantsLabel={ui.participants}
                  />
                );
              })}
            </div>
          )}
        </>
      ) : null}
    </main>
  );
}

/**
 * Read the inbox payload.
 */
function readInbox(payload: unknown): InboxConversationRow[] | null {
  if (typeof payload !== "object" || payload === null) return null;
  const data = (payload as { data?: unknown }).data;
  if (!Array.isArray(data)) return null;
  const rows: ConversationRow[] = [];
  for (const entry of data) {
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    if (typeof record.id !== "string") continue;
    const participants = Array.isArray(record.participantIds)
      ? record.participantIds.filter((id): id is string => typeof id === "string")
      : [];
    const lastMessage = typeof record.lastMessage === "object" && record.lastMessage !== null
      ? (record.lastMessage as Record<string, unknown>)
      : {};
    rows.push({
      id: record.id, participantIds: participants,
      unreadCount: typeof record.unreadCount === "number" && record.unreadCount >= 0 ? record.unreadCount : 0,
      lastActivityAt: typeof record.lastActivityAt === "string" ? record.lastActivityAt : "",
      lastMessageBody: typeof lastMessage.body === "string" ? lastMessage.body : "",
      lastMessageSenderId: typeof lastMessage.senderId === "string" ? lastMessage.senderId : "",
      lastMessageRevokedAt: typeof lastMessage.revokedAt === "string" ? lastMessage.revokedAt : null,
    });
  }
  if (data.length > 0 && rows.length === 0) return null;
  return rows;
}
