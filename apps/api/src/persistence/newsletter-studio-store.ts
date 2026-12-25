/**
 * Durable Newsletter Studio & Double Opt-In Outbox Store (SQLite & PostgreSQL).
 *
 * Implements persistence for migration `0047_newsletter_studio_and_opt_in.sql`
 * (PostgreSQL) and `sqlite/0033_newsletter_studio_and_opt_in.sql` (SQLite):
 * - Publication ownership & RBAC (`newsletter_publications`)
 * - Newsletter issue drafts (`newsletter_drafts`)
 * - Editorial calendar items (`newsletter_calendar_events`)
 * - Encrypted double opt-in confirmation outbox (`newsletter_opt_in_outbox`)
 * - Publication-scoped studio queries over subscribers, campaigns, deliveries,
 *   and suppressions.
 */

import type { PgDatabase, PgRow } from "./postgres-driver.ts";
import { isoDate, isoDateOrNull, type SqliteRow, type SqliteRunner } from "./sqlite.ts";
import type {
  DeliveryStatus,
  PersistedDelivery,
  PersistedSubscriber,
  PersistedSuppression,
  SubscriberStatus,
  SuppressionReason,
} from "./newsletter-store.ts";

export interface PersistedPublication {
  readonly id: string;
  readonly ownerUserId: string;
  readonly title: string;
  readonly subtitle: string;
  readonly fromName: string;
  readonly defaultLocale: "zh-CN" | "en";
  readonly createdAtIso: string;
  readonly updatedAtIso: string;
}

export type NewsletterDraftStatus = "draft" | "scheduled" | "dispatched";

export interface PersistedNewsletterDraft {
  readonly id: string;
  readonly publicationId: string;
  readonly issueNumber: number;
  readonly subject: string;
  readonly previewText: string;
  readonly markdownBody: string;
  readonly segment: string;
  readonly status: NewsletterDraftStatus;
  readonly scheduledForIso: string | null;
  readonly campaignId: string | null;
  readonly createdAtIso: string;
  readonly updatedAtIso: string;
}

export type EditorialEventKind = "essay" | "newsletter" | "salon" | "deadline";
export type EditorialEventStatus = "planned" | "in_progress" | "ready" | "published";

export interface PersistedCalendarEvent {
  readonly id: string;
  readonly publicationId: string;
  readonly title: string;
  readonly dateIso: string;
  readonly kind: EditorialEventKind;
  readonly status: EditorialEventStatus;
  readonly notes: string;
  readonly createdAtIso: string;
  readonly updatedAtIso: string;
}

export type OptInOutboxStatus = "pending" | "leased" | "completed" | "dead_letter";

export interface PersistedOptInOutboxJob {
  readonly id: string;
  readonly subscriberId: string;
  readonly publicationId: string;
  readonly recipientEmail: string;
  readonly locale: "zh-CN" | "en";
  readonly idempotencyKey: string;
  readonly subject: string;
  readonly confirmationUrlEncrypted: string;
  readonly status: OptInOutboxStatus;
  readonly leaseToken: string | null;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly providerKind: string | null;
  readonly providerMessageId: string | null;
  readonly lastErrorCode: string | null;
  readonly lastErrorMessage: string | null;
  readonly availableAtIso: string;
  readonly createdAtIso: string;
  readonly updatedAtIso: string;
}

export interface PersistedCampaignSummary {
  readonly id: string;
  readonly publicationId: string;
  readonly issueNumber: number;
  readonly segment: string;
  readonly idempotencyKey: string;
  readonly subject: string;
  readonly status: string;
  readonly createdAtIso: string;
  readonly updatedAtIso: string;
  readonly queuedCount: number;
  readonly retryingCount: number;
  readonly acceptedCount: number;
  readonly deliveredCount: number;
  readonly bouncedCount: number;
  readonly complainedCount: number;
  readonly failedCount: number;
}

export interface SaveDraftInput {
  readonly id: string;
  readonly publicationId: string;
  readonly issueNumber: number;
  readonly subject: string;
  readonly previewText: string;
  readonly markdownBody: string;
  readonly segment: string;
  readonly status: NewsletterDraftStatus;
  readonly scheduledForIso: string | null;
  readonly nowIso: string;
}

export interface SaveCalendarEventInput {
  readonly id: string;
  readonly publicationId: string;
  readonly title: string;
  readonly dateIso: string;
  readonly kind: EditorialEventKind;
  readonly status: EditorialEventStatus;
  readonly notes: string;
  readonly nowIso: string;
}

export interface EnqueueOptInOutboxInput {
  readonly id: string;
  readonly subscriberId: string;
  readonly publicationId: string;
  readonly recipientEmail: string;
  readonly locale: "zh-CN" | "en";
  readonly idempotencyKey: string;
  readonly subject: string;
  readonly confirmationUrlEncrypted: string;
  readonly maxAttempts: number;
  readonly nowIso: string;
}

export interface NewsletterStudioStore {
  readonly dialect: "sqlite" | "postgres";
  ensurePublicationForOwner(params: {
    readonly publicationId: string;
    readonly ownerUserId: string;
    readonly title: string;
    readonly subtitle: string;
    readonly fromName: string;
    readonly defaultLocale: "zh-CN" | "en";
    readonly nowIso: string;
  }): Promise<PersistedPublication>;
  getPublicationById(publicationId: string): Promise<PersistedPublication | null>;
  listPublicationsForOwner(ownerUserId: string): Promise<readonly PersistedPublication[]>;
  listDrafts(publicationId: string): Promise<readonly PersistedNewsletterDraft[]>;
  saveDraft(input: SaveDraftInput): Promise<PersistedNewsletterDraft>;
  markDraftDispatched(params: {
    readonly draftId: string;
    readonly publicationId: string;
    readonly campaignId: string;
    readonly nowIso: string;
  }): Promise<void>;
  listCalendarEvents(publicationId: string): Promise<readonly PersistedCalendarEvent[]>;
  saveCalendarEvent(input: SaveCalendarEventInput): Promise<PersistedCalendarEvent>;
  deleteCalendarEvent(params: {
    readonly eventId: string;
    readonly publicationId: string;
  }): Promise<boolean>;
  listSubscribersForPublication(
    publicationId: string,
    limit?: number,
  ): Promise<readonly PersistedSubscriber[]>;
  listSuppressions(limit?: number): Promise<readonly PersistedSuppression[]>;
  listSuppressionsForPublication(
    publicationId: string,
    limit?: number,
  ): Promise<readonly PersistedSuppression[]>;
  listCampaignSummaries(
    publicationId: string,
    limit?: number,
  ): Promise<readonly PersistedCampaignSummary[]>;
  listRecentDeliveries(
    publicationId: string,
    limit?: number,
  ): Promise<readonly PersistedDelivery[]>;
  enqueueOptInOutbox(input: EnqueueOptInOutboxInput): Promise<PersistedOptInOutboxJob>;
  findRecentOptInOutboxForEmail(params: {
    readonly publicationId: string;
    readonly recipientEmail: string;
    readonly sinceIso: string;
  }): Promise<PersistedOptInOutboxJob | null>;
  claimOptInOutboxBatch(params: {
    readonly workerId: string;
    readonly leaseToken: string;
    readonly leaseExpiresAtIso: string;
    readonly limit: number;
    readonly nowIso: string;
    readonly publicationId?: string;
    readonly outboxId?: string;
  }): Promise<readonly PersistedOptInOutboxJob[]>;
  markOptInOutboxCompleted(params: {
    readonly outboxId: string;
    readonly leaseToken: string;
    readonly providerKind: string;
    readonly providerMessageId: string;
    readonly nowIso: string;
  }): Promise<boolean>;
  markOptInOutboxFailure(params: {
    readonly outboxId: string;
    readonly leaseToken: string;
    readonly errorCode: string;
    readonly errorMessage: string;
    readonly nextAttemptAtIso: string | null;
    readonly deadLetter: boolean;
    readonly nowIso: string;
  }): Promise<boolean>;
  listOptInOutboxJobs(
    publicationId: string,
    limit?: number,
  ): Promise<readonly PersistedOptInOutboxJob[]>;
}

function mapPublicationRow(row: SqliteRow | PgRow): PersistedPublication {
  return {
    id: String(row.id),
    ownerUserId: String(row.owner_user_id),
    title: String(row.title),
    subtitle: String(row.subtitle ?? ""),
    fromName: String(row.from_name ?? "No Wave"),
    defaultLocale: row.default_locale === "en" ? "en" : "zh-CN",
    createdAtIso: isoDate(row.created_at),
    updatedAtIso: isoDate(row.updated_at),
  };
}

function mapDraftRow(row: SqliteRow | PgRow): PersistedNewsletterDraft {
  return {
    id: String(row.id),
    publicationId: String(row.publication_id),
    issueNumber: Number(row.issue_number),
    subject: String(row.subject),
    previewText: String(row.preview_text ?? ""),
    markdownBody: String(row.markdown_body ?? ""),
    segment: String(row.segment ?? "all"),
    status: String(row.status) as NewsletterDraftStatus,
    scheduledForIso: isoDateOrNull(row.scheduled_for),
    campaignId: row.campaign_id ? String(row.campaign_id) : null,
    createdAtIso: isoDate(row.created_at),
    updatedAtIso: isoDate(row.updated_at),
  };
}

function mapCalendarEventRow(row: SqliteRow | PgRow): PersistedCalendarEvent {
  return {
    id: String(row.id),
    publicationId: String(row.publication_id),
    title: String(row.title),
    dateIso: String(row.date_iso),
    kind: String(row.kind) as EditorialEventKind,
    status: String(row.status) as EditorialEventStatus,
    notes: String(row.notes ?? ""),
    createdAtIso: isoDate(row.created_at),
    updatedAtIso: isoDate(row.updated_at),
  };
}

function mapOptInOutboxRow(row: SqliteRow | PgRow): PersistedOptInOutboxJob {
  return {
    id: String(row.id),
    subscriberId: String(row.subscriber_id),
    publicationId: String(row.publication_id),
    recipientEmail: String(row.recipient_email),
    locale: row.locale === "en" ? "en" : "zh-CN",
    idempotencyKey: String(row.idempotency_key),
    subject: String(row.subject),
    confirmationUrlEncrypted: String(row.confirmation_url_encrypted),
    status: String(row.status) as OptInOutboxStatus,
    leaseToken: row.lease_token ? String(row.lease_token) : null,
    attempts: Number(row.attempts ?? 0),
    maxAttempts: Number(row.max_attempts ?? 5),
    providerKind: row.provider_kind ? String(row.provider_kind) : null,
    providerMessageId: row.provider_message_id ? String(row.provider_message_id) : null,
    lastErrorCode: row.last_error_code ? String(row.last_error_code) : null,
    lastErrorMessage: row.last_error_message ? String(row.last_error_message) : null,
    availableAtIso: isoDate(row.available_at),
    createdAtIso: isoDate(row.created_at),
    updatedAtIso: isoDate(row.updated_at),
  };
}

function mapSubscriberRow(row: SqliteRow | PgRow): PersistedSubscriber {
  let segments: string[] = ["all"];
  if (typeof row.segments_json === "string") {
    try {
      const parsed = JSON.parse(row.segments_json) as unknown;
      if (Array.isArray(parsed)) {
        segments = parsed.filter((s): s is string => typeof s === "string");
      }
    } catch {
      segments = ["all"];
    }
  }
  const confirmedAtIso = isoDateOrNull(row.confirmed_at);
  return {
    subscriberId: String(row.id),
    publicationId: row.publication_id ? String(row.publication_id) : "default",
    email: String(row.email),
    locale: row.locale === "en" ? "en" : "zh-CN",
    tier: row.tier === "patron" ? "patron" : "free",
    segments,
    status: String(row.status) as SubscriberStatus,
    createdAtIso: isoDate(row.created_at),
    ...(confirmedAtIso ? { confirmedAtIso } : {}),
    updatedAtIso: isoDate(row.updated_at),
  };
}

function mapSuppressionRow(row: SqliteRow | PgRow): PersistedSuppression {
  return {
    email: String(row.email),
    reason: String(row.reason) as SuppressionReason,
    sourceEventId: row.source_event_id ? String(row.source_event_id) : null,
    suppressedAtIso: isoDate(row.suppressed_at),
    updatedAtIso: isoDate(row.updated_at),
  };
}

function mapDeliveryRow(row: SqliteRow | PgRow): PersistedDelivery {
  return {
    deliveryId: String(row.id),
    campaignId: String(row.campaign_id),
    subscriberId: String(row.subscriber_id),
    recipientEmail: String(row.recipient_email),
    idempotencyKey: String(row.idempotency_key),
    status: String(row.status) as DeliveryStatus,
    providerKind: row.provider_kind ? String(row.provider_kind) : null,
    providerMessageId: row.provider_message_id ? String(row.provider_message_id) : null,
    attemptCount: Number(row.attempt_count ?? 0),
    lastErrorCode: row.last_error_code ? String(row.last_error_code) : null,
    lastErrorMessage: row.last_error_message ? String(row.last_error_message) : null,
    nextAttemptAtIso: isoDateOrNull(row.next_attempt_at),
    createdAtIso: isoDate(row.created_at),
    updatedAtIso: isoDate(row.updated_at),
  };
}

function mapCampaignSummaryRow(row: SqliteRow | PgRow): PersistedCampaignSummary {
  return {
    id: String(row.id),
    publicationId: String(row.publication_id),
    issueNumber: Number(row.issue_number),
    segment: String(row.segment),
    idempotencyKey: String(row.idempotency_key),
    subject: String(row.subject),
    status: String(row.status),
    createdAtIso: isoDate(row.created_at),
    updatedAtIso: isoDate(row.updated_at),
    queuedCount: Number(row.queued_count ?? 0),
    retryingCount: Number(row.retrying_count ?? 0),
    acceptedCount: Number(row.accepted_count ?? 0),
    deliveredCount: Number(row.delivered_count ?? 0),
    bouncedCount: Number(row.bounced_count ?? 0),
    complainedCount: Number(row.complained_count ?? 0),
    failedCount: Number(row.failed_count ?? 0),
  };
}

export function createSqliteNewsletterStudioStore(db: SqliteRunner): NewsletterStudioStore {
  return {
    dialect: "sqlite",

    async ensurePublicationForOwner(params) {
      const existing = db
        .prepare(
          `SELECT * FROM newsletter_publications WHERE owner_user_id = ? ORDER BY created_at ASC LIMIT 1`,
        )
        .get(params.ownerUserId);
      if (existing) return mapPublicationRow(existing);

      db.prepare(
        `INSERT INTO newsletter_publications (id, owner_user_id, title, subtitle, from_name, default_locale, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        params.publicationId,
        params.ownerUserId,
        params.title,
        params.subtitle,
        params.fromName,
        params.defaultLocale,
        params.nowIso,
        params.nowIso,
      );
      const created = db
        .prepare(`SELECT * FROM newsletter_publications WHERE id = ?`)
        .get(params.publicationId);
      if (!created) throw new Error("Failed to create newsletter publication.");
      return mapPublicationRow(created);
    },

    async getPublicationById(publicationId) {
      const row = db
        .prepare(`SELECT * FROM newsletter_publications WHERE id = ?`)
        .get(publicationId);
      return row ? mapPublicationRow(row) : null;
    },

    async listPublicationsForOwner(ownerUserId) {
      const rows = db
        .prepare(
          `SELECT * FROM newsletter_publications WHERE owner_user_id = ? ORDER BY created_at ASC`,
        )
        .all(ownerUserId);
      return rows.map(mapPublicationRow);
    },

    async listDrafts(publicationId) {
      const rows = db
        .prepare(
          `SELECT * FROM newsletter_drafts WHERE publication_id = ? ORDER BY updated_at DESC`,
        )
        .all(publicationId);
      return rows.map(mapDraftRow);
    },

    async saveDraft(input) {
      const existing = db
        .prepare(`SELECT * FROM newsletter_drafts WHERE id = ? AND publication_id = ?`)
        .get(input.id, input.publicationId);
      if (existing) {
        db.prepare(
          `UPDATE newsletter_drafts
           SET issue_number = ?, subject = ?, preview_text = ?, markdown_body = ?,
               segment = ?, status = ?, scheduled_for = ?, updated_at = ?
           WHERE id = ? AND publication_id = ?`,
        ).run(
          input.issueNumber,
          input.subject,
          input.previewText,
          input.markdownBody,
          input.segment,
          input.status,
          input.scheduledForIso,
          input.nowIso,
          input.id,
          input.publicationId,
        );
      } else {
        db.prepare(
          `INSERT INTO newsletter_drafts (
             id, publication_id, issue_number, subject, preview_text, markdown_body,
             segment, status, scheduled_for, campaign_id, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
        ).run(
          input.id,
          input.publicationId,
          input.issueNumber,
          input.subject,
          input.previewText,
          input.markdownBody,
          input.segment,
          input.status,
          input.scheduledForIso,
          input.nowIso,
          input.nowIso,
        );
      }
      const row = db
        .prepare(`SELECT * FROM newsletter_drafts WHERE id = ? AND publication_id = ?`)
        .get(input.id, input.publicationId);
      if (!row) throw new Error("Failed to persist newsletter draft.");
      return mapDraftRow(row);
    },

    async markDraftDispatched(params) {
      db.prepare(
        `UPDATE newsletter_drafts
         SET status = 'dispatched', campaign_id = ?, updated_at = ?
         WHERE id = ? AND publication_id = ?`,
      ).run(params.campaignId, params.nowIso, params.draftId, params.publicationId);
    },

    async listCalendarEvents(publicationId) {
      const rows = db
        .prepare(
          `SELECT * FROM newsletter_calendar_events WHERE publication_id = ? ORDER BY date_iso ASC, created_at ASC`,
        )
        .all(publicationId);
      return rows.map(mapCalendarEventRow);
    },

    async saveCalendarEvent(input) {
      const existing = db
        .prepare(`SELECT * FROM newsletter_calendar_events WHERE id = ? AND publication_id = ?`)
        .get(input.id, input.publicationId);
      if (existing) {
        db.prepare(
          `UPDATE newsletter_calendar_events
           SET title = ?, date_iso = ?, kind = ?, status = ?, notes = ?, updated_at = ?
           WHERE id = ? AND publication_id = ?`,
        ).run(
          input.title,
          input.dateIso,
          input.kind,
          input.status,
          input.notes,
          input.nowIso,
          input.id,
          input.publicationId,
        );
      } else {
        db.prepare(
          `INSERT INTO newsletter_calendar_events (
             id, publication_id, title, date_iso, kind, status, notes, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          input.id,
          input.publicationId,
          input.title,
          input.dateIso,
          input.kind,
          input.status,
          input.notes,
          input.nowIso,
          input.nowIso,
        );
      }
      const row = db
        .prepare(`SELECT * FROM newsletter_calendar_events WHERE id = ? AND publication_id = ?`)
        .get(input.id, input.publicationId);
      if (!row) throw new Error("Failed to persist editorial calendar event.");
      return mapCalendarEventRow(row);
    },

    async deleteCalendarEvent(params) {
      const res = db
        .prepare(`DELETE FROM newsletter_calendar_events WHERE id = ? AND publication_id = ?`)
        .run(params.eventId, params.publicationId);
      return Number(res.changes ?? 0) > 0;
    },

    async listSubscribersForPublication(publicationId, limit = 200) {
      const rows = db
        .prepare(
          `SELECT * FROM newsletter_subscribers
           WHERE publication_id = ?
           ORDER BY updated_at DESC LIMIT ?`,
        )
        .all(publicationId, limit);
      return rows.map(mapSubscriberRow);
    },

    async listSuppressions(limit = 200) {
      const rows = db
        .prepare(`SELECT * FROM newsletter_suppressions ORDER BY suppressed_at DESC LIMIT ?`)
        .all(limit);
      return rows.map(mapSuppressionRow);
    },

    async listSuppressionsForPublication(publicationId, limit = 200) {
      const rows = db
        .prepare(
          `SELECT email, reason, source_event_id, suppressed_at, updated_at
           FROM (
             SELECT s.email, s.reason, s.source_event_id, s.suppressed_at, s.updated_at
             FROM newsletter_suppressions s
             INNER JOIN newsletter_subscribers sub ON sub.email = s.email
             WHERE sub.publication_id = ?
             UNION ALL
             SELECT sub.email, 'unsubscribed' AS reason, NULL AS source_event_id,
                    sub.updated_at AS suppressed_at, sub.updated_at
             FROM newsletter_subscribers sub
             WHERE sub.publication_id = ?
               AND sub.status = 'unsubscribed'
               AND NOT EXISTS (
                 SELECT 1 FROM newsletter_suppressions s WHERE s.email = sub.email
               )
           ) scoped_suppressions
           ORDER BY suppressed_at DESC LIMIT ?`,
        )
        .all(publicationId, publicationId, limit);
      return rows.map(mapSuppressionRow);
    },

    async listCampaignSummaries(publicationId, limit = 50) {
      const rows = db
        .prepare(
          `SELECT c.*,
             SUM(CASE WHEN d.status = 'queued' THEN 1 ELSE 0 END) AS queued_count,
             SUM(CASE WHEN d.status = 'retrying' THEN 1 ELSE 0 END) AS retrying_count,
             SUM(CASE WHEN d.status = 'accepted' THEN 1 ELSE 0 END) AS accepted_count,
             SUM(CASE WHEN d.status = 'delivered' THEN 1 ELSE 0 END) AS delivered_count,
             SUM(CASE WHEN d.status = 'bounced' THEN 1 ELSE 0 END) AS bounced_count,
             SUM(CASE WHEN d.status = 'complained' THEN 1 ELSE 0 END) AS complained_count,
             SUM(CASE WHEN d.status = 'failed' THEN 1 ELSE 0 END) AS failed_count
           FROM newsletter_campaigns c
           LEFT JOIN newsletter_deliveries d ON d.campaign_id = c.id
           WHERE c.publication_id = ?
           GROUP BY c.id
           ORDER BY c.created_at DESC
           LIMIT ?`,
        )
        .all(publicationId, limit);
      return rows.map(mapCampaignSummaryRow);
    },

    async listRecentDeliveries(publicationId, limit = 100) {
      const rows = db
        .prepare(
          `SELECT d.*
           FROM newsletter_deliveries d
           INNER JOIN newsletter_campaigns c ON c.id = d.campaign_id
           WHERE c.publication_id = ?
           ORDER BY d.updated_at DESC
           LIMIT ?`,
        )
        .all(publicationId, limit);
      return rows.map(mapDeliveryRow);
    },

    async enqueueOptInOutbox(input) {
      db.prepare(
        `INSERT INTO newsletter_opt_in_outbox (
           id, subscriber_id, publication_id, recipient_email, locale, idempotency_key,
           subject, confirmation_url_encrypted, status, attempts, max_attempts,
           available_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?, ?)
         ON CONFLICT(idempotency_key) DO NOTHING`,
      ).run(
        input.id,
        input.subscriberId,
        input.publicationId,
        input.recipientEmail,
        input.locale,
        input.idempotencyKey,
        input.subject,
        input.confirmationUrlEncrypted,
        input.maxAttempts,
        input.nowIso,
        input.nowIso,
        input.nowIso,
      );
      const row = db
        .prepare(`SELECT * FROM newsletter_opt_in_outbox WHERE idempotency_key = ?`)
        .get(input.idempotencyKey);
      if (!row) throw new Error("Failed to enqueue opt-in outbox event.");
      return mapOptInOutboxRow(row);
    },

    async findRecentOptInOutboxForEmail(params) {
      const row = db
        .prepare(
          `SELECT * FROM newsletter_opt_in_outbox
           WHERE publication_id = ? AND recipient_email = ? AND created_at >= ?
           ORDER BY created_at DESC LIMIT 1`,
        )
        .get(params.publicationId, params.recipientEmail, params.sinceIso);
      return row ? mapOptInOutboxRow(row) : null;
    },

    async claimOptInOutboxBatch(params) {
      const claimed: PersistedOptInOutboxJob[] = [];
      db.exec("BEGIN IMMEDIATE");
      try {
        const whereClauses = [
          `((status = 'pending' AND available_at <= ?) OR (status = 'leased' AND lease_expires_at <= ?))`,
        ];
        const queryArgs: (string | number)[] = [params.nowIso, params.nowIso];
        if (params.publicationId) {
          whereClauses.push(`publication_id = ?`);
          queryArgs.push(params.publicationId);
        }
        if (params.outboxId) {
          whereClauses.push(`id = ?`);
          queryArgs.push(params.outboxId);
        }
        queryArgs.push(params.limit);

        const candidates = db
          .prepare(
            `SELECT * FROM newsletter_opt_in_outbox
             WHERE ${whereClauses.join(" AND ")}
             ORDER BY available_at ASC, created_at ASC, id ASC
             LIMIT ?`,
          )
          .all(...queryArgs);

        for (const candidate of candidates) {
          const id = String(candidate.id);
          const nextAttempts = Number(candidate.attempts ?? 0) + 1;
          const res = db
            .prepare(
              `UPDATE newsletter_opt_in_outbox
               SET status = 'leased', lease_owner = ?, lease_token = ?, lease_expires_at = ?,
                   attempts = ?, updated_at = ?
               WHERE id = ?
                 AND ((status = 'pending' AND available_at <= ?)
                   OR (status = 'leased' AND lease_expires_at <= ?))`,
            )
            .run(
              params.workerId,
              params.leaseToken,
              params.leaseExpiresAtIso,
              nextAttempts,
              params.nowIso,
              id,
              params.nowIso,
              params.nowIso,
            );
          if (Number(res.changes ?? 0) === 1) {
            const updated = db
              .prepare(`SELECT * FROM newsletter_opt_in_outbox WHERE id = ?`)
              .get(id);
            if (updated) claimed.push(mapOptInOutboxRow(updated));
          }
        }
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
      return claimed;
    },

    async markOptInOutboxCompleted(params) {
      const res = db
        .prepare(
          `UPDATE newsletter_opt_in_outbox
           SET status = 'completed', provider_kind = ?, provider_message_id = ?,
               lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL,
               last_error_code = NULL, last_error_message = NULL, updated_at = ?
           WHERE id = ? AND status = 'leased' AND lease_token = ?`,
        )
        .run(
          params.providerKind,
          params.providerMessageId,
          params.nowIso,
          params.outboxId,
          params.leaseToken,
        );
      return Number(res.changes ?? 0) === 1;
    },

    async markOptInOutboxFailure(params) {
      const nextStatus = params.deadLetter ? "dead_letter" : "pending";
      const res = db
        .prepare(
          `UPDATE newsletter_opt_in_outbox
           SET status = ?, last_error_code = ?, last_error_message = ?,
               available_at = COALESCE(?, available_at),
               lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL,
               updated_at = ?
           WHERE id = ? AND status = 'leased' AND lease_token = ?`,
        )
        .run(
          nextStatus,
          params.errorCode,
          params.errorMessage.slice(0, 500),
          params.nextAttemptAtIso,
          params.nowIso,
          params.outboxId,
          params.leaseToken,
        );
      return Number(res.changes ?? 0) === 1;
    },

    async listOptInOutboxJobs(publicationId, limit = 50) {
      const rows = db
        .prepare(
          `SELECT * FROM newsletter_opt_in_outbox
           WHERE publication_id = ?
           ORDER BY updated_at DESC LIMIT ?`,
        )
        .all(publicationId, limit);
      return rows.map(mapOptInOutboxRow);
    },
  };
}

export function createPostgresNewsletterStudioStore(db: PgDatabase): NewsletterStudioStore {
  return {
    dialect: "postgres",

    async ensurePublicationForOwner(params) {
      const existing = await db.unsafe<Record<string, unknown>>(
        `SELECT * FROM newsletter_publications WHERE owner_user_id = $1 ORDER BY created_at ASC LIMIT 1`,
        [params.ownerUserId],
      );
      if (existing[0]) return mapPublicationRow(existing[0]);

      const inserted = await db.unsafe<Record<string, unknown>>(
        `INSERT INTO newsletter_publications (id, owner_user_id, title, subtitle, from_name, default_locale, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (id) DO UPDATE SET updated_at = EXCLUDED.updated_at
         RETURNING *`,
        [
          params.publicationId,
          params.ownerUserId,
          params.title,
          params.subtitle,
          params.fromName,
          params.defaultLocale,
          params.nowIso,
          params.nowIso,
        ],
      );
      return mapPublicationRow(inserted[0]!);
    },

    async getPublicationById(publicationId) {
      const rows = await db.unsafe<Record<string, unknown>>(
        `SELECT * FROM newsletter_publications WHERE id = $1`,
        [publicationId],
      );
      return rows[0] ? mapPublicationRow(rows[0]) : null;
    },

    async listPublicationsForOwner(ownerUserId) {
      const rows = await db.unsafe<Record<string, unknown>>(
        `SELECT * FROM newsletter_publications WHERE owner_user_id = $1 ORDER BY created_at ASC`,
        [ownerUserId],
      );
      return rows.map(mapPublicationRow);
    },

    async listDrafts(publicationId) {
      const rows = await db.unsafe<Record<string, unknown>>(
        `SELECT * FROM newsletter_drafts WHERE publication_id = $1 ORDER BY updated_at DESC`,
        [publicationId],
      );
      return rows.map(mapDraftRow);
    },

    async saveDraft(input) {
      const rows = await db.unsafe<Record<string, unknown>>(
        `INSERT INTO newsletter_drafts (
           id, publication_id, issue_number, subject, preview_text, markdown_body,
           segment, status, scheduled_for, campaign_id, created_at, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NULL, $10, $11)
         ON CONFLICT (id) DO UPDATE SET
           issue_number = EXCLUDED.issue_number,
           subject = EXCLUDED.subject,
           preview_text = EXCLUDED.preview_text,
           markdown_body = EXCLUDED.markdown_body,
           segment = EXCLUDED.segment,
           status = EXCLUDED.status,
           scheduled_for = EXCLUDED.scheduled_for,
           updated_at = EXCLUDED.updated_at
         WHERE newsletter_drafts.publication_id = EXCLUDED.publication_id
         RETURNING *`,
        [
          input.id,
          input.publicationId,
          input.issueNumber,
          input.subject,
          input.previewText,
          input.markdownBody,
          input.segment,
          input.status,
          input.scheduledForIso,
          input.nowIso,
          input.nowIso,
        ],
      );
      if (!rows[0]) throw new Error("Draft publication mismatch or write rejected.");
      return mapDraftRow(rows[0]);
    },

    async markDraftDispatched(params) {
      await db.unsafe(
        `UPDATE newsletter_drafts
         SET status = 'dispatched', campaign_id = $1, updated_at = $2
         WHERE id = $3 AND publication_id = $4`,
        [params.campaignId, params.nowIso, params.draftId, params.publicationId],
      );
    },

    async listCalendarEvents(publicationId) {
      const rows = await db.unsafe<Record<string, unknown>>(
        `SELECT * FROM newsletter_calendar_events WHERE publication_id = $1 ORDER BY date_iso ASC, created_at ASC`,
        [publicationId],
      );
      return rows.map(mapCalendarEventRow);
    },

    async saveCalendarEvent(input) {
      const rows = await db.unsafe<Record<string, unknown>>(
        `INSERT INTO newsletter_calendar_events (
           id, publication_id, title, date_iso, kind, status, notes, created_at, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (id) DO UPDATE SET
           title = EXCLUDED.title,
           date_iso = EXCLUDED.date_iso,
           kind = EXCLUDED.kind,
           status = EXCLUDED.status,
           notes = EXCLUDED.notes,
           updated_at = EXCLUDED.updated_at
         WHERE newsletter_calendar_events.publication_id = EXCLUDED.publication_id
         RETURNING *`,
        [
          input.id,
          input.publicationId,
          input.title,
          input.dateIso,
          input.kind,
          input.status,
          input.notes,
          input.nowIso,
          input.nowIso,
        ],
      );
      if (!rows[0]) throw new Error("Calendar event publication mismatch or write rejected.");
      return mapCalendarEventRow(rows[0]);
    },

    async deleteCalendarEvent(params) {
      const rows = await db.unsafe<{ id: string }>(
        `DELETE FROM newsletter_calendar_events WHERE id = $1 AND publication_id = $2 RETURNING id`,
        [params.eventId, params.publicationId],
      );
      return rows.length > 0;
    },

    async listSubscribersForPublication(publicationId, limit = 200) {
      const rows = await db.unsafe<Record<string, unknown>>(
        `SELECT * FROM newsletter_subscribers
         WHERE publication_id = $1
         ORDER BY updated_at DESC LIMIT $2`,
        [publicationId, limit],
      );
      return rows.map(mapSubscriberRow);
    },

    async listSuppressions(limit = 200) {
      const rows = await db.unsafe<Record<string, unknown>>(
        `SELECT * FROM newsletter_suppressions ORDER BY suppressed_at DESC LIMIT $1`,
        [limit],
      );
      return rows.map(mapSuppressionRow);
    },

    async listSuppressionsForPublication(publicationId, limit = 200) {
      const rows = await db.unsafe<Record<string, unknown>>(
        `SELECT email, reason, source_event_id, suppressed_at, updated_at
         FROM (
           SELECT s.email, s.reason, s.source_event_id, s.suppressed_at, s.updated_at
           FROM newsletter_suppressions s
           INNER JOIN newsletter_subscribers sub ON sub.email = s.email
           WHERE sub.publication_id = $1
           UNION ALL
           SELECT sub.email, 'unsubscribed' AS reason, NULL::text AS source_event_id,
                  sub.updated_at AS suppressed_at, sub.updated_at
           FROM newsletter_subscribers sub
           WHERE sub.publication_id = $1
             AND sub.status = 'unsubscribed'
             AND NOT EXISTS (
               SELECT 1 FROM newsletter_suppressions s WHERE s.email = sub.email
             )
         ) scoped_suppressions
         ORDER BY suppressed_at DESC LIMIT $2`,
        [publicationId, limit],
      );
      return rows.map(mapSuppressionRow);
    },

    async listCampaignSummaries(publicationId, limit = 50) {
      const rows = await db.unsafe<Record<string, unknown>>(
        `SELECT c.*,
           SUM(CASE WHEN d.status = 'queued' THEN 1 ELSE 0 END) AS queued_count,
           SUM(CASE WHEN d.status = 'retrying' THEN 1 ELSE 0 END) AS retrying_count,
           SUM(CASE WHEN d.status = 'accepted' THEN 1 ELSE 0 END) AS accepted_count,
           SUM(CASE WHEN d.status = 'delivered' THEN 1 ELSE 0 END) AS delivered_count,
           SUM(CASE WHEN d.status = 'bounced' THEN 1 ELSE 0 END) AS bounced_count,
           SUM(CASE WHEN d.status = 'complained' THEN 1 ELSE 0 END) AS complained_count,
           SUM(CASE WHEN d.status = 'failed' THEN 1 ELSE 0 END) AS failed_count
         FROM newsletter_campaigns c
         LEFT JOIN newsletter_deliveries d ON d.campaign_id = c.id
         WHERE c.publication_id = $1
         GROUP BY c.id
         ORDER BY c.created_at DESC
         LIMIT $2`,
        [publicationId, limit],
      );
      return rows.map(mapCampaignSummaryRow);
    },

    async listRecentDeliveries(publicationId, limit = 100) {
      const rows = await db.unsafe<Record<string, unknown>>(
        `SELECT d.*
         FROM newsletter_deliveries d
         INNER JOIN newsletter_campaigns c ON c.id = d.campaign_id
         WHERE c.publication_id = $1
         ORDER BY d.updated_at DESC
         LIMIT $2`,
        [publicationId, limit],
      );
      return rows.map(mapDeliveryRow);
    },

    async enqueueOptInOutbox(input) {
      await db.unsafe(
        `INSERT INTO newsletter_opt_in_outbox (
           id, subscriber_id, publication_id, recipient_email, locale, idempotency_key,
           subject, confirmation_url_encrypted, status, attempts, max_attempts,
           available_at, created_at, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending', 0, $9, $10, $11, $12)
         ON CONFLICT (idempotency_key) DO NOTHING`,
        [
          input.id,
          input.subscriberId,
          input.publicationId,
          input.recipientEmail,
          input.locale,
          input.idempotencyKey,
          input.subject,
          input.confirmationUrlEncrypted,
          input.maxAttempts,
          input.nowIso,
          input.nowIso,
          input.nowIso,
        ],
      );
      const rows = await db.unsafe<Record<string, unknown>>(
        `SELECT * FROM newsletter_opt_in_outbox WHERE idempotency_key = $1`,
        [input.idempotencyKey],
      );
      return mapOptInOutboxRow(rows[0]!);
    },

    async findRecentOptInOutboxForEmail(params) {
      const rows = await db.unsafe<Record<string, unknown>>(
        `SELECT * FROM newsletter_opt_in_outbox
         WHERE publication_id = $1 AND recipient_email = $2 AND created_at >= $3
         ORDER BY created_at DESC LIMIT 1`,
        [params.publicationId, params.recipientEmail, params.sinceIso],
      );
      return rows[0] ? mapOptInOutboxRow(rows[0]) : null;
    },

    async claimOptInOutboxBatch(params) {
      const whereClauses = [
        `((status = 'pending' AND available_at <= $1) OR (status = 'leased' AND lease_expires_at <= $1))`,
      ];
      const args: (string | number)[] = [
        params.nowIso,
        params.limit,
        params.workerId,
        params.leaseToken,
        params.leaseExpiresAtIso,
      ];
      if (params.publicationId) {
        args.push(params.publicationId);
        whereClauses.push(`publication_id = $${args.length}`);
      }
      if (params.outboxId) {
        args.push(params.outboxId);
        whereClauses.push(`id = $${args.length}`);
      }
      const rows = await db.unsafe<Record<string, unknown>>(
        `WITH next_jobs AS (
           SELECT id FROM newsletter_opt_in_outbox
           WHERE ${whereClauses.join(" AND ")}
           ORDER BY available_at ASC, created_at ASC, id ASC
           FOR UPDATE SKIP LOCKED
           LIMIT $2
         )
         UPDATE newsletter_opt_in_outbox o
         SET status = 'leased',
             lease_owner = $3,
             lease_token = $4,
             lease_expires_at = $5,
             attempts = o.attempts + 1,
             updated_at = $1
         FROM next_jobs
         WHERE o.id = next_jobs.id
         RETURNING o.*`,
        args,
      );
      return rows.map(mapOptInOutboxRow);
    },

    async markOptInOutboxCompleted(params) {
      const rows = await db.unsafe<{ id: string }>(
        `UPDATE newsletter_opt_in_outbox
         SET status = 'completed',
             provider_kind = $1,
             provider_message_id = $2,
             lease_owner = NULL,
             lease_token = NULL,
             lease_expires_at = NULL,
             last_error_code = NULL,
             last_error_message = NULL,
             updated_at = $3
         WHERE id = $4 AND status = 'leased' AND lease_token = $5
         RETURNING id`,
        [
          params.providerKind,
          params.providerMessageId,
          params.nowIso,
          params.outboxId,
          params.leaseToken,
        ],
      );
      return rows.length > 0;
    },

    async markOptInOutboxFailure(params) {
      const nextStatus = params.deadLetter ? "dead_letter" : "pending";
      const rows = await db.unsafe<{ id: string }>(
        `UPDATE newsletter_opt_in_outbox
         SET status = $1,
             last_error_code = $2,
             last_error_message = $3,
             available_at = COALESCE($4, available_at),
             lease_owner = NULL,
             lease_token = NULL,
             lease_expires_at = NULL,
             updated_at = $5
         WHERE id = $6 AND status = 'leased' AND lease_token = $7
         RETURNING id`,
        [
          nextStatus,
          params.errorCode,
          params.errorMessage.slice(0, 500),
          params.nextAttemptAtIso,
          params.nowIso,
          params.outboxId,
          params.leaseToken,
        ],
      );
      return rows.length > 0;
    },

    async listOptInOutboxJobs(publicationId, limit = 50) {
      const rows = await db.unsafe<Record<string, unknown>>(
        `SELECT * FROM newsletter_opt_in_outbox
         WHERE publication_id = $1
         ORDER BY updated_at DESC LIMIT $2`,
        [publicationId, limit],
      );
      return rows.map(mapOptInOutboxRow);
    },
  };
}
