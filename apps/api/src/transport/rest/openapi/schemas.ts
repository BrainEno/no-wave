import { NOTION_JOB_STATES } from "../../../application/notion-durable-jobs.ts";
import { ARTICLE_SUMMARY_MAX_LENGTH } from "../../../domain/article-summary.ts";
import {
  SUPPORTED_ARTICLE_LOCALES,
  supportedArticleWorkTypes,
} from "../../../domain/article.ts";
import { USER_ROLES } from "../../../domain/profile.ts";
import { MESSAGE_RECEIVING_MODES } from "../../../domain/message-semantics.ts";
import { INTERCHANGE_ISSUE_CODES } from "../../../application/notion-interchange.ts";
import { MAX_IMPORT_PAGES } from "../../../application/notion-import.ts";
import {
  MODERATION_CASE_STATUSES,
  MODERATION_DECISION_ACTIONS,
  MODERATION_REASON_CATEGORIES,
  MODERATION_REASON_CODES,
  MODERATION_TARGET_TYPES,
} from "../../../domain/moderation.ts";

/**
 * The component schemas of the published OpenAPI document.
 *
 * Every schema here is a **reading** of a type the API already has, not a second
 * contract: `Article` mirrors `StoredArticle` plus the three projections
 * `serializeRestArticle` adds, `AuthorProfile` mirrors `StoredAuthorProfile`, and
 * the request bodies mirror the `normalize*Body` functions in `../bodies.ts`.
 * Where a bound exists in code (`ARTICLE_SUMMARY_MAX_LENGTH`, the work-type list,
 * `USER_ROLES`, the media page size) it is imported rather than copied, so the
 * document cannot describe a limit the server does not enforce.
 *
 * What these schemas deliberately do **not** claim:
 *
 * - `additionalProperties` is never set to `false`. The document is a description
 *   of the fields a reader can rely on, and the projection layer passes values it
 *   does not understand through untouched; claiming a closed object would be a
 *   promise the serializers do not make.
 * - Block bodies (`contentBlocks`) are `array` of `object`: the application
 *   contract is versioned and owned by the domain, and pinning it here would put
 *   a second copy of the block schema in the transport.
 */

export type JsonSchema = Readonly<Record<string, unknown>>;

/** `$ref` into the component section of the same document. */
const ref = (name: string): JsonSchema => ({ $ref: `#/components/schemas/${name}` });

/** A value that may be `null`, spelled without JSON-Schema type arrays. */
const nullable = (schema: JsonSchema): JsonSchema => ({ anyOf: [schema, { type: "null" }] });

const LOCALES: readonly string[] = [...SUPPORTED_ARTICLE_LOCALES];


const TEXT = { type: "string" } as const;
const TIMESTAMP: JsonSchema = { type: "string", format: "date-time" };
const NULLABLE_TIMESTAMP: JsonSchema = nullable(TIMESTAMP);

/** One block of application-owned article content. */
const CONTENT_BLOCKS: JsonSchema = {
  type: "array",
  items: { type: "object" },
  description:
    "Application-owned content blocks. Version 0 is text-only (`{id, type, text}`); version 1 adds inline marks and links. Raw Lexical JSON is never stored or returned.",
};

const ERROR_RESPONSE: JsonSchema = {
  type: "object",
  required: ["error"],
  properties: {
    error: {
      type: "object",
      required: ["code", "message"],
      properties: {
        code: { type: "string", description: "Stable machine-readable error code, for example `BAD_USER_INPUT` or `IDEMPOTENCY_CONFLICT`." },
        message: { type: "string", description: "Sanitized human-readable message. Internal details are never included." },
        details: { type: "object", description: "Optional structured detail, for example the works that reference a media asset." },
      },
    },
  },
};

const ARTICLE = {
    type: "object",
    required: ["id", "authorId", "slug", "workType", "status", "locale", "title", "summary", "contentBlocks", "contentBlocksVersion", "viewCount"],
    description:
      "A stored work plus the `author`, `categories` and `tags` the API adds. One id identifies the work; `(id, locale)` identifies one of its translations.",
    properties: {
      id: TEXT,
      revision: { type: "string", pattern: "^(0|[1-9][0-9]*)$", description: "Database-local work revision as a decimal bigint string. Authoring reads/writes include it; send as expectedRevision on PUT." },
      authorId: TEXT,
      slug: { type: "string", description: "Work-wide address, not per translation." },
      workType: {
        type: "string",
        enum: [...supportedArticleWorkTypes],
        description: "小说 / 诗歌 / 其他文体. `novel` covers all prose fiction, short stories and serials included.",
      },
      status: { type: "string", enum: ["draft", "published"] },
      locale: { type: "string", enum: LOCALES },
      title: TEXT,
      summary: { type: "string", maxLength: ARTICLE_SUMMARY_MAX_LENGTH },
      contentBlocks: CONTENT_BLOCKS,
      contentBlocksVersion: { type: "integer", enum: [0, 1] },
      createdAt: NULLABLE_TIMESTAMP,
      updatedAt: NULLABLE_TIMESTAMP,
      publishedAt: NULLABLE_TIMESTAMP,
      viewCount: {
        type: "integer",
        minimum: 0,
        description:
          "Readers who opened the work, counted once per reader per UTC day and never the author's own visits (ADR 0035). Work-wide, not per translation.",
      },
      author: nullable(ref("AuthorProfile")),
      categories: { type: "array", items: ref("Taxonomy") },
      tags: { type: "array", items: ref("Taxonomy") },
    },
  };

export const SCHEMAS: Readonly<Record<string, JsonSchema>> = Object.freeze({
  Error: ERROR_RESPONSE,

  /* ----- moderation (ADR 0026) ----------------------------------------- */

  ModerationTargetType: { type: "string", enum: MODERATION_TARGET_TYPES },

  ModerationReasonCode: { type: "string", enum: MODERATION_REASON_CODES },

  ModerationReasonCategory: { type: "string", enum: MODERATION_REASON_CATEGORIES },

  ModerationDecisionAction: { type: "string", enum: MODERATION_DECISION_ACTIONS },

  ModerationCaseStatus: { type: "string", enum: MODERATION_CASE_STATUSES },

  ModerationReportRequest: {
    type: "object",
    required: ["targetType", "targetId", "reason"],
    properties: {
      targetType: { type: "string", enum: MODERATION_TARGET_TYPES },
      targetId: TEXT,
      reason: { type: "string", enum: MODERATION_REASON_CODES },
      note: { type: "string", maxLength: 2000 },
    },
  },

  /**
   * The receipt for a report that was just filed.
   *
   * It names the case the report joined and nothing else: not the target the
   * report was about, not the subject, and not any other report on the same
   * case. The reporter learns that the report was taken, and nothing more.
   */
  ModerationReportReceipt: {
    type: "object",
    required: ["id", "caseId", "targetType", "reason", "reasonLabel", "status", "createdAt"],
    properties: {
      id: TEXT,
      caseId: TEXT,
      targetType: { type: "string", enum: MODERATION_TARGET_TYPES },
      reason: { type: "string", enum: MODERATION_REASON_CODES },
      reasonLabel: TEXT,
      status: { type: "string", enum: MODERATION_CASE_STATUSES },
      createdAt: TIMESTAMP,
    },
  },

  ModerationReportView: {
    type: "object",
    required: ["id", "caseId", "targetType", "targetId", "reason", "createdAt"],
    properties: {
      id: TEXT,
      caseId: TEXT,
      targetType: { type: "string", enum: MODERATION_TARGET_TYPES },
      targetId: TEXT,
      reason: { type: "string", enum: MODERATION_REASON_CODES },
      note: nullable(TEXT),
      createdAt: TIMESTAMP,
    },
  },

  ModerationDecisionNotice: {
    type: "object",
    required: ["id", "caseId", "action", "reasonCategory", "reasonLabel", "createdAt"],
    properties: {
      id: TEXT,
      caseId: TEXT,
      action: { type: "string", enum: MODERATION_DECISION_ACTIONS },
      reasonCategory: { type: "string", enum: MODERATION_REASON_CATEGORIES },
      reasonLabel: TEXT,
      createdAt: TIMESTAMP,
      noticeSentAt: nullable(TIMESTAMP),
      appealDeadline: nullable(TIMESTAMP),
      appealable: { type: "boolean" },
    },
  },

  ModerationAppealRequest: {
    type: "object",
    properties: {
      note: { type: "string", maxLength: 2000 },
    },
  },

  ModerationAppealReceipt: {
    type: "object",
    required: ["id", "status", "createdAt"],
    properties: {
      id: TEXT,
      status: TEXT,
      createdAt: TIMESTAMP,
    },
  },

  ModerationCaseSummary: {
    type: "object",
    required: ["id", "status", "version", "targetType", "targetId", "createdAt", "updatedAt"],
    properties: {
      id: TEXT,
      status: { type: "string", enum: MODERATION_CASE_STATUSES },
      version: { type: "integer", minimum: 1 },
      targetType: { type: "string", enum: MODERATION_TARGET_TYPES },
      targetId: TEXT,
      createdAt: TIMESTAMP,
      updatedAt: TIMESTAMP,
      closedAt: nullable(TIMESTAMP),
    },
  },

  ModerationCaseDetail: {
    type: "object",
    required: ["id", "status", "version", "targetType", "targetId", "createdAt", "reports", "appeals"],
    properties: {
      id: TEXT,
      status: { type: "string", enum: MODERATION_CASE_STATUSES },
      version: { type: "integer", minimum: 1 },
      targetType: { type: "string", enum: MODERATION_TARGET_TYPES },
      targetId: TEXT,
      createdAt: TIMESTAMP,
      updatedAt: TIMESTAMP,
      closedAt: nullable(TIMESTAMP),
      reports: {
        type: "array",
        items: {
          type: "object",
          required: ["id", "reason", "createdAt"],
          properties: {
            id: TEXT,
            reason: { type: "string", enum: MODERATION_REASON_CODES },
            note: nullable(TEXT),
            evidence: nullable({ type: "array", items: TEXT }),
            createdAt: TIMESTAMP,
          },
        },
      },
      decision: {
        oneOf: [
          {
            type: "object",
            required: ["id", "action", "reasonCategory", "createdAt"],
            properties: {
              id: TEXT,
              action: { type: "string", enum: MODERATION_DECISION_ACTIONS },
              reasonCategory: { type: "string", enum: MODERATION_REASON_CATEGORIES },
              createdAt: TIMESTAMP,
              noticeSentAt: nullable(TIMESTAMP),
              appealDeadline: nullable(TIMESTAMP),
            },
          },
          { type: "null" },
        ],
      },
      appeals: {
        type: "array",
        items: {
          type: "object",
          required: ["id", "status", "createdAt"],
          properties: {
            id: TEXT,
            status: TEXT,
            createdAt: TIMESTAMP,
            resolvedAt: nullable(TIMESTAMP),
          },
        },
      },
    },
  },

  ModerationDecisionRequest: {
    type: "object",
    required: ["action", "reasonCategory", "expectedVersion"],
    properties: {
      action: { type: "string", enum: MODERATION_DECISION_ACTIONS },
      reasonCategory: { type: "string", enum: MODERATION_REASON_CATEGORIES },
      expectedVersion: { type: "integer", minimum: 1 },
    },
  },

  ModerationDecisionReceipt: {
    type: "object",
    required: ["id", "caseId", "action", "reasonCategory", "createdAt"],
    properties: {
      id: TEXT,
      caseId: TEXT,
      action: { type: "string", enum: MODERATION_DECISION_ACTIONS },
      reasonCategory: { type: "string", enum: MODERATION_REASON_CATEGORIES },
      createdAt: TIMESTAMP,
      hold: {
        oneOf: [
          {
            type: "object",
            required: ["id", "targetType", "targetId"],
            properties: {
              id: TEXT,
              targetType: { type: "string", enum: MODERATION_TARGET_TYPES },
              targetId: TEXT,
            },
          },
          { type: "null" },
        ],
      },
    },
  },

  ModerationAppealResolutionRequest: {
    type: "object",
    required: ["outcome"],
    properties: {
      outcome: { type: "string", enum: ["upheld", "reversed"] },
    },
  },

  ModerationAppealResolution: {
    type: "object",
    required: ["id", "status", "resolvedAt"],
    properties: {
      id: TEXT,
      status: TEXT,
      resolvedAt: nullable(TIMESTAMP),
    },
  },

  ArticleCatalogueEntry: {
    type: "object", required: ["id", "slug", "title", "summary", "locale", "status", "workType", "createdAt", "updatedAt", "deletedAt"],
    properties: {
      id: TEXT, slug: TEXT, title: TEXT, summary: TEXT, locale: { type: "string", enum: LOCALES },
      status: { type: "string", enum: ["draft", "published"] }, workType: { type: "string", enum: supportedArticleWorkTypes },
      createdAt: TIMESTAMP, updatedAt: TIMESTAMP, deletedAt: NULLABLE_TIMESTAMP,
    },
    description: "Own-work metadata only. No body, identity, revision, taxonomy or engagement projections.",
  },
  ArticleCataloguePage: {
    type: "object", required: ["items", "total", "works", "facets", "nextCursor"],
    properties: {
      items: { type: "array", maxItems: 50, items: ref("ArticleCatalogueEntry") },
      total: { type: "integer", minimum: 0, description: "Matching language editions, before the cursor." },
      works: { type: "integer", minimum: 0, description: "Distinct matching works, before the cursor." },
      nextCursor: nullable(TEXT),
      facets: { type: "array", items: {
        type: "object", required: ["locale", "status", "workType", "count"],
        properties: { locale: { type: "string", enum: LOCALES }, status: { type: "string", enum: ["draft", "published"] },
          workType: { type: "string", enum: supportedArticleWorkTypes }, count: { type: "integer", minimum: 0 } },
      } },
    },
    description: "Facets apply scope, literal search and date range, before locale/status/type filters. Three bounded metadata statements; not a cross-statement or cross-request snapshot.",
  },

  Health: {
    type: "object",
    required: ["status", "service", "version"],
    properties: {
      status: { type: "string", enum: ["ok"] },
      service: { type: "string", enum: ["api"] },
      version: { type: "string" },
    },
  },

  /**
   * What the deployment can do about account mail.
   *
   * `provider` names the transport, not a credential: the key, the host and
   * the sender are never in this document.
   */
  MailCapability: {
    type: "object",
    required: ["enabled", "provider", "ready", "reason"],
    properties: {
      enabled: { type: "boolean", description: "Whether the operator switched account mail on." },
      provider: {
        anyOf: [
          { type: "string", enum: ["smtp", "sendgrid", "resend", "brevo"] },
          { type: "null" },
        ],
        description: "The transport this deployment would use, or null when none is chosen.",
      },
      ready: { type: "boolean", description: "Whether a letter would actually be sent right now." },
      reason: {
        anyOf: [
          { type: "string", enum: ["MAIL_DISABLED", "MAIL_PROVIDER_UNSET", "MAIL_PROVIDER_INCOMPLETE"] },
          { type: "null" },
        ],
        description: "Why a letter would not be sent, when it would not be.",
      },
    },
  },

  CurrentUser: {
    type: "object",
    required: ["id", "status"],
    description:
      "The signed-in account. `status` is `active` or `deactivated` (ADR 0070 §7): a deactivated account can still hold a session until it ends, and the holder is told why signing in no longer works.",
    properties: {
      id: { type: "string", description: "The authenticated account's stable user id." },
      email: { type: "string", description: "The account's address, when it has one." },
      emailVerifiedAt: NULLABLE_TIMESTAMP,
      status: { type: "string", enum: ["active", "deactivated"] },
      isEditor: { type: "boolean", description: "Whether the account may write to the editorial surface." },
    },
  },

  AuthSession: {
    type: "object",
    required: ["accessToken", "tokenType", "accessExpiresAt", "refreshToken", "refreshExpiresAt"],
    description:
      "Bearer credentials. Send `accessToken` as `Authorization: Bearer <token>`; spend `refreshToken` exactly once at `POST /auth/refresh`.",
    properties: {
      accessToken: TEXT,
      tokenType: { type: "string", enum: ["Bearer"] },
      accessExpiresAt: TIMESTAMP,
      refreshToken: TEXT,
      refreshExpiresAt: TIMESTAMP,
    },
  },

  Ok: {
    type: "object",
    required: ["ok"],
    properties: { ok: { type: "boolean", enum: [true] } },
  },

  SessionSummary: {
    type: "object",
    required: ["sessionId", "createdAt", "expiresAt", "current"],
    properties: {
      sessionId: TEXT,
      createdAt: TIMESTAMP,
      lastUsedAt: NULLABLE_TIMESTAMP,
      expiresAt: TIMESTAMP,
      current: { type: "boolean", description: "True for the session that made this request." },
    },
  },

  SessionList: {
    type: "object",
    required: ["sessions"],
    properties: { sessions: { type: "array", items: ref("SessionSummary") } },
  },

  SessionRevocationReceipt: {
    type: "object",
    required: ["ok", "revokedSessions"],
    properties: {
      ok: { type: "boolean", enum: [true] },
      revokedSessions: { type: "integer", minimum: 0, description: "How many other sessions were signed out. The asking session is spared." },
    },
  },

  EmailChangeReceipt: {
    type: "object",
    required: ["ok", "email"],
    properties: {
      ok: { type: "boolean", enum: [true] },
      email: { type: "string", format: "email" },
      emailVerifiedAt: NULLABLE_TIMESTAMP,
    },
  },

  EmailVerificationReceipt: {
    type: "object",
    required: ["ok", "alreadyVerified"],
    properties: {
      ok: { type: "boolean", enum: [true] },
      alreadyVerified: { type: "boolean", description: "An address that was already verified is not mailed again." },
    },
  },

  AuthorProfile: {
    type: "object",
    required: ["userId", "role", "displayName", "bio", "locale"],
    description: "A member's public profile, plus the viewer-specific follow state when a token was presented.",
    properties: {
      userId: TEXT,
      role: { type: "string", enum: [...USER_ROLES] },
      displayName: TEXT,
      bio: TEXT,
      avatarUrl: nullable(TEXT),
      websiteUrl: nullable(TEXT),
      locale: { type: "string", enum: LOCALES },
      followerCount: { type: "integer", minimum: 0 },
      followingCount: { type: "integer", minimum: 0 },
      isFollowing: { type: "boolean", description: "True when the authenticated viewer follows this author." },
      createdAt: TIMESTAMP,
      updatedAt: TIMESTAMP,
    },
  },

  AuthorDirectoryEntry: {
    type: "object",
    required: ["userId", "displayName", "bio", "locale"],
    description: "One row of the public author directory: reach and published-work count, no contact details.",
    properties: {
      userId: TEXT,
      displayName: TEXT,
      bio: TEXT,
      locale: { type: "string", enum: LOCALES },
      followerCount: { type: "integer", minimum: 0 },
      workCount: { type: "integer", minimum: 0 },
    },
  },

  Article: ARTICLE,
  ArticleCard: {
    ...ARTICLE,
    required: [...ARTICLE.required.filter(name => name !== "contentBlocks"), "contentProjection", "reading"],
    description: "Explicit list-only view=card projection. Never an authoring body or a replacement for full detail. Reading length excludes code, images/captions and quote attribution; English counts words, Chinese counts non-whitespace UTF-16 code units.",
    not: { required: ["contentBlocks"] },
    properties: {
      ...Object.fromEntries(Object.entries(ARTICLE.properties).filter(([name]) => name !== "contentBlocks")),
      contentProjection: { type: "string", const: "card" },
      reading: { type: "object", required: ["locale", "length", "poemLines"], properties: {
        locale: { type: "string", enum: LOCALES }, length: { type: "integer", minimum: 0 },
        poemLines: { type: "array", maxItems: 2, items: { type: "string", minLength: 1, maxLength: 20000 }, description: "First paragraph's first two trimmed, nonempty lines; no later-paragraph fallback." },
      } },
    },
  },
  ArticleListEntry: { oneOf: [ref("Article"), ref("ArticleCard")] },

  DeletedArticle: {
    description: "A tombstone in the author's recycle bin: the work plus when it was deleted and what its removal will sweep.",
    allOf: [ref("Article")],
    type: "object",
    properties: {
      deletedAt: TIMESTAMP,
      commentCount: { type: "integer", minimum: 0 },
    },
    required: ["deletedAt", "commentCount"],
  },

  ArticleDeletionReceipt: {
    type: "object",
    required: ["id", "deletedAt"],
    properties: { id: TEXT, deletedAt: TIMESTAMP },
  },

  ArticleView: {
    type: "object",
    required: ["counted", "viewCount"],
    description: "The answer to a view beacon.",
    properties: {
      counted: {
        type: "boolean",
        description:
          "Whether this call moved the number. `false` is a normal answer: the author's own read, or a second visit to the same work on the same UTC day.",
      },
      viewCount: { type: "integer", minimum: 0, description: "The work's total afterwards." },
    },
  },

  ArticleLikeState: {
    type: "object",
    required: ["articleId", "slug", "likeCount", "likedByViewer"],
    properties: {
      articleId: TEXT,
      slug: TEXT,
      likeCount: { type: "integer", minimum: 0 },
      likedByViewer: { type: "boolean" },
    },
  },

  Comment: {
    type: "object",
    required: ["id", "articleId", "authorId", "content", "contentBlocks", "contentBlocksVersion", "createdAt", "editedAt", "locale", "replies"],
    properties: {
      id: TEXT,
      articleId: TEXT,
      authorId: TEXT,
      parentCommentId: nullable(TEXT),
      content: { type: "string", description: "Plain-text rendering that matches the versioned blocks." },
      contentBlocks: CONTENT_BLOCKS,
      contentBlocksVersion: { type: "integer", enum: [0, 1] },
      createdAt: TIMESTAMP,
      updatedAt: TIMESTAMP,
      editedAt: {
        ...NULLABLE_TIMESTAMP,
        description: "When the author last corrected the text, or `null` for a comment as written. Previous text is not retained (ADR 0031).",
      },
      locale: { type: "string", enum: LOCALES },
      author: nullable(ref("AuthorProfile")),
      replies: { type: "array", items: { $ref: "#/components/schemas/Comment" } },
    },
  },

  /**
   * One of the authenticated account's own comments.
   *
   * The work's slug and status travel with the comment so a client can show
   * where the comment is and whether the work is still there without a second
   * request per row. A comment whose work was withdrawn keeps its place in the
   * list — the comment is not lost with the work — and says so through
   * `articleStatus`.
   */
  MyComment: {
    type: "object",
    required: ["id", "articleId", "articleSlug", "articleTitle", "articleStatus", "content", "createdAt", "editedAt", "locale"],
    properties: {
      id: TEXT,
      articleId: TEXT,
      articleSlug: TEXT,
      articleTitle: TEXT,
      articleStatus: { type: "string", enum: ["draft", "published", "deleted"] },
      parentCommentId: nullable(TEXT),
      content: { type: "string", description: "Plain-text rendering that matches the versioned blocks." },
      createdAt: TIMESTAMP,
      editedAt: {
        ...NULLABLE_TIMESTAMP,
        description: "When the author last corrected the text, or `null` for a comment as written.",
      },
      locale: { type: "string", enum: LOCALES },
    },
  },

  Taxonomy: {
    type: "object",
    required: ["id", "kind", "slug", "name", "locale"],
    properties: {
      id: TEXT,
      kind: { type: "string", enum: ["category", "tag"] },
      slug: TEXT,
      name: TEXT,
      description: TEXT,
      locale: { type: "string", enum: LOCALES },
      createdBy: nullable(TEXT),
      articleCount: { type: "integer", minimum: 0 },
    },
  },

  DeletionReceipt: {
    type: "object",
    required: ["deleted"],
    description: "The answer to a delete that succeeded. A row that does not exist is answered 404, and a row the caller may not delete is answered 404 as well where the row is private (a conversation) and 403 where it is already public (a comment, a tag, a category). `deleted` is therefore true whenever a receipt is returned.",
    properties: { deleted: { type: "boolean", description: "True. The receipt is only returned for a row that was deleted; every other outcome is an error status." } },
  },

  MediaAsset: {
    type: "object",
    required: ["id", "ownerId", "contentType", "byteSize", "width", "height", "createdAt"],
    description: "One uploaded, immutable image. The address a content body keeps is `src: /api/media/<id>`.",
    properties: {
      id: TEXT,
      ownerId: TEXT,
      storageKey: TEXT,
      contentType: { type: "string", enum: ["image/webp"] },
      byteSize: { type: "integer", minimum: 1 },
      width: { type: "integer", minimum: 1 },
      height: { type: "integer", minimum: 1 },
      sha256: TEXT,
      createdAt: TIMESTAMP,
      src: { type: "string", description: "Application-relative address: `/api/media/<id>`." },
    },
  },

  MediaLibraryPage: {
    type: "object",
    required: ["items", "nextCursor"],
    properties: {
      items: { type: "array", items: ref("MediaAsset") },
      nextCursor: nullable(TEXT),
    },
  },

  MediaDeletionReceipt: {
    type: "object",
    required: ["id"],
    properties: { id: TEXT },
  },

  Notification: {
    type: "object",
    required: ["id", "eventKey", "payload", "createdAt", "readAt"],
    description: "One inbox row. `userId` is the recipient and is never part of the response.",
    properties: {
      id: TEXT,
      eventKey: TEXT,
      payload: { type: "string", description: "The event payload, serialized as JSON text." },
      createdAt: TIMESTAMP,
      readAt: NULLABLE_TIMESTAMP,
    },
  },

  Message: {
    type: "object",
    required: ["id", "conversationId", "senderId", "body", "createdAt"],
    description:
      "One message. A withdrawn message keeps its row and its place in the conversation: `body` is empty and `revokedAt` says when it was withdrawn (ADR 0070 §6).",
    properties: {
      id: TEXT,
      conversationId: TEXT,
      senderId: TEXT,
      body: { type: "string", maxLength: 20000, description: "The text. Empty for a withdrawn message." },
      createdAt: TIMESTAMP,
      duplicate: { type: "boolean", description: "True when an idempotent replay returned the stored message instead of sending another." },
      replyToMessageId: nullable(TEXT),
      quotedMessageId: nullable(TEXT),
      revokedAt: NULLABLE_TIMESTAMP,
      delivery: {
        ...ref("MessageDelivery"),
        description: "How the delivery went. Present for the author of the message only; a recipient learns nothing about who else read it.",
      },
    },
  },

  MessageDelivery: {
    type: "object",
    required: ["delivered", "read", "suppressed"],
    description:
      "How one message reached its recipients (ADR 0070 §4). `suppressed` counts the recipients it did not reach, because of a block or a receiving preference; the decision was made when the message was written.",
    properties: {
      delivered: { type: "integer", minimum: 0 },
      read: { type: "integer", minimum: 0 },
      suppressed: { type: "integer", minimum: 0 },
    },
  },

  MessageBlock: {
    type: "object",
    required: ["blockerId", "blockedId", "createdAt"],
    description:
      "One block (ADR 0070 §2). A block is enforced symmetrically: the two people can no longer message each other, and neither sees the other's messages.",
    properties: {
      blockerId: TEXT,
      blockedId: TEXT,
      createdAt: TIMESTAMP,
    },
  },

  MessageReceivingPreference: {
    type: "object",
    required: ["userId", "mode", "updatedAt"],
    description:
      "The effective receiving preference of one account (ADR 0070 §3). The per-conversation row wins over the global one; `conversationId` is `null` for the global preference.",
    properties: {
      userId: TEXT,
      conversationId: nullable(TEXT),
      mode: { type: "string", enum: [...MESSAGE_RECEIVING_MODES] },
      updatedAt: TIMESTAMP,
    },
  },

  AccountDeactivationReceipt: {
    type: "object",
    required: ["ok", "revokedSessions"],
    description:
      "The answer to a deactivation (ADR 0070 §7). Every session of the account was ended in the same operation; the records themselves stay where they are.",
    properties: {
      ok: { type: "boolean" },
      revokedSessions: { type: "integer", minimum: 0 },
    },
  },

  AccountLifecycleAuditEntry: {
    type: "object",
    required: ["id", "subjectId", "actorId", "action", "occurredAt", "receipt"],
    description:
      "One account transition (ADR 0071 §5). It names the account that changed and who changed it, and it says what happened to the notice the account holder was sent. It carries no address: this is a record of what happened, not a directory of who exists.",
    properties: {
      id: TEXT,
      subjectId: TEXT,
      actorId: TEXT,
      action: { type: "string", enum: ["deactivated", "reactivated"] },
      occurredAt: TIMESTAMP,
      receipt: {
        type: "object",
        required: ["status", "sentAt", "attempts"],
        properties: {
          status: { type: "string", enum: ["pending", "sent", "failed", "skipped"] },
          sentAt: nullable(TIMESTAMP),
          attempts: { type: "integer", minimum: 0 },
        },
      },
    },
  },

  Conversation: {
    type: "object",
    required: ["id", "participantIds", "createdAt", "lastActivityAt", "unreadCount"],
    properties: {
      id: TEXT,
      createdBy: nullable(TEXT),
      participantIds: { type: "array", items: TEXT },
      createdAt: TIMESTAMP,
      lastActivityAt: TIMESTAMP,
      unreadCount: { type: "integer", minimum: 0 },
      lastMessage: nullable(ref("Message")),
    },
  },

  /* ------------------------------------------------------------------ */
  /* Request bodies                                                      */
  /* ------------------------------------------------------------------ */

  CredentialsRequest: {
    type: "object",
    required: ["email", "password"],
    properties: {
      email: { type: "string", format: "email" },
      password: { type: "string", minLength: 12, maxLength: 128 },
    },
  },

  RefreshTokenRequest: {
    type: "object",
    required: ["refreshToken"],
    properties: { refreshToken: TEXT },
  },

  PasswordResetRequest: {
    type: "object",
    required: ["token", "password"],
    properties: {
      token: { type: "string", description: "Base64url single-use token from the recovery mail. Redeemed in the body, never in a path." },
      password: { type: "string", minLength: 12, maxLength: 128 },
    },
  },

  VerifyEmailRequest: {
    type: "object",
    required: ["token"],
    properties: { token: { type: "string", description: "Single-use token from the verification mail." } },
  },

  ArticleWrite: {
    type: "object",
    required: ["title"],
    description:
      "Create: `title` plus exactly one of `contentBlocks` / `editorState`. Update: `slug` and `publish` are mandatory, and an explicit `locale` replaces that translation of the work. Unknown fields are rejected.",
    properties: {
      slug: { type: "string", description: "Optional on create (derived from the title); mandatory on update." },
      expectedRevision: { type: "string", pattern: "^(0|[1-9][0-9]{0,18})$", description: "PUT only. Compare under the work write lock; an old revision returns 409 ARTICLE_VERSION_CONFLICT without any article/translation/taxonomy changes. Optional for legacy API clients." },
      title: TEXT,
      summary: { type: "string", maxLength: ARTICLE_SUMMARY_MAX_LENGTH, description: "Blank or absent means the server derives one from the body text." },
      locale: { type: "string", enum: LOCALES, description: "Absent keeps the historical `zh-CN` default; a client editing another edition must send its locale." },
      contentBlocks: { type: "array", items: { type: "object" }, description: "Version 0 blocks, or version 1 when `contentBlocksVersion` is 1." },
      editorState: { type: "object", description: "Write-only serialized Lexical state. Normalized to `contentBlocks` before storage; requires `contentBlocksVersion: 1`." },
      contentBlocksVersion: { type: "integer", enum: [0, 1] },
      publish: { type: "boolean" },
      workType: {
        type: "string",
        enum: [...supportedArticleWorkTypes],
        description: "小说 (`novel`) / 诗歌 (`poetry`) / 其他文体 (`other`). Any other value answers 400.",
      },
      categoryIds: { type: "array", items: TEXT },
      tagIds: { type: "array", items: TEXT },
    },
  },

  CommentWrite: {
    type: "object",
    description: "Exactly one of `content` (version 0 plain text) or `contentBlocks` / `editorState` (version 1 rich text).",
    properties: {
      content: { type: "string" },
      contentBlocks: { type: "array", items: { type: "object" } },
      editorState: { type: "object", description: "Write-only serialized Lexical state." },
      contentBlocksVersion: { type: "integer", enum: [0, 1] },
      parentCommentId: nullable(TEXT),
    },
  },

  /**
   * A correction, not a new comment: no `parentCommentId`, because an edit may not
   * move a reply out of the thread it answered.
   */
  CommentUpdate: {
    type: "object",
    description: "Exactly one of `content` (version 0 plain text) or `contentBlocks` / `editorState` (version 1 rich text). An edit replaces the text and stamps `editedAt`; it does not re-notify the thread.",
    properties: {
      content: { type: "string", maxLength: 5000 },
      contentBlocks: { type: "array", items: { type: "object" } },
      editorState: { type: "object", description: "Write-only serialized Lexical state." },
      contentBlocksVersion: { type: "integer", enum: [0, 1] },
    },
  },

  ProfileWrite: {
    type: "object",
    required: ["displayName"],
    description: "Unsupported fields are rejected. `locale` may only be `zh-CN` today.",
    properties: {
      displayName: TEXT,
      bio: TEXT,
      avatarUrl: nullable(TEXT),
      websiteUrl: nullable(TEXT),
      locale: { type: "string", enum: ["zh-CN"] },
    },
  },

  PasswordChange: {
    type: "object",
    required: ["currentPassword", "newPassword"],
    properties: {
      currentPassword: TEXT,
      newPassword: { type: "string", minLength: 12, maxLength: 128 },
    },
  },

  EmailChange: {
    type: "object",
    required: ["password", "email"],
    properties: {
      password: TEXT,
      email: { type: "string", format: "email" },
    },
  },

  RoleWrite: {
    type: "object",
    required: ["role"],
    properties: { role: { type: "string", enum: [...USER_ROLES] } },
  },

  FeaturedWrite: {
    type: "object",
    required: ["articleIds"],
    description: "The whole ordered shelf, not individual moves: two editors cannot interleave into a shelf neither asked for.",
    properties: { articleIds: { type: "array", items: TEXT } },
  },

  TagCreate: {
    type: "object",
    required: ["name"],
    properties: {
      name: { type: "string", minLength: 1, maxLength: 120 },
      locale: { type: "string", enum: ["zh-CN"] },
    },
  },

  TaxonomyCreate: {
    type: "object",
    required: ["kind", "slug", "name"],
    description: "A category is editorial (editors only); a tag is the author's own words.",
    properties: {
      kind: { type: "string", enum: ["category", "tag"] },
      slug: TEXT,
      name: TEXT,
      description: { type: "string", maxLength: 2000 },
      locale: { type: "string", enum: ["zh-CN"] },
    },
  },

  ConversationCreate: {
    type: "object",
    required: ["participantIds"],
    properties: {
      participantIds: { type: "array", minItems: 1, maxItems: 20, items: TEXT },
    },
  },

  ConversationParticipantsWrite: {
    type: "object",
    properties: {
      addUserIds: { type: "array", maxItems: 20, items: TEXT },
      removeUserIds: { type: "array", maxItems: 20, items: TEXT },
    },
  },

  MessageWrite: {
    type: "object",
    required: ["body"],
    description:
      "Create: `body` plus optionally the message this one answers and the message this one quotes (ADR 0070 §5). Both references must name a message of the same conversation that has not been withdrawn.",
    properties: {
      body: { type: "string", minLength: 1, maxLength: 20000, description: "Non-empty, trimmed text." },
      replyToMessageId: { type: "string", format: "uuid", description: "The message this one answers." },
      quotedMessageId: { type: "string", format: "uuid", description: "The message this one quotes." },
    },
  },

  MessageBlockWrite: {
    type: "object",
    required: ["userId"],
    properties: { userId: TEXT },
  },

  MessagePreferenceWrite: {
    type: "object",
    required: ["mode"],
    description:
      "The receiving preference of one account (ADR 0070 §3). `conversationId` narrows it to one conversation; without it the preference is the global default.",
    properties: {
      mode: { type: "string", enum: [...MESSAGE_RECEIVING_MODES] },
      conversationId: TEXT,
    },
  },

  LikeWrite: {
    type: "object",
    required: ["liked"],
    description: "Explicit state, not a toggle, so a retried request cannot flip it back.",
    properties: { liked: { type: "boolean" } },
  },

  /**
   * The bundle a Notion export carries.
   *
   * Deliberately shallow: `blocks` are the application's own versioned block
   * objects, and `properties` are Notion's property values as the exporter wrote
   * them. Pinning either here would put a second copy of somebody else's schema in
   * our contract — and it would be the copy that rots.
   */
  NotionBundle: {
    type: "object",
    required: ["version", "database", "pages"],
    description: "A Notion database export: the database, and its pages with their flattened blocks.",
    properties: {
      version: { type: "integer", enum: [1] },
      database: {
        type: "object",
        required: ["id"],
        properties: { id: TEXT, title: nullable(TEXT) },
      },
      pages: {
        type: "array",
        maxItems: MAX_IMPORT_PAGES,
        items: {
          type: "object",
          required: ["id", "properties", "blocks"],
          properties: {
            id: TEXT,
            properties: { type: "object", description: "Notion property values, keyed by property name." },
            blocks: { type: "array", items: { type: "object" }, description: "The page body, depth-first and flattened." },
            inTrash: { type: "boolean" },
            archived: { type: "boolean" },
          },
        },
      },
    },
  },

  NotionJobRequest: {
    type: "object", required: ["bundle", "planToken"],
    properties: { bundle: ref("NotionBundle"), planToken: { type: "string", maxLength: 524288 } },
  },
  NotionJobStatus: {
    type: "object", required: ["id", "state", "completed", "total", "createdAt", "updatedAt", "expiresAt", "retainUntil", "report", "recovery"],
    properties: {
      id: { type: "string", format: "uuid" }, state: { type: "string", enum: [...NOTION_JOB_STATES] },
      completed: { type: "integer", minimum: 0, maximum: MAX_IMPORT_PAGES }, total: { type: "integer", minimum: 0, maximum: MAX_IMPORT_PAGES },
      createdAt: { type: "integer", description: "Database-clock Unix milliseconds." },
      updatedAt: { type: "integer" }, expiresAt: { type: "integer", description: "The original preview expiry; never extended by workers." },
      retainUntil: { type: "integer", description: "Status retention deadline in Unix milliseconds; reads/maintenance remove expired statuses." },
      recovery: { type: "string", enum: ["none", "preview-again", "review-media-and-preview"] },
      report: nullable(ref("NotionJobReport")),
    },
  },
  NotionJobReport: {
    type: "object", required: ["summary", "pages"],
    properties: {
      summary: { type: "object", required: ["create", "update", "skip", "refused", "failed"], properties:
        Object.fromEntries(["create", "update", "skip", "refused", "failed"].map(action => [action, { type: "integer", minimum: 0, maximum: MAX_IMPORT_PAGES }])) },
      pages: { type: "array", maxItems: MAX_IMPORT_PAGES, items: { type: "object", required: ["ordinal", "action", "locale", "articleId", "issueCodes"], properties: {
        ordinal: { type: "integer", minimum: 1, maximum: MAX_IMPORT_PAGES, description: "One-based report order, not original bundle page order. No source title/id is retained." },
        action: { type: "string", enum: ["create", "update", "skip", "refused", "failed"] },
        locale: { type: "string", enum: ["zh-CN", "zh-TW", "en", ""] }, articleId: nullable({ type: "string", format: "uuid" }),
        issueCodes: { type: "array", uniqueItems: true, items: { type: "string", enum: [...INTERCHANGE_ISSUE_CODES] } },
      } } },
    },
  },

  NotionExport: {
    type: "object",
    required: ["bundle", "report"],
    description:
      "The bundle — exactly what `POST imports.notion` accepts as its `bundle` — and the report of what it could not say. `data.bundle` can be written to a file and pushed to Notion as it is.",
    properties: {
      bundle: ref("NotionBundle"),
      report: ref("NotionExportReport"),
    },
  },

  NotionExportReport: {
    type: "object",
    required: ["works", "missing", "summary"],
    description:
      "Which works travelled, which requested slugs did not, and every place a round trip would differ from the original.",
    properties: {
      works: { type: "array", items: ref("NotionExportWork") },
      missing: {
        type: "array",
        items: { type: "string" },
        description: "Slugs that are not an edition of one of your live works (a deleted work is one of them).",
      },
      summary: {
        type: "object",
        required: ["works", "pages", "missing"],
        properties: {
          works: { type: "integer", minimum: 0 },
          pages: { type: "integer", minimum: 0 },
          missing: { type: "integer", minimum: 0 },
        },
      },
    },
  },

  NotionExportWork: {
    type: "object",
    required: ["slug", "articleId", "title", "primaryLocale", "pages", "issues"],
    properties: {
      slug: { type: "string", description: "The work's address; every page of the work carries it." },
      articleId: TEXT,
      title: TEXT,
      primaryLocale: { type: "string", description: "The edition whose properties and body describe the work." },
      pages: {
        type: "array",
        items: {
          type: "object",
          required: ["locale", "pageId", "provenance", "articleId", "issues"],
          properties: {
            locale: { type: "string" },
            pageId: { type: "string", description: "The id the page carries in the bundle." },
            provenance: {
              type: "string",
              enum: ["notion", "site"],
              description:
                "`notion` means the id is the page this edition was imported from, so writing to it updates that page. `site` means the id was made here (`site:<articleId>:<locale>`) because the work was written in this site.",
            },
            articleId: TEXT,
            issues: ref("InterchangeIssues"),
          },
        },
      },
      issues: ref("InterchangeIssues"),
    },
  },

  NotionFetchRequest: {
    type: "object",
    required: ["token", "mode"],
    description: "The token is a Notion access token — a personal access token, an internal integration secret or an OAuth access token; it is used for this request only and never stored.",
    properties: {
      token: { type: "string", minLength: 20, maxLength: 500, pattern: "^[A-Za-z0-9._~+/-]+=*$", description: "Your Notion access token. Its prefix is not checked (Notion treats tokens as opaque). Never logged or returned." },
      mode: { type: "string", enum: ["rows", "pages"] },
      source: { type: "string", maxLength: 2048, description: "For `rows`: a Notion database link or its 32-character id (a data source id also works)." },
      cursor: { type: ["string", "null"], maxLength: 512, description: "For `rows`: the `cursor` of the previous answer." },
      pageIds: { type: "array", minItems: 1, maxItems: 200, items: { type: "string" }, description: "For `pages`: the page ids still to read." },
    },
  },

  NotionFetchResult: {
    type: "object",
    description: "`rows` answers `source`, `rows` and `cursor`; `pages` answers `pages`, `issues`, `done` and, when Notion's rate limit ended the slice, `retryAfterSeconds`.",
    properties: {
      source: { type: "object", properties: { id: { type: "string" }, title: { type: ["string", "null"] } } },
      rows: { type: "array", items: { type: "object", required: ["id", "properties"], properties: { id: { type: "string" }, properties: { type: "object", additionalProperties: true }, inTrash: { type: "boolean" }, archived: { type: "boolean" }, createdTime: { type: "string", format: "date-time", description: "Notion's created_time for the page; metadata only, never part of a bundle." } } } },
      cursor: { type: ["string", "null"] },
      pages: { type: "array", items: { type: "object", required: ["id", "blocks"], properties: { id: { type: "string" }, blocks: { type: "array", items: { type: "object", additionalProperties: true } } } } },
      issues: { type: "array", items: { type: "object", required: ["id", "code"], properties: { id: { type: "string" }, code: { type: "string", enum: ["too-many-blocks", "page-too-large", "fetch-timeout", "page-unavailable", "fetch-failed"] } } } },
      done: { type: "array", items: { type: "string" } },
      retryAfterSeconds: { type: "integer", minimum: 1 },
    },
  },

  NotionOAuthStatus: {
    type: "object",
    required: ["enabled"],
    properties: {
      enabled: { type: "boolean", description: "Whether `NOTION_OAUTH_CLIENT_ID`, `NOTION_OAUTH_CLIENT_SECRET` and a valid `NOTION_OAUTH_REDIRECT_URI` are configured and pulling is on." },
    },
  },

  NotionOAuthStart: {
    type: "object",
    required: ["authorizeUrl", "state", "expiresInSeconds"],
    properties: {
      authorizeUrl: { type: "string", format: "uri", description: "Notion's authorize URL with `client_id`, `response_type=code`, `owner=user`, the configured `redirect_uri` and `state`." },
      state: { type: "string", description: "Signed for this session; valid once, for 10 minutes. Not stored on the server." },
      expiresInSeconds: { type: "integer", minimum: 1 },
    },
  },

  NotionOAuthExchangeRequest: {
    type: "object",
    required: ["code", "state"],
    properties: {
      code: { type: "string", minLength: 1, maxLength: 512, description: "The authorization code from the callback URL. Never logged or returned." },
      state: { type: "string", maxLength: 200, description: "The `state` from the callback URL; must be the one `start` issued to this session." },
    },
  },

  NotionOAuthGrant: {
    type: "object",
    required: ["accessToken", "workspaceName"],
    description: "The access token is returned once and stored nowhere; use it as the `token` of `POST imports.notion.fetch`. Notion's refresh token is discarded.",
    properties: {
      accessToken: { type: "string" },
      workspaceName: { type: ["string", "null"] },
    },
  },

  NotionImportRequest: {
    type: "object",
    required: ["bundle"],
    description:
      "A dry run unless `apply` is `true`. A dry run is a pure read: it creates no works, no tags, and no links, and its `pages` describe what would happen.",
    properties: {
      bundle: ref("NotionBundle"),
      apply: { type: "boolean", default: false, description: "`true` applies this authenticated preview, comparing target/provenance state in the write transaction." },
      planToken: { type: "string", maxLength: 512 * 1024, description: "Required when apply is true. The unchanged planToken returned by preview for this authenticated actor and exact selected bundle. Expires in 15 minutes; invalid tokens return 409 IMPORT_PLAN_INVALID." },
    },
  },

  /**
   * The mapping's issue list, shared by both reports.
   *
   * One component rather than two inline copies: an export reports the same codes
   * an import does (and two of its own), so a client that switches on `code`
   * reads one enum in either direction.
   */
  InterchangeIssues: {
    type: "array",
    description: "Every place the mapping could not carry something verbatim.",
    items: {
      type: "object",
      required: ["code", "detail"],
      properties: {
        code: { type: "string", enum: [...INTERCHANGE_ISSUE_CODES] },
        detail: TEXT,
      },
    },
  },

  NotionImportReport: {
    type: "object",
    required: ["applied", "database", "summary", "pages"],
    description:
      "One line per page. `applied: false` means nothing was written and every action below is a plan.",
    properties: {
      applied: { type: "boolean" },
      planToken: { type: "string", description: "Authenticated preview token, present only on dry runs. Database-local; do not log it or edit it." },
      planExpiresAt: TIMESTAMP,
      database: {
        type: "object",
        required: ["id"],
        properties: { id: TEXT, title: nullable(TEXT) },
      },
      summary: {
        type: "object",
        required: ["create", "update", "skip", "refused", "failed"],
        properties: {
          create: { type: "integer", minimum: 0 },
          update: { type: "integer", minimum: 0 },
          skip: { type: "integer", minimum: 0 },
          refused: { type: "integer", minimum: 0 },
          failed: { type: "integer", minimum: 0 },
        },
      },
      pages: {
        type: "array",
        items: {
          type: "object",
          required: ["externalId", "title", "locale", "action", "slug", "articleId", "detail", "issues"],
          properties: {
            externalId: { type: "string", description: "The Notion page id this edition came from." },
            title: TEXT,
            locale: { type: "string", description: "The edition's locale; empty for a page that could not become a work." },
            action: { type: "string", enum: ["create", "update", "skip", "refused", "failed"] },
            slug: { type: "string", description: "The address of the work this edition belongs to." },
            articleId: nullable(TEXT),
            detail: { type: "string", description: "One line a human can read." },
            issues: ref("InterchangeIssues"),
          },
        },
      },
    },
  },
});

/**
 * Media library page bounds.
 *
 * Written here rather than imported from `application/media-assets.ts` because
 * that module loads `sharp`, and the contract must be buildable — and servable —
 * without an image toolchain. `openapi.test.ts` asserts these numbers equal
 * `MEDIA_PAGE_SIZE` and `MEDIA_PAGE_SIZE_MAX`, so the duplication cannot rot.
 */
export const MEDIA_LIMIT_BOUNDS = Object.freeze({ default: 24, min: 1, max: 60 });
