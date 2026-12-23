import type { NotionJobsPersistencePort } from "./notion-durable-jobs.ts";
import type { ArticleCatalogueInput, ArticleCataloguePage, ArticleCatalogueEditionsInput, ArticleCatalogueEntry } from "../domain/article-catalogue.ts";
import type { CommitNotionImportWorkInput, CommittedNotionImportEdition } from "./notion-import-plan.ts";
/**
 * Persistence adapter contracts consumed by the application layer.
 *
 * Implementations return domain-shaped records, not driver-specific rows.
 * The contract intentionally groups methods by domain so a PostgreSQL,
 * MongoDB, or SQLite adapter can be tested against the same behavioral suite.
 *
 * Both providers are checked against this one contract: PostgreSQL slices are
 * asynchronous, most SQLite slices are synchronous. `PersistenceResult<T>` is
 * the honest union for those methods; callers always `await`, so a synchronous
 * value and a promise are observationally equivalent. Methods that both
 * providers implement asynchronously (identity, sessions, rate limits, media,
 * health) keep the narrower `Promise<T>` so the existing `IdentityStore`,
 * `RateLimitStore` and `MediaMetadataStore` consumers stay precise.
 */
import type { IdentityStore } from "./identity.ts";
import type {
  AccountLifecyclePurgeResult,
  AccountLifecycleReceiptRecord,
  AccountLifecycleReceiptStatus,
  StoredAccountLifecycleAuditEntry,
} from "./account-lifecycle.ts";
import type { MediaAsset, MediaScanRow } from "./media-assets.ts";
import type { MessageReceivingMode } from "../domain/message-semantics.ts";

/**
 * The single source of truth for the persistence surface.
 *
 * Runtime assertion (`assertPersistenceAdapter`) and the compile-time port types
 * below are both derived from this object, so a method cannot be added to one and
 * forgotten in the other. Media metadata and `transaction` are deliberately
 * *absent*: they are provider/adjacent-service capabilities, not REST ports.
 */
export const persistencePortMethods = Object.freeze({
  content: Object.freeze([
    "listPublishedArticles", "getPublishedArticle", "listMyArticles", "listMyArticleCatalogue", "listMyCatalogueEditions", "getMyArticle", "findMyArticleByCreateKey", "listMyArticleEditions",
    "createArticle", "updateArticle", "deleteArticle", "restoreArticle",
    "listMyDeletedArticles", "purgeExpiredArticles", "listLikedArticles", "listRelatedArticles",
    "listFollowingArticles", "listFeaturedArticles", "setFeaturedArticles",
    "incrementArticleViewCount",
  ] as const),
  taxonomy: Object.freeze([
    "listTaxonomies", "getTaxonomyBySlug", "listTaxonomyArticles",
    "listArticleTaxonomies", "listArticlesTaxonomies", "createTag", "createTaxonomy", "deleteTaxonomy",
  ] as const),
  profiles: Object.freeze([
    "getAuthorProfile", "getAuthorProfilesByIds", "searchUsers", "searchAuthors", "listFollowing", "listFollowers",
    "followUser", "unfollowUser", "upsertAuthorProfile",
    "getUserRole", "setUserRole",
  ] as const),
  engagement: Object.freeze([
    "getArticleLikeInfo", "toggleArticleLike", "setArticleLike",
    "listArticleComments", "createArticleComment", "updateArticleComment", "deleteArticleComment",
    "listArticleCommentAuthorIds", "listMyComments",
  ] as const),
  moderation: Object.freeze([
    "createModerationReport", "getModerationReport", "listModerationCases", "getModerationCase",
    "createModerationDecision", "markModerationDecisionNoticed", "getModerationDecision", "getModerationDecisionForCase",
    "createModerationAppeal", "getModerationAppeal", "resolveModerationAppeal",
    "listActiveModerationHolds", "recordModerationAudit", "listModerationAudit",
    "purgeExpiredModerationRecords",
  ] as const),
  conversations: Object.freeze([
    "createConversation", "getConversation", "updateConversationParticipants", "deleteConversation",
    "markConversationAsRead", "listConversationMessages", "listConversations",
    "persistMessage", "listConversationParticipantIds",
    "listMessageBlocks", "createMessageBlock", "deleteMessageBlock",
    "getMessageReceivingPreference", "setMessageReceivingPreference", "revokeMessage",
  ] as const),
  notifications: Object.freeze([
    "listNotifications", "getUnreadNotificationCount", "markAllNotificationsRead",
    "markNotificationRead", "createNotification", "createNotifications", "deliverMessageNotifications",
  ] as const),
  sessions: Object.freeze(["revokeSession", "isSessionRevoked"] as const),
  identity: Object.freeze([
    "createIdentityAccount", "findIdentityAccount", "findIdentityAccountByUserId",
    "findIdentityCredentials",
    "createIdentitySession",
    "findIdentityRefreshSession", "rotateIdentityRefresh", "revokeIdentityRefresh",
    "replaceIdentityPassword", "setIdentityEmail", "markIdentityEmailVerified",
    "setIdentityAccountStatus",
    "listIdentitySessions", "revokeIdentitySession", "revokeIdentitySessions",
    "issueIdentityToken", "findIdentityMailDelivery", "consumeIdentityToken",
    "pruneExpiredIdentityState",
  ] as const),
  // ADR 0071: the lifecycle audit is its own group, so the transport never
  // sees the raw reads and the raw receipt bookkeeping. The methods live in
  // the identity slice — the audit row is written in the same transaction as
  // the account status change — but they are not part of the identity
  // *service*, and only the lifecycle service may reach them.
  accountLifecycle: Object.freeze([
    "listAccountLifecycleAudit", "findAccountLifecycleReceipt", "markAccountLifecycleReceipt", "purgeExpiredAccountLifecycleAudit",
  ] as const),
  imports: Object.freeze(["getExternalContentLink", "upsertExternalContentLink", "listExternalContentLinks", "getImportPlanGeneration", "commitNotionImportWork"] as const),
  notionJobs: Object.freeze(["findMyNotionImportJobRequest", "readNextNotionImportJobInput", "enqueueNotionImportJob", "getMyNotionImportJob", "listMyNotionImportJobs", "cancelNotionImportJob", "claimNotionImportJob", "heartbeatNotionImportJob", "finishNotionImportJob", "retryOrDeadLetterNotionImportJob", "releaseNotionImportJobOnShutdown", "replayDeadLetterNotionImportJob", "sweepNotionImportJobs", "notionImportJobBacklog"] as const),
  rateLimits: Object.freeze(["consumeRateLimit"] as const),
  outbox: Object.freeze([
    "claimOutboxEvents", "markOutboxDelivered", "rescheduleOutboxEvent", "outboxBacklog",
  ] as const),
  operations: Object.freeze(["health"] as const),
});

export type PortGroups = typeof persistencePortMethods;
export type PortName = keyof PortGroups;
export type PortMethodName<K extends PortName> = PortGroups[K][number];

/** A provider may answer synchronously (SQLite) or asynchronously (PostgreSQL). */
export type PersistenceResult<T> = T | Promise<T>;

/* -------------------------------------------------------------------------- */
/* Domain output records                                                      */
/* -------------------------------------------------------------------------- */

/** An article in one locale, as every provider answers a read. */
export type StoredArticle = {
  id: string; authorId: string; slug: string; workType: string; status: string;
  locale: string; title: string; summary: string; contentBlocks: unknown;
  contentBlocksVersion: number;
  readingPreview?: { locale: string; length: number; poemLines: string[] };
  createdAt: string | null; updatedAt: string | null; publishedAt: string | null;
  /**
   * How many distinct readers have opened it (ADR 0035).
   *
   * Work-wide, not per translation: a translation is another door into the same
   * room. Kept on the row so a page of works costs no additional read.
   */
  viewCount: number;
  /** Work-wide database-local revision; authoring reads and writes include it. */
  revision?: string;
};
/** A tombstone in the author's desk, with the cost of its eventual sweep. */
export type StoredDeletedArticle = StoredArticle & { deletedAt: string; commentCount: number };
export type StoredTaxonomy = {
  id: string; kind: string; slug: string; name: string; description: string;
  locale: string; createdBy: string; articleCount: number;
};
export type StoredAuthorProfile = {
  userId: string; role: string; displayName: string; bio: string;
  avatarUrl: string | null; websiteUrl: string | null; locale: string;
  followerCount: number; followingCount: number; isFollowing: boolean;
  createdAt: string; updatedAt: string;
};
/** The public author-directory projection: reach plus published work count. */
export type StoredAuthorDirectoryEntry = {
  userId: string; displayName: string; bio: string; locale: string;
  followerCount: number; workCount: number;
};
/**
 * Where an imported edition came from (ADR 0037).
 *
 * One row per `(provider, external page, locale)`: the page is the author's
 * identity for the content, the article is ours, and `digest` is the fingerprint
 * of what a reader sees — the comparison that turns a re-import into a no-op.
 */
export type StoredExternalContentLink = {
  provider: string; externalId: string; locale: string; articleId: string;
  ownerId: string; digest: string; syncedAt: string;
};
export type StoredArticleLikeInfo = {
  articleId: string; slug: string; likeCount: number; likedByViewer: boolean;
};
export type StoredArticleComment = {
  id: string; articleId: string; authorId: string; parentCommentId: string | null;
  content: string; contentBlocks: unknown; contentBlocksVersion: number;
  createdAt: string; updatedAt: string;
  /** When the author last corrected the text, or `null` for a comment as written. */
  editedAt: string | null;
  locale: string; replies: StoredArticleComment[];
};
/**
 * One of the account's own comments, with the work it belongs to.
 *
 * The work's **slug and status** travel with the comment because a list of
 * comments without them cannot be acted on: the reader needs to know where the
 * comment is, and whether the work is still there. A deleted work keeps its
 * slug — the comment is not lost with it — but its status says the page it
 * pointed at is no longer there.
 *
 * `articleTitle` is the title in the requested locale when the work has one,
 * and the title in whatever locale it does have otherwise. An empty string
 * means the work has no title at all, which is not the same as "no title in
 * this locale".
 */
export type StoredMyComment = {
  id: string;
  articleId: string;
  articleSlug: string;
  articleTitle: string;
  articleStatus: string;
  parentCommentId: string | null;
  content: string;
  createdAt: string;
  editedAt: string | null;
  locale: string;
};
export type StoredMessage = {
  id: string; conversationId: string; senderId: string; body: string;
  createdAt: string; duplicate: boolean;
  /** The message this one answers, when it answers one (ADR 0070 §5). */
  replyToMessageId: string | null;
  /** The message this one quotes, when it quotes one (ADR 0070 §5). */
  quotedMessageId: string | null;
  /** When the author withdrew it, or `null` for a message as written (ADR 0070 §6). */
  revokedAt: string | null;
  /**
   * How the delivery went — `null` for everybody but the author.
   *
   * A recipient learns nothing about who else read the message: the counts are
   * the author's, not the participants' (ADR 0070 §4).
   */
  delivery: StoredMessageDelivery | null;
};
/**
 * How many recipients a message reached (ADR 0070 §4).
 *
 * `delivered` and `read` count the recipients the message actually reached;
 * `suppressed` counts the ones it did not, because of a block or a receiving
 * preference. The third number is the point: a suppressed delivery is a
 * recorded decision, not a missing row.
 */
export type StoredMessageDelivery = {
  delivered: number;
  read: number;
  suppressed: number;
};
/** One block one user placed on another (ADR 0070 §2). */
export type StoredMessageBlock = {
  blockerId: string;
  blockedId: string;
  createdAt: string;
};
/** One receiving preference, global or for a single conversation (ADR 0070 §3). */
export type StoredReceivingPreference = {
  userId: string;
  /** `null` for the global preference. */
  conversationId: string | null;
  mode: MessageReceivingMode;
  updatedAt: string;
};
export type StoredConversation = {
  id: string; createdBy: string | null; participantIds: string[];
  createdAt: string; lastActivityAt: string; unreadCount: number;
  lastMessage: StoredMessage | null;
};
/** A row in the recipient's inbox (list / mark-one). */
export type NotificationRecord = {
  id: string; userId: string; eventKey: string; payload: unknown;
  createdAt: string; readAt: string | null;
};
/** The receipt returned by `createNotification`; it has no `readAt`. */
export type NotificationReceipt = {
  id: string; userId: string; eventKey: string; payload: unknown;
  createdAt: string; duplicate: boolean;
};
/**
 * Outbox leases stay driver-shaped in both providers: the delivery worker and
 * `message-notification-delivery.ts` read the snake_case column names. Do not
 * "improve" these into camelCase without changing those consumers. The one
 * exception is `available_at`: postgres.js decodes that `timestamptz` as a
 * `Date`, so the PostgreSQL slice maps it to the same ISO string SQLite returns.
 */
export type StoredOutboxEvent = {
  id: string; event_key: string; event_type: string; aggregate_id: string;
  payload: unknown; attempts: number; available_at: string; lease_token: string;
};
export type OutboxBacklog = { pendingEvents: number; deadLetterEvents: number; oldestPendingAgeMs: number };
export type RateLimitResult = { allowed: boolean; resetAt: string };
export type DeletedArticleResult = { id: string; deletedAt: string };
export type PurgedArticlesResult = { purged: number };

/* -------------------------------------------------------------------------- */
/* Domain input shapes                                                        */
/* -------------------------------------------------------------------------- */

/**
 * Required-ness here mirrors what each store actually validates at runtime.
 * REST bodies are normalized into named types (see `transport/rest/bodies.ts`)
 * rather than spread as `Record<string, unknown>`; no field is optional merely
 * to make an unchecked spread compile. Outputs that are genuinely optional in
 * the store (paging, locale defaults, cursors) remain optional.
 */
export type PublishedArticleSort = "latest" | "popular";
export type ArticleReadProjection = { projection?: "full" | "card"; signal?: AbortSignal };
export type ListPublishedArticlesInput = ArticleReadProjection & {
  locale?: string; query?: string; authorId?: string | null; sort?: PublishedArticleSort;
  limit?: number; offset?: number; cursor?: unknown;
};
export type ArticleBySlugInput = { slug: string; locale?: string };
export type ArticleForViewerInput = { slug: string; locale?: string; actorId?: string | null };
export type AuthorArticlesInput = { actorId: string; locale?: string; limit?: number };
export type ArticleListPageInput = ArticleReadProjection & { locale?: string; limit?: number; offset?: number };
export type CreateArticleInput = {
  authorId: string; slug: string; title: string; contentBlocks: unknown;
  summary?: string; locale?: string;
  contentBlocksVersion?: number; publish?: boolean;
  workType?: string; categoryIds?: readonly unknown[]; tagIds?: readonly unknown[];
  idempotencyKey?: string | null; requestedSlug?: string | null;
  /** Internal import create: a late idempotency replay is a conflict, not a create. */
  requireNew?: boolean;
};
export type UpdateArticleInput = {
  expectedRevision?: string;
  articleId: string; actorId: string; slug: string; title: string; contentBlocks: unknown;
  summary?: string; locale?: string;
  contentBlocksVersion?: number; publish?: boolean;
  workType?: string; categoryIds?: readonly unknown[]; tagIds?: readonly unknown[];
};
export type ArticleAuthorInput = { articleId: string; actorId: string };
export type RestoreArticleInput = ArticleAuthorInput & { locale?: string };
export type PurgeExpiredArticlesInput = { retentionDays?: number; now?: Date | string; limit?: number };
export type RelatedArticlesInput = ArticleReadProjection & { slug: string; locale?: string; limit?: number };
export type FollowingArticlesInput = { actorId: string; locale?: string; limit?: number; offset?: number };
export type SetFeaturedArticlesInput = {
  actorId: string; articleIds: string[]; actorIsEditor?: boolean; locale?: string;
};
export type TaxonomyListInput = {
  kind: string; locale?: string; query?: string; limit?: number; offset?: number;
  /** The collection read's cancellation, so a shed request stops its query. */
  signal?: AbortSignal;
};
export type TaxonomyBySlugInput = { kind: string; slug: string; locale?: string };
export type TaxonomyArticlesInput = TaxonomyBySlugInput & ArticleReadProjection & { limit?: number; offset?: number };
export type ArticleTaxonomiesInput = { articleId: string; kind: string; locale?: string };
/**
 * A page's worth of taxonomies in one round trip (#162).
 *
 * `articleIds` is deduplicated by the caller; the answer is keyed by article so
 * the serializer can attach each list without another read. Articles with no
 * taxonomies of that kind are simply absent from the record.
 */
export type ArticlesTaxonomiesInput = { articleIds: readonly string[]; kind: string; locale?: string };
export type CreateTagInput = { actorId: string; name: string; locale?: string };
export type CreateTaxonomyInput = {
  actorId: string; kind: string; slug: string; name: string;
  actorIsEditor?: boolean; description?: string; locale?: string;
};
export type DeleteTaxonomyInput = { taxonomyId: string; actorId: string; actorIsEditor?: boolean };
export type AuthorProfileInput = { userId: string; locale?: string; viewerId?: string | null };
/**
 * A page's worth of author profiles in one round trip (#162).
 *
 * One list appears in the same page many times over (a site with three authors
 * repeats each of them); asking per article would recompute each author's
 * follower counts and the viewer's follow state once per appearance.
 */
export type AuthorProfilesInput = { userIds: readonly string[]; locale?: string; viewerId?: string | null };
export type UserRoleInput = { actorId: string; userId: string; role: string };
export type SearchAuthorsInput = {
  query?: string; locale?: string; limit?: number; offset?: number;
  /** The collection read's cancellation, so a shed request stops its query. */
  signal?: AbortSignal;
};
export type SearchUsersInput = {
  query: string; locale?: string; viewerId?: string | null; limit?: number;
  /** The collection read's cancellation, so a shed request stops its query. */
  signal?: AbortSignal;
};
export type RelatedUsersInput = {
  userId: string; locale?: string; viewerId?: string | null; limit?: number;
  /** The collection read's cancellation, so a shed request stops its query. */
  signal?: AbortSignal;
};
export type FollowUserInput = { actorId: string; targetUserId: string };
export type UpsertAuthorProfileInput = {
  userId: string; displayName: string; bio?: string; avatarUrl?: string | null;
  websiteUrl?: string | null; locale?: string;
};
export type ExternalContentLinkKey = { provider: string; externalId: string; locale: string };
/**
 * The inverse question: where did *this* article come from?
 *
 * The import asks by page (`getExternalContentLink`); the export asks by work, to
 * put the original page id back into the bundle it writes. `ownerId` is part of
 * the question for the same reason it is part of the write: a link belongs to the
 * account that created it, so an id is never a permission.
 */
export type ExternalContentLinksForArticleInput = { provider: string; articleId: string; ownerId: string };
export type UpsertExternalContentLinkInput = StoredExternalContentLink;
export type ToggleArticleLikeInput = { slug: string; actorId: string; locale?: string };
export type SetArticleLikeInput = ToggleArticleLikeInput & { liked: boolean };
/**
 * One page of a comment thread.
 *
 * `limit` counts **top-level** comments; a top-level comment arrives with its
 * whole reply tree, because a page of roots whose replies were cut in half would
 * be a thread with holes in it. `cursor` is the `(created_at, id)` of the last
 * top-level comment already shown, in the oldest-first order the thread is read
 * in — decoded here, because base64 is a transport detail.
 */
export type ArticleCommentsInput = {
  slug: string;
  locale?: string;
  limit?: number;
  cursor?: { at: string; id: string } | null;
};
export type CreateArticleCommentInput = {
  slug: string; actorId: string; content: string;
  locale?: string; contentBlocks?: unknown[] | null; contentBlocksVersion?: number;
  parentCommentId?: string | null; idempotencyKey?: string | null;
};
/**
 * A correction of a comment's own words.
 *
 * `parentCommentId` is absent on purpose: an edit replaces text, it does not move
 * a reply out of the thread it answered. `locale` is the edition the caller is
 * addressing and is used for the response projection only — a comment belongs to
 * the work, not to one translation of it.
 */
export type UpdateArticleCommentInput = {
  commentId: string; actorId: string; content: string;
  locale?: string; contentBlocks?: unknown[] | null; contentBlocksVersion?: number;
};
export type DeleteArticleCommentInput = { commentId: string; actorId: string };
export type ArticleCommentAuthorIdsInput = { articleId: string; limit?: number };
/**
 * The account's own comments, newest first.
 *
 * `locale` chooses the edition of the work the comment belongs to; it does
 * not filter the list. A reader's comment is their comment whatever language
 * the work they wrote it on is read in, so the list keeps every comment and
 * only uses the locale to pick the title it shows next to it.
 */
export type ListMyCommentsInput = {
  actorId: string;
  locale?: string;
  limit?: number;
  cursor?: { at: string; id: string } | null;
};
export type CreateConversationInput = {
  actorId: string; participantIds: string[]; idempotencyKey?: string | null;
};
export type ConversationMemberInput = { conversationId: string; actorId: string };
export type UpdateConversationParticipantsInput = ConversationMemberInput & {
  addUserIds?: string[]; removeUserIds?: string[];
};
export type ListConversationMessagesInput = ConversationMemberInput & {
  limit?: number; before?: unknown;
};
export type ListConversationsInput = { actorId: string; limit?: number };
export type PersistMessageInput = {
  conversationId: string; senderId: string; body: string; idempotencyKey: string;
  /** The message this one answers (ADR 0070 §5). */
  replyToMessageId?: string | null;
  /** The message this one quotes (ADR 0070 §5). */
  quotedMessageId?: string | null;
};
/** A block one user places on another (ADR 0070 §2). */
export type MessageBlockInput = { actorId: string; blockedUserId: string };
/** A receiving preference, global or for a single conversation (ADR 0070 §3). */
export type MessageReceivingPreferenceInput = {
  actorId: string;
  /** `null` for the global preference. */
  conversationId: string | null;
  mode: MessageReceivingMode;
};
/** A withdrawal request (ADR 0070 §6). */
export type RevokeMessageInput = {
  messageId: string;
  /** The conversation the message has to be in. */
  conversationId: string;
  actorId: string;
  /** The moment the withdrawal is judged against, as an ISO timestamp. */
  now: string;
  /** How long after sending the message it may still be withdrawn. */
  windowSeconds: number;
};
/**
 * One page of an inbox.
 *
 * `cursor` is the `(created_at, id)` of the last notification already shown, in
 * the newest-first order the list is read in. It is *decoded* here rather than
 * passed as the client's string: base64 and separators are a transport detail,
 * and a store that parsed them would be a second, disagreeing validator of the
 * same contract.
 */
export type NotificationListInput = {
  actorId: string;
  limit?: number;
  cursor?: { at: string; id: string } | null;
};
export type NotificationActorInput = { actorId: string };
export type MarkNotificationReadInput = { notificationId: string; actorId: string };
export type CreateNotificationInput = { userId: string; eventKey: string; payload: unknown };
export type DeliverMessageNotificationsInput = {
  eventKey: string; messageId: string; conversationId: string; senderId: string;
};
export type RevokeSessionInput = { sessionId: string; expiresAt: string | Date };
export type ClaimOutboxEventsInput = { limit?: number; leaseSeconds?: number; maxAttempts?: number };
export type MarkOutboxDeliveredInput = { eventId: string; leaseToken: string };
export type RescheduleOutboxEventInput = MarkOutboxDeliveredInput & { delaySeconds?: number; maxAttempts?: number };
export type ListMediaAssetsInput = {
  ownerId: string; cursor: { at: string; id: string } | null; limit: number;
};
export type DeleteUnusedMediaAssetInput = { id: string; ownerId: string };
/**
 * The reference question, asked about a page of assets instead of the whole site
 * (#163). Keys are the assets the caller is about to show; an asset nothing uses
 * simply has no entry.
 */
export type ReferencesForAssetsInput = { assetIds: readonly string[] };

/* -------------------------------------------------------------------------- */
/* The 11 typed port groups                                                    */
/* -------------------------------------------------------------------------- */

/** Article content, publication, author desks and the featured shelf. */
export type ContentPersistencePort = {
  listMyArticleCatalogue(input: ArticleCatalogueInput): PersistenceResult<ArticleCataloguePage>;
  listMyCatalogueEditions(input: ArticleCatalogueEditionsInput): PersistenceResult<ArticleCatalogueEntry[]>;
  listPublishedArticles(input?: ListPublishedArticlesInput): PersistenceResult<StoredArticle[]>;
  getPublishedArticle(input: ArticleBySlugInput): PersistenceResult<StoredArticle | null>;
  listMyArticles(input: AuthorArticlesInput): PersistenceResult<StoredArticle[]>;
  /**
   * One of the author's own works, by id, in one edition.
   *
   * The import needs this and a slug cannot stand in for it: the address of an
   * imported work is whatever the store decided when it was created (possibly
   * suffixed), and a re-import has to write back the address the work already
   * has instead of renaming it to the address the mapping would have picked.
   * Scoped by `actorId` for the same reason every other author read is: an id is
   * not a permission.
   */
  getMyArticle(input: { articleId: string; actorId: string; locale?: string }): PersistenceResult<StoredArticle | null>;
  /** Identify an author's own create, including a tombstone, by its idempotency key. */
  findMyArticleByCreateKey(input: { actorId: string; key: string }): PersistenceResult<string | null>;
  /**
   * Every edition of one of the author's own works, by its address.
   *
   * The export needs the shape a work actually has — one address, up to three
   * locales — and no existing read answers it: `listMyArticles` pages one locale
   * at a time (a work missing from the first hundred would silently disappear
   * from an export), and `getMyArticle` needs the id, which a caller holding a
   * slug does not have. Scoped by `actorId` like every other author read, and
   * ordered by locale so "which edition is the primary one" is the caller's
   * decision rather than the driver's.
   */
  listMyArticleEditions(input: { slug: string; actorId: string }): PersistenceResult<StoredArticle[]>;
  createArticle(input: CreateArticleInput): PersistenceResult<StoredArticle>;
  updateArticle(input: UpdateArticleInput): PersistenceResult<StoredArticle>;
  deleteArticle(input: ArticleAuthorInput): PersistenceResult<DeletedArticleResult>;
  restoreArticle(input: RestoreArticleInput): PersistenceResult<StoredArticle>;
  listMyDeletedArticles(input: AuthorArticlesInput): PersistenceResult<StoredDeletedArticle[]>;
  purgeExpiredArticles(input?: PurgeExpiredArticlesInput): PersistenceResult<PurgedArticlesResult>;
  listLikedArticles(input: AuthorArticlesInput): PersistenceResult<StoredArticle[]>;
  listRelatedArticles(input: RelatedArticlesInput): PersistenceResult<StoredArticle[]>;
  listFollowingArticles(input: FollowingArticlesInput): PersistenceResult<StoredArticle[]>;
  listFeaturedArticles(input?: ArticleListPageInput): PersistenceResult<StoredArticle[]>;
  setFeaturedArticles(input: SetFeaturedArticlesInput): PersistenceResult<StoredArticle[]>;
  /**
   * Add one to a work's reach and answer the new total (ADR 0035).
   *
   * This is the only writer of `articles.view_count`. It does not decide whether
   * a view is a view — the application layer settles that first, with the
   * one-per-reader-per-day token — so calling it directly is exactly what
   * "count this one" means.
   */
  incrementArticleViewCount(input: { articleId: string }): PersistenceResult<number>;
};

/** User-generated hashtags and editorial categories. */
export type TaxonomyPersistencePort = {
  listTaxonomies(input: TaxonomyListInput): PersistenceResult<StoredTaxonomy[]>;
  getTaxonomyBySlug(input: TaxonomyBySlugInput): PersistenceResult<StoredTaxonomy | null>;
  listTaxonomyArticles(input: TaxonomyArticlesInput): PersistenceResult<StoredArticle[]>;
  listArticleTaxonomies(input: ArticleTaxonomiesInput): PersistenceResult<StoredTaxonomy[]>;
  /** The same rows for many articles at once, keyed by article id. */
  listArticlesTaxonomies(input: ArticlesTaxonomiesInput): PersistenceResult<Record<string, StoredTaxonomy[]>>;
  createTag(input: CreateTagInput): PersistenceResult<StoredTaxonomy>;
  createTaxonomy(input: CreateTaxonomyInput): PersistenceResult<StoredTaxonomy>;
  deleteTaxonomy(input: DeleteTaxonomyInput): PersistenceResult<boolean>;
};

/** Author profiles, roles, search and follow relationships. */
export type ProfilesPersistencePort = {
  getAuthorProfile(input: AuthorProfileInput): PersistenceResult<StoredAuthorProfile | null>;
  /** The same profiles for many users at once, keyed by user id. */
  getAuthorProfilesByIds(input: AuthorProfilesInput): PersistenceResult<Record<string, StoredAuthorProfile>>;
  searchUsers(input: SearchUsersInput): PersistenceResult<StoredAuthorProfile[]>;
  searchAuthors(input: SearchAuthorsInput): PersistenceResult<StoredAuthorDirectoryEntry[]>;
  listFollowing(input: RelatedUsersInput): PersistenceResult<StoredAuthorProfile[]>;
  listFollowers(input: RelatedUsersInput): PersistenceResult<StoredAuthorProfile[]>;
  followUser(input: FollowUserInput): PersistenceResult<boolean>;
  unfollowUser(input: FollowUserInput): PersistenceResult<boolean>;
  upsertAuthorProfile(input: UpsertAuthorProfileInput): PersistenceResult<StoredAuthorProfile>;
  getUserRole(input: { userId: string }): PersistenceResult<string>;
  setUserRole(input: UserRoleInput): PersistenceResult<string>;
};

/** Article likes and threaded comments. */
export type EngagementPersistencePort = {
  getArticleLikeInfo(input: ArticleForViewerInput): PersistenceResult<StoredArticleLikeInfo | null>;
  toggleArticleLike(input: ToggleArticleLikeInput): PersistenceResult<StoredArticleLikeInfo | null>;
  setArticleLike(input: SetArticleLikeInput): PersistenceResult<StoredArticleLikeInfo | null>;
  listArticleComments(input: ArticleCommentsInput): PersistenceResult<StoredArticleComment[]>;
  createArticleComment(input: CreateArticleCommentInput): PersistenceResult<StoredArticleComment>;
  /**
   * Replace a comment's content.
   *
   * `null` means "no such comment". A comment that exists and belongs to somebody
   * else is an authorization error, exactly like deletion: the answer must not
   * become a way to learn which ids exist.
   */
  updateArticleComment(input: UpdateArticleCommentInput): PersistenceResult<StoredArticleComment | null>;
  deleteArticleComment(input: DeleteArticleCommentInput): PersistenceResult<boolean>;
  listArticleCommentAuthorIds(input: ArticleCommentAuthorIdsInput): PersistenceResult<string[]>;
  /**
   * The account's own comments, newest first.
   *
   * This is the **account's** list, not a work's: the caller is the author of
   * every row it gets back, and the store answers nothing about anybody
   * else's comments.
   */
  listMyComments(input: ListMyCommentsInput): PersistenceResult<StoredMyComment[]>;
};

/** The kinds of target a report can name. */
export type ModerationTargetType = "article" | "comment" | "profile" | "message";
export type ModerationReasonCode =
  | "spam" | "harassment" | "hate" | "sexual_content" | "violence" | "self_harm"
  | "misinformation" | "copyright_or_privacy" | "personal_data" | "other";
export type ModerationReasonCategory =
  | "no_action" | "harmful_content" | "harassment" | "hate" | "sexual_content" | "violence"
  | "self_harm" | "misinformation" | "privacy_or_copyright" | "spam";
export type ModerationCaseStatus = "open" | "decided" | "appealed" | "closed";
export type ModerationDecisionAction = "no_action" | "visibility_hold";
export type ModerationAppealStatus = "pending" | "upheld" | "reversed";
export type ModerationAppealOutcome = "upheld" | "reversed";

/** One report: an allegation by one reader about one target. */
export type StoredModerationReport = {
  id: string;
  caseId: string;
  reporterId: string;
  targetType: ModerationTargetType;
  targetId: string;
  reason: ModerationReasonCode;
  /** The reporter's free text. Bounded, and never shown to the subject. */
  note: string | null;
  /**
   * The captured evidence for a one-message report.
   *
   * A message report copies exactly the one message the reporter selected, so
   * that a later deletion of the conversation cannot take the evidence with
   * it — and so that an administrator never gains the rest of the thread.
   */
  evidence: string | null;
  createdAt: string;
};

/** The queue entry that collects the reports about one target. */
export type StoredModerationCase = {
  id: string;
  status: ModerationCaseStatus;
  /** Bumped on every transition, so a stale reviewer is refused rather than overwriting. */
  version: number;
  targetType: ModerationTargetType;
  targetId: string;
  /** The account that owns the target, when it is known. */
  subjectId: string | null;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
};

/** What an eligible reviewer concluded. */
export type StoredModerationDecision = {
  id: string;
  caseId: string;
  reviewerId: string;
  action: ModerationDecisionAction;
  reasonCategory: ModerationReasonCategory;
  createdAt: string;
  /** When the subject was told. `null` until the notice is written. */
  noticeSentAt: string | null;
  /** When the subject's appeal window ends. `null` until the notice is written. */
  appealDeadline: string | null;
};

/** The reversible visibility change a decision may carry. */
export type StoredModerationHold = {
  id: string;
  caseId: string;
  targetType: ModerationTargetType;
  targetId: string;
  active: boolean;
  createdAt: string;
  releasedAt: string | null;
};

/** The subject's answer to a decision. */
export type StoredModerationAppeal = {
  id: string;
  decisionId: string;
  caseId: string;
  subjectId: string;
  status: ModerationAppealStatus;
  createdAt: string;
  resolvedAt: string | null;
  resolverId: string | null;
};

/** One entry in the moderation audit trail. It never holds evidence text. */
export type StoredModerationAuditEntry = {
  id: string;
  actorId: string;
  action: string;
  caseId: string | null;
  createdAt: string;
};

export type ModerationCaseDetail = {
  case: StoredModerationCase;
  reports: StoredModerationReport[];
  decision: StoredModerationDecision | null;
  appeals: StoredModerationAppeal[];
};

export type CreatedModerationReport = {
  report: StoredModerationReport;
  case: StoredModerationCase;
  /** True when the same actor had already reported this target for this reason. */
  duplicate: boolean;
};

export type CreatedModerationDecision = {
  decision: StoredModerationDecision;
  hold: StoredModerationHold | null;
};

export type CreateModerationReportInput = {
  reporterId: string;
  targetType: ModerationTargetType;
  targetId: string;
  reason: ModerationReasonCode;
  note: string | null;
  evidence: string | null;
  /** The hashed, actor-scoped idempotency key. The raw key is never stored. */
  idempotencyKeyHash: string;
  /** The hash of the request's normalized intent. */
  requestHash: string;
};

export type ListModerationCasesInput = {
  limit: number;
  offset: number;
  status: ModerationCaseStatus | null;
};

export type CreateModerationDecisionInput = {
  caseId: string;
  reviewerId: string;
  action: ModerationDecisionAction;
  reasonCategory: ModerationReasonCategory;
  /** The case version the reviewer read. A stale one is refused. */
  expectedVersion: number;
  idempotencyKeyHash: string;
  requestHash: string;
  /** The account the notice goes to, when the target has an owner. */
  subjectId: string | null;
};

export type CreateModerationAppealInput = {
  decisionId: string;
  subjectId: string;
  note: string | null;
  idempotencyKeyHash: string;
  requestHash: string;
};

export type ResolveModerationAppealInput = {
  appealId: string;
  resolverId: string;
  outcome: ModerationAppealOutcome;
  expectedStatus: ModerationAppealStatus;
  idempotencyKeyHash: string;
  requestHash: string;
};

export type RecordModerationAuditInput = {
  actorId: string;
  action: string;
  caseId: string | null;
};

export type ModerationPurgeResult = {
  reports: number;
  auditEntries: number;
  holds: number;
  cases: number;
};

/**
 * Reports, cases, decisions, holds and appeals (ADR 0026).
 *
 * The store owns the transitions, not just the rows. A decision commits with
 * its hold and its audit entry in one transaction, and an appeal resolution
 * commits with the hold it releases in one transaction, so a decision cannot
 * exist without the record of what it did.
 *
 * Nothing here counts reports. `createModerationReport` returns the case it
 * joined, and the case has no effect on the target until a reviewer decides.
 */
export type ModerationPersistencePort = {
  /**
   * File one report, or return the report already filed for the same actor,
   * target and reason.
   *
   * The idempotency key is actor-scoped and hashed: the raw key is never
   * stored, and a retried request with the same key and the same intent
   * returns the first report instead of filing a second one.
   */
  createModerationReport(input: CreateModerationReportInput): PersistenceResult<CreatedModerationReport>;
  /** The reporter's own report. `null` when it is not there or not theirs. */
  getModerationReport(input: { reportId: string; reporterId: string }): PersistenceResult<StoredModerationReport | null>;
  /** The queue. Ordered oldest first, so the oldest case is the one that waited longest. */
  listModerationCases(input: ListModerationCasesInput): PersistenceResult<StoredModerationCase[]>;
  /** One case with the reports collected under it. */
  getModerationCase(input: { caseId: string }): PersistenceResult<ModerationCaseDetail | null>;
  /**
   * Commit a decision with its hold and its audit entry.
   *
   * The hold is created in the same transaction as the decision, so a reader
   * never sees a decision without the visibility change it describes.
   */
  createModerationDecision(input: CreateModerationDecisionInput): PersistenceResult<CreatedModerationDecision>;
  /**
   * Record that the subject was notified, and start the appeal clock.
   *
   * The deadline is written here rather than with the decision: a decision
   * whose notice failed must not silently burn the subject's appeal window.
   */
  markModerationDecisionNoticed(input: { decisionId: string; noticeSentAt: string; appealDeadline: string }): PersistenceResult<StoredModerationDecision>;
  getModerationDecision(input: { decisionId: string }): PersistenceResult<StoredModerationDecision | null>;
  getModerationDecisionForCase(input: { caseId: string }): PersistenceResult<StoredModerationDecision | null>;
  /** Open an appeal against a decision. The store refuses a second one. */
  createModerationAppeal(input: CreateModerationAppealInput): PersistenceResult<StoredModerationAppeal>;
  getModerationAppeal(input: { appealId: string }): PersistenceResult<StoredModerationAppeal | null>;
  /**
   * Resolve an appeal with the hold it releases and the audit entry, in one
   * transaction. `reversed` releases the case's hold; `upheld` keeps it.
   */
  resolveModerationAppeal(input: ResolveModerationAppealInput): PersistenceResult<StoredModerationAppeal>;
  /**
   * The ids of every target under an active hold of one kind.
   *
   * This is the predicate every public read intersects with. It is a separate
   * call rather than a join so that the store can answer it in one indexed
   * query, and so that a disabled instance never pays for it.
   */
  listActiveModerationHolds(input: { targetType: ModerationTargetType }): PersistenceResult<string[]>;
  recordModerationAudit(input: RecordModerationAuditInput): PersistenceResult<StoredModerationAuditEntry>;
  listModerationAudit(input: { caseId: string }): PersistenceResult<StoredModerationAuditEntry[]>;
  /**
   * Delete evidence and audit rows that have outlived their retention.
   *
   * Evidence goes 90 days after the case closed and the minimal audit a year
   * after that. A failed purge is reported, not swallowed: a retention clock
   * that nobody checks is a clock that does not run.
   */
  purgeExpiredModerationRecords(input: { now: string }): PersistenceResult<ModerationPurgeResult>;
};

/**
 * Conversations, membership and message persistence.
 *
 * `updateConversationParticipants` returns the resulting active participant id
 * list in both providers. The PostgreSQL slice used to return `true` here; it
 * now re-reads membership inside the same transaction so the answer is the
 * same shape as SQLite's. The REST route still re-reads the conversation, so no
 * caller depends on the old boolean.
 */
export type ConversationsPersistencePort = {
  createConversation(input: CreateConversationInput): PersistenceResult<StoredConversation | null>;
  getConversation(input: ConversationMemberInput): PersistenceResult<StoredConversation | null>;
  updateConversationParticipants(input: UpdateConversationParticipantsInput): PersistenceResult<string[]>;
  /**
   * Hide the conversation from the caller's own view (ADR 0070 §1).
   *
   * Participant-level, not physical: the messages, the membership and the
   * other participants' views are untouched, and the caller's own row records
   * that the conversation was deleted and how far it had got. `true` when the
   * conversation is now hidden from the caller, `false` when there is no such
   * conversation.
   */
  deleteConversation(input: ConversationMemberInput): PersistenceResult<boolean>;
  markConversationAsRead(input: ConversationMemberInput): PersistenceResult<boolean>;
  listConversationMessages(input: ListConversationMessagesInput): PersistenceResult<StoredMessage[]>;
  listConversations(input: ListConversationsInput): PersistenceResult<StoredConversation[]>;
  persistMessage(input: PersistMessageInput): PersistenceResult<StoredMessage>;
  listConversationParticipantIds(input: { conversationId: string }): PersistenceResult<string[]>;
  /** The people the caller has blocked, newest first (ADR 0070 §2). */
  listMessageBlocks(input: { actorId: string }): PersistenceResult<StoredMessageBlock[]>;
  /** Block one person. Blocking the same person twice is one block, not two. */
  createMessageBlock(input: MessageBlockInput): PersistenceResult<StoredMessageBlock>;
  /** Lift a block. `false` when there was no such block. */
  deleteMessageBlock(input: MessageBlockInput): PersistenceResult<boolean>;
  /**
   * The effective receiving preference of one recipient (ADR 0070 §3).
   *
   * The per-conversation row wins over the global one; when neither exists
   * the answer is the default mode.
   */
  getMessageReceivingPreference(input: { actorId: string; conversationId: string | null }): PersistenceResult<StoredReceivingPreference>;
  /** Write a receiving preference, globally or for one conversation. */
  setMessageReceivingPreference(input: MessageReceivingPreferenceInput): PersistenceResult<StoredReceivingPreference>;
  /**
   * Withdraw one of the caller's own messages (ADR 0070 §6).
   *
   * The row survives and the body becomes a tombstone. `null` when there is no
   * such message for this caller — which is also the answer for a message
   * somebody else wrote.
   */
  revokeMessage(input: RevokeMessageInput): PersistenceResult<StoredMessage | null>;
};

/** Recipient-scoped notification inbox and message delivery. */
export type NotificationsPersistencePort = {
  listNotifications(input: NotificationListInput): PersistenceResult<NotificationRecord[]>;
  getUnreadNotificationCount(input: NotificationActorInput): PersistenceResult<number>;
  markAllNotificationsRead(input: NotificationActorInput): PersistenceResult<number>;
  markNotificationRead(input: MarkNotificationReadInput): PersistenceResult<NotificationRecord | null>;
  createNotification(input: CreateNotificationInput): PersistenceResult<NotificationReceipt>;
  /**
   * Write one inbox row per input in **a single transaction** (audit F-23).
   *
   * Deleting a work tells up to 200 commenters, and the per-row call is a
   * transaction of its own: on SQLite that is 200 `BEGIN IMMEDIATE` … `COMMIT`
   * cycles holding the write lock inside one `DELETE` request, so every other
   * writer on the instance waits behind a page of notices. The batch is the same
   * work with one transaction and one commit.
   *
   * Semantics, matching the single call row by row:
   * - the same `(userId, eventKey)` pair is an idempotent replay, reported as
   *   `duplicate: true`, not an error;
   * - the same key with a **different** payload is an `IdempotencyConflictError`;
   * - because it is one transaction, a conflict or a driver failure rolls the
   *   whole call back. Callers that need per-row isolation send smaller batches
   *   and treat a failed batch as a failed batch — never as "some of these
   *   probably landed";
   * - an empty input list is a no-op that opens no transaction and returns `[]`.
   *
   * Receipts are returned in **input order**, duplicates included, so a caller
   * can line them up with what it asked for.
   */
  createNotifications(inputs: CreateNotificationInput[]): PersistenceResult<NotificationReceipt[]>;
  deliverMessageNotifications(input: DeliverMessageNotificationsInput): PersistenceResult<boolean>;
};

/** Durable session revocation. Both providers implement these asynchronously. */
/**
 * Import provenance: which external page an edition came from.
 *
 * The importer looks one link up before a write and records one after it; the
 * exporter asks the reverse question, so a bundle it produces names the page the
 * work already came from instead of a new one. Those are the only three questions
 * — anything more (a queue, a sync cursor, a conflict log) would be the beginning
 * of the sync engine ADR 0036 refused.
 */
export type ImportsPersistencePort = {
  getImportPlanGeneration(): PersistenceResult<string>;
  commitNotionImportWork(input: CommitNotionImportWorkInput): PersistenceResult<CommittedNotionImportEdition[]>;
  getExternalContentLink(input: ExternalContentLinkKey): PersistenceResult<StoredExternalContentLink | null>;
  upsertExternalContentLink(input: UpsertExternalContentLinkInput): PersistenceResult<StoredExternalContentLink>;
  listExternalContentLinks(input: ExternalContentLinksForArticleInput): PersistenceResult<StoredExternalContentLink[]>;
};

export type SessionsPersistencePort = {
  revokeSession(input: RevokeSessionInput): Promise<boolean>;
  isSessionRevoked(sessionId: string): Promise<boolean>;
};

/**
 * Self-hosted identity. `IdentityStore` is already the authoritative,
 * fully annotated contract consumed by `createIdentityService`; reusing it here
 * keeps one definition instead of a second hand-written copy that could drift.
 */
export type IdentityPersistencePort = Omit<IdentityStore, "consumeRateLimit">;

/** Durable, atomic rate-limit buckets. */
export type RateLimitsPersistencePort = {
  consumeRateLimit: IdentityStore["consumeRateLimit"];
};

/**
 * The account lifecycle audit (ADR 0071 §1).
 *
 * Its own group, not part of the identity group: the read is an administrator
 * surface and the bookkeeping belongs to the worker, so neither belongs in
 * the facade the transport sees.
 */
export type AccountLifecyclePersistencePort = {
  /**
   * The lifecycle audit, newest first.
   *
   * `subjectId` narrows the answer to one account; without it the answer is
   * the whole timeline. The rows carry no address, so this is a record of
   * what happened rather than a directory of who exists.
   */
  listAccountLifecycleAudit(input: {
    limit: number;
    offset: number;
    subjectId?: string | null;
  }): PersistenceResult<StoredAccountLifecycleAuditEntry[]>;
  /**
   * The receipt state of one audit row, or `null` when there is no such row.
   *
   * The worker reads it **before** SMTP. The outbox delivers at least once
   * (ADR 0038), so the same receipt can be handed to the worker twice; a
   * second letter in a mailbox that already holds the first one is a real
   * harm, and the audit row is the only place that can say the letter is
   * already there (ADR 0071 §4).
   */
  findAccountLifecycleReceipt(input: { auditId: string }): PersistenceResult<AccountLifecycleReceiptRecord | null>;
  /**
   * Record what happened to a receipt.
   *
   * `sent` is terminal: a redelivery that arrives after the letter was
   * already delivered may count another attempt, but it must not report the
   * receipt as failed — the inbox has the letter in it.
   */
  markAccountLifecycleReceipt(input: {
    auditId: string;
    status: AccountLifecycleReceiptStatus;
    /** When the letter was delivered; `null` unless the status is `sent`. */
    sentAt?: string | null;
  }): PersistenceResult<boolean>;
  /** The retention sweep for the lifecycle audit. */
  purgeExpiredAccountLifecycleAudit(input: { now: string }): PersistenceResult<AccountLifecyclePurgeResult>;
};

/** Transactional outbox leasing, acknowledgement and backlog metrics. */
export type OutboxPersistencePort = {
  claimOutboxEvents(input?: ClaimOutboxEventsInput): PersistenceResult<StoredOutboxEvent[]>;
  markOutboxDelivered(input: MarkOutboxDeliveredInput): PersistenceResult<boolean>;
  rescheduleOutboxEvent(input: RescheduleOutboxEventInput): PersistenceResult<boolean>;
  outboxBacklog(): PersistenceResult<OutboxBacklog>;
};

/** Operational probes. */
export type OperationsPersistencePort = {
  health(): Promise<boolean>;
};

/* -------------------------------------------------------------------------- */
/* Provider-only (non-port) methods                                           */
/* -------------------------------------------------------------------------- */

/**
 * Media metadata is consumed by `createMediaAssetService` through the raw
 * adapter, not through a domain port. It stays out of `persistencePortMethods`
 * (so no REST port table exposes it) but is part of the adapter surface and is
 * typed here so the composed store has no untyped methods left. Every media
 * method is `async` in both providers, so `Promise<T>` — not the union — is
 * the accurate result and keeps `MediaMetadataStore` compatible.
 */
export type MediaPersistencePort = {
  createMediaAsset(asset: Omit<MediaAsset, "createdAt">): Promise<MediaAsset>;
  getMediaAsset(input: { id: string }): Promise<MediaAsset | null>;
  listMediaAssets(input: ListMediaAssetsInput): Promise<MediaAsset[]>;
  listMediaScanRows(): Promise<MediaScanRow[]>;
  /**
   * Which works and profiles use these assets, read from `article_media_refs`
   * rather than by scanning every body (#163).
   *
   * The rows come back in the same `MediaScanRow` shape the scan produced, with
   * `content` holding just the asset's own id. That is deliberate: the pure
   * `extractMediaReferences` / `referencesForOwner` pair — the redaction rule
   * included — is then unchanged, so the badge a reader sees cannot drift from
   * what the old scan said.
   */
  listReferencesForAssets(input: ReferencesForAssetsInput): Promise<MediaScanRow[]>;
  deleteUnusedMediaAsset(input: DeleteUnusedMediaAssetInput): Promise<{
    deleted: MediaAsset | null; usedBy: MediaScanRow[];
  } | null>;
};

/**
 * `transaction` is a PostgreSQL-only helper used by its failure/rollback
 * integration test; the SQLite provider has private transaction helpers inside
 * its slices but exposes no public one. It is optional so both adapters can
 * satisfy the same contract without inventing a SQLite behavior change.
 */
export type TransactionPersistencePort = {
  transaction?(work: (...args: never[]) => unknown): Promise<unknown>;
};

/**
 * The fully typed adapter contract: one explicit signature for every port
 * method in the table, plus the provider-only media/transaction helpers.
 * Declared as an intersection of *type aliases* (not interfaces) so it keeps an
 * implicit index signature and therefore satisfies the generic constraint used
 * by `assertPersistenceAdapter`/`createPersistencePorts`.
 */
export type TypedPersistenceAdapterContract =
  & ContentPersistencePort
  & TaxonomyPersistencePort
  & ProfilesPersistencePort
  & EngagementPersistencePort
  & ConversationsPersistencePort
  & ModerationPersistencePort
  & NotificationsPersistencePort
  & ImportsPersistencePort
  & NotionJobsPersistencePort
  & SessionsPersistencePort
  & IdentityPersistencePort
  & AccountLifecyclePersistencePort
  & RateLimitsPersistencePort
  & OutboxPersistencePort
  & OperationsPersistencePort
  & MediaPersistencePort
  & TransactionPersistencePort;

/**
 * Broad structural constraint for adapter-shaped objects. `never[]` accepts a
 * method with any parameter list (contravariance) while `unknown` forbids the
 * `any` escape hatch in return positions; generic arguments still infer their
 * own concrete method signatures. There is deliberately no
 * `(...args: any[]) => any` branch: a `satisfies` check against this contract
 * cannot be forged with `as unknown as`.
 */
export type PersistenceAdapterMethods = Record<string, (...args: never[]) => unknown>;

/**
 * The shape an adapter must actually return.
 *
 * This used to be a mapped `(...args: any[]) => any`, which let a transport call
 * silently pass a misspelled or wrongly typed argument. It is now the explicit
 * domain contract, so `createPersistencePorts`, `ApplicationServices` and every
 * REST route inherit the parameter and return types declared above (issue #66).
 * Adapters annotate their returned object with `satisfies TypedPersistenceAdapterContract`,
 * which turns a renamed/dropped/wrongly typed method into a compile error.
 */
export type PersistenceAdapterContract = TypedPersistenceAdapterContract;

/** Domain-grouped repository ports, typed from the adapter that backs them. */
export type PersistencePorts<A extends PersistenceAdapterMethods = PersistenceAdapterContract> = {
  [K in PortName]: { [M in PortMethodName<K>]: A[M] };
};

export function assertPersistenceAdapter<T extends PersistenceAdapterMethods>(adapter: T): T {
  if (!adapter || typeof adapter !== "object") {
    throw new TypeError("A persistence adapter object is required.");
  }
  const missing = Object.entries(persistencePortMethods)
    .flatMap(([port, methods]) => methods
      .filter((method) => typeof adapter[method] !== "function")
      .map((method) => `${port}.${method}`));
  if (missing.length > 0) {
    throw new TypeError("Persistence adapter is missing required operations: " + missing.join(", "));
  }
  return adapter;
}

/**
 * Fail at composition time when two slices claim the same method name.
 *
 * Object spreads would otherwise let a later slice silently overwrite an
 * earlier one; `satisfies` cannot see that. The one intentional duplicate in
 * the SQLite tree (`revokeSession` in both the session and identity slices) is
 * resolved explicitly by the composition before this guard runs.
 */
export function assertDisjointSlices(slices: ReadonlyArray<readonly [string, object]>): void {
  const owners = new Map<string, string>();
  for (const [name, slice] of slices) {
    for (const method of Object.keys(slice)) {
      const previous = owners.get(method);
      if (previous !== undefined) {
        throw new TypeError(`Persistence slice method "${method}" is defined by both ${previous} and ${name}.`);
      }
      owners.set(method, name);
    }
  }
}

/** Group a flat adapter into domain-specific repository ports. */
export function createPersistencePorts<A extends PersistenceAdapterMethods = PersistenceAdapterContract>(
  adapter: A,
  {
    onOperation,
  }: {
    onOperation?: (sample: { operation: string; success: boolean; durationMs: number }) => void;
  } = {},
) {
  if (!adapter || typeof adapter !== "object") {
    throw new TypeError("A persistence adapter object is required.");
  }
  // The mapping from the runtime method table to `PersistencePorts<A>` cannot be
  // expressed by `Object.fromEntries`, so this module — which owns the table —
  // performs the single cast that keeps every consumer typed.
  return Object.freeze(Object.fromEntries(
    Object.entries(persistencePortMethods).map(([port, methods]) => [
      port,
      Object.freeze(Object.fromEntries(methods.map((method) => [
        method,
        (...args: unknown[]) => {
          const operation = adapter[method];
          if (typeof operation !== "function") {
            throw new TypeError(`Persistence adapter does not implement ${port}.${method}.`);
          }
          const startedAt = process.hrtime.bigint();
          const report = (success: boolean): void => {
            if (typeof onOperation !== "function") return;
            try {
              onOperation({
                operation: method,
                success,
                durationMs: Number(process.hrtime.bigint() - startedAt) / 1_000_000,
              });
            } catch {
              // Metrics are best effort and never change persistence semantics.
            }
          };
          let result;
          try {
            result = Reflect.apply(operation, adapter, args);
          } catch (error) {
            report(false);
            throw error;
          }
          if (result !== null && (typeof result === "object" || typeof result === "function") &&
              typeof result.then === "function") {
            return result.then(
              (value: unknown) => { report(true); return value; },
              (error: unknown) => { report(false); throw error; },
            );
          }
          report(true);
          return result;
        },
      ]))),
    ]),
  )) as unknown as PersistencePorts<A>;
}
