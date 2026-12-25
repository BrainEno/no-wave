/**
 * Durable Newsletter Persistence Store (SQLite & PostgreSQL).
 *
 * Persists all newsletter state in relational tables defined by migrations
 * `0046_newsletter_orchestration.sql` (PostgreSQL) and
 * `sqlite/0032_newsletter_orchestration.sql` (SQLite):
 * - newsletter_subscribers
 * - newsletter_subscription_tokens (SHA-256 hashes only)
 * - newsletter_suppressions
 * - newsletter_campaigns
 * - newsletter_deliveries
 * - newsletter_idempotency_records
 * - newsletter_outbox_events (lease-based multi-worker queue)
 * - newsletter_provider_events (deduplicated webhook log)
 */

import { timingSafeEqual } from 'node:crypto';
import type { PgDatabase, PgRow } from './postgres-driver.ts';
import { isoDate, isoDateOrNull, type SqliteRow, type SqliteRunner } from './sqlite.ts';

export type SubscriberStatus =
  | 'pending_opt_in'
  | 'active'
  | 'unsubscribed'
  | 'bounced'
  | 'complained';

export type SuppressionReason = 'unsubscribed' | 'hard_bounce' | 'complaint';

export type DeliveryStatus =
  | 'queued'
  | 'retrying'
  | 'accepted'
  | 'delivered'
  | 'bounced'
  | 'complained'
  | 'failed';

export type ProviderWebhookEventType =
  | 'delivered'
  | 'hard_bounce'
  | 'soft_bounce'
  | 'complaint'
  | 'unsubscribe';

export interface PersistedSubscriber {
  readonly subscriberId: string;
  readonly publicationId: string;
  readonly email: string;
  readonly locale: 'zh-CN' | 'en';
  readonly tier: 'free' | 'patron';
  readonly segments: readonly string[];
  readonly status: SubscriberStatus;
  readonly createdAtIso: string;
  readonly confirmedAtIso?: string;
  readonly updatedAtIso: string;
}

export interface PersistedSuppression {
  readonly email: string;
  readonly reason: SuppressionReason;
  readonly sourceEventId: string | null;
  readonly suppressedAtIso: string;
  readonly updatedAtIso: string;
}

export interface PersistedDelivery {
  readonly deliveryId: string;
  readonly campaignId: string;
  readonly subscriberId: string;
  readonly recipientEmail: string;
  readonly idempotencyKey: string;
  readonly status: DeliveryStatus;
  readonly providerKind: string | null;
  readonly providerMessageId: string | null;
  readonly attemptCount: number;
  readonly lastErrorCode: string | null;
  readonly lastErrorMessage: string | null;
  readonly nextAttemptAtIso: string | null;
  readonly createdAtIso: string;
  readonly updatedAtIso: string;
}

export interface ClaimedOutboxJob {
  readonly outboxId: string;
  readonly deliveryId: string;
  readonly campaignId: string;
  readonly publicationId: string;
  readonly subscriberId: string;
  readonly recipientEmail: string;
  readonly deliveryIdempotencyKey: string;
  readonly subject: string;
  readonly htmlBody: string;
  readonly textBody: string;
  readonly unsubscribeBaseUrl: string;
  readonly leaseToken: string;
  readonly attempts: number;
  readonly maxAttempts: number;
}

export interface EnqueueCampaignInput {
  readonly campaignId: string;
  readonly publicationId: string;
  readonly issueNumber: number;
  readonly segment: string;
  readonly idempotencyKey: string;
  readonly subject: string;
  readonly htmlBody: string;
  readonly textBody: string;
  readonly unsubscribeBaseUrl: string;
  readonly maxAttempts: number;
  readonly nowIso: string;
}

export interface EnqueueCampaignReceipt {
  readonly campaignId: string;
  readonly idempotencyKey: string;
  readonly publicationId: string;
  readonly issueNumber: number;
  readonly segment: string;
  readonly queuedAtIso: string;
  readonly eligibleRecipientCount: number;
  readonly queuedCount: number;
  readonly skippedAlreadyQueuedCount: number;
  readonly suppressedCount: number;
  readonly replayed: boolean;
}

export interface ConsumeOptInResult {
  readonly ok: boolean;
  readonly errorCode?:
    | 'SUBSCRIBER_NOT_FOUND'
    | 'CANNOT_CONFIRM_STATUS'
    | 'INVALID_OPT_IN_TOKEN'
    | 'TOKEN_EXPIRED'
    | 'TOKEN_ALREADY_USED';
  readonly subscriber?: PersistedSubscriber;
}

export interface ConsumeUnsubscribeResult {
  readonly ok: boolean;
  readonly alreadySuppressed: boolean;
  readonly alreadyUnsubscribed?: boolean;
  readonly email?: string;
  readonly subscriberId?: string;
  readonly publicationId?: string;
  readonly errorCode?: 'INVALID_UNSUBSCRIBE_TOKEN' | 'TOKEN_EXPIRED';
}

export interface WebhookProcessResult {
  readonly duplicate: boolean;
  readonly deliveryUpdated: boolean;
  readonly suppressed: boolean;
}

export interface NewsletterStore {
  findSubscriberByEmail(email: string, publicationId: string): Promise<PersistedSubscriber | null>;
  findSubscriberById(subscriberId: string): Promise<PersistedSubscriber | null>;
  findSuppression(email: string): Promise<PersistedSuppression | null>;
  listSubscribers(publicationId?: string): Promise<readonly PersistedSubscriber[]>;
  createPendingSubscription(params: {
    readonly subscriberId: string;
    readonly publicationId?: string;
    readonly email: string;
    readonly locale: 'zh-CN' | 'en';
    readonly tier: 'free' | 'patron';
    readonly segments: readonly string[];
    readonly tokenId: string;
    readonly tokenHash: string;
    readonly tokenExpiresAtIso: string;
    readonly nowIso: string;
  }): Promise<
    | { readonly ok: true; readonly subscriber: PersistedSubscriber }
    | { readonly ok: false; readonly errorCode: 'EMAIL_SUPPRESSED'; readonly reason: SuppressionReason }
  >;
  consumeOptInToken(params: {
    readonly email: string;
    readonly tokenHash: string;
    readonly publicationId?: string;
    readonly nowIso: string;
  }): Promise<ConsumeOptInResult>;
  issueUnsubscribeToken(params: {
    readonly subscriberId: string;
    readonly publicationId: string;
    readonly tokenId: string;
    readonly tokenHash: string;
    readonly expiresAtIso: string;
    readonly nowIso: string;
  }): Promise<void>;
  consumeUnsubscribeToken(params: {
    readonly tokenHash: string;
    readonly publicationId?: string;
    readonly nowIso: string;
  }): Promise<ConsumeUnsubscribeResult>;
  suppressEmail(params: {
    readonly email: string;
    readonly reason: SuppressionReason;
    readonly sourceEventId: string | null;
    readonly nowIso: string;
  }): Promise<PersistedSuppression>;
  enqueueCampaignDispatch(params: EnqueueCampaignInput): Promise<EnqueueCampaignReceipt>;
  claimOutboxBatch(params: {
    readonly workerId: string;
    readonly leaseToken: string;
    readonly leaseExpiresAtIso: string;
    readonly limit: number;
    readonly nowIso: string;
    readonly publicationId?: string;
  }): Promise<readonly ClaimedOutboxJob[]>;
  markOutboxAccepted(params: {
    readonly outboxId: string;
    readonly leaseToken: string;
    readonly deliveryId: string;
    readonly providerKind: string;
    readonly providerMessageId: string;
    readonly nowIso: string;
  }): Promise<boolean>;
  markOutboxFailure(params: {
    readonly outboxId: string;
    readonly leaseToken: string;
    readonly deliveryId: string;
    readonly errorCode: string;
    readonly errorMessage: string;
    readonly nextAttemptAtIso: string | null;
    readonly deadLetter: boolean;
    readonly nowIso: string;
  }): Promise<boolean>;
  recordProviderWebhookEvent(params: {
    readonly eventId: string;
    readonly providerKind: string;
    readonly providerEventId: string;
    readonly providerMessageId: string | null;
    readonly eventType: ProviderWebhookEventType;
    readonly recipientEmail: string;
    readonly payloadJson: string;
    readonly nowIso: string;
  }): Promise<WebhookProcessResult>;
  listDeliveriesForCampaign(campaignId: string): Promise<readonly PersistedDelivery[]>;
  countPendingOutboxEvents(): Promise<number>;
}

function hashesMatchConstantTime(expectedHex: string, actualHex: string): boolean {
  const a = Buffer.from(expectedHex, 'utf8');
  const b = Buffer.from(actualHex, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function parseSegments(raw: unknown): string[] {
  if (typeof raw !== 'string') return ['all'];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) {
      return parsed.filter((s): s is string => typeof s === 'string');
    }
  } catch {
    // Fallback to default segment
  }
  return ['all'];
}

function mapSubscriberRow(row: SqliteRow | PgRow): PersistedSubscriber {
  const confirmedAtIso = isoDateOrNull(row.confirmed_at);
  return {
    subscriberId: String(row.id),
    publicationId: row.publication_id ? String(row.publication_id) : 'default',
    email: String(row.email),
    locale: row.locale === 'en' ? 'en' : 'zh-CN',
    tier: row.tier === 'patron' ? 'patron' : 'free',
    segments: parseSegments(row.segments_json),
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

function canTransitionDeliveryStatus(current: DeliveryStatus, next: DeliveryStatus): boolean {
  if (current === next) return false;
  if (current === 'complained' || current === 'bounced') {
    // Terminal negative states never regress back to delivered/accepted
    return false;
  }
  if (current === 'delivered' && (next === 'bounced' || next === 'complained')) {
    return true;
  }
  return true;
}

function webhookEventToDeliveryStatus(eventType: ProviderWebhookEventType): DeliveryStatus | null {
  switch (eventType) {
    case 'delivered':
      return 'delivered';
    case 'hard_bounce':
      return 'bounced';
    case 'complaint':
      return 'complained';
    case 'soft_bounce':
    case 'unsubscribe':
      return null;
  }
}

function webhookEventToGlobalSuppressionReason(
  eventType: ProviderWebhookEventType,
): 'hard_bounce' | 'complaint' | null {
  switch (eventType) {
    case 'hard_bounce':
      return 'hard_bounce';
    case 'complaint':
      return 'complaint';
    case 'unsubscribe':
    case 'delivered':
    case 'soft_bounce':
      return null;
  }
}

function suppressionReasonToSubscriberStatus(reason: SuppressionReason): SubscriberStatus {
  switch (reason) {
    case 'hard_bounce':
      return 'bounced';
    case 'complaint':
      return 'complained';
    case 'unsubscribed':
      return 'unsubscribed';
  }
}

function withSqliteImmediateTransaction<T>(db: SqliteRunner, work: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Preserve original error
    }
    throw error;
  }
}

export function createSqliteNewsletterStore(db: SqliteRunner): NewsletterStore {
  return {
    async findSubscriberByEmail(email, publicationId) {
      const row = db
        .prepare('SELECT * FROM newsletter_subscribers WHERE publication_id = ? AND email = ?')
        .get(publicationId, email);
      return row ? mapSubscriberRow(row) : null;
    },

    async findSubscriberById(subscriberId) {
      const row = db
        .prepare('SELECT * FROM newsletter_subscribers WHERE id = ?')
        .get(subscriberId);
      return row ? mapSubscriberRow(row) : null;
    },

    async findSuppression(email) {
      const row = db
        .prepare('SELECT * FROM newsletter_suppressions WHERE email = ?')
        .get(email);
      return row ? mapSuppressionRow(row) : null;
    },

    async listSubscribers(publicationId) {
      const rows = publicationId
        ? db
            .prepare(
              'SELECT * FROM newsletter_subscribers WHERE publication_id = ? ORDER BY created_at ASC, id ASC',
            )
            .all(publicationId)
        : db
            .prepare('SELECT * FROM newsletter_subscribers ORDER BY created_at ASC, id ASC')
            .all();
      return rows.map(mapSubscriberRow);
    },

    async createPendingSubscription(params) {
      return withSqliteImmediateTransaction(db, () => {
        const suppressed = db
          .prepare('SELECT * FROM newsletter_suppressions WHERE email = ?')
          .get(params.email);
        if (suppressed) {
          return {
            ok: false as const,
            errorCode: 'EMAIL_SUPPRESSED' as const,
            reason: String(suppressed.reason) as SuppressionReason,
          };
        }

        const publicationId = params.publicationId?.trim() || 'default';
        const existing = db
          .prepare('SELECT * FROM newsletter_subscribers WHERE publication_id = ? AND email = ?')
          .get(publicationId, params.email);

        if (existing) {
          const existingStatus = String(existing.status) as SubscriberStatus;
          if (
            existingStatus === 'unsubscribed' ||
            existingStatus === 'bounced' ||
            existingStatus === 'complained'
          ) {
            return {
              ok: false as const,
              errorCode: 'EMAIL_SUPPRESSED' as const,
              reason:
                existingStatus === 'bounced'
                  ? 'hard_bounce'
                  : existingStatus === 'complained'
                    ? 'complaint'
                    : 'unsubscribed',
            };
          }
          if (existingStatus === 'active') {
            return { ok: true as const, subscriber: mapSubscriberRow(existing) };
          }
          db.prepare(
            `UPDATE newsletter_subscribers
             SET locale = ?, tier = ?, segments_json = ?, status = 'pending_opt_in', updated_at = ?
             WHERE id = ? AND publication_id = ?`,
          ).run(
            params.locale,
            params.tier,
            JSON.stringify(params.segments),
            params.nowIso,
            String(existing.id),
            publicationId,
          );
          db.prepare(
            `INSERT INTO newsletter_subscription_tokens
             (id, subscriber_id, publication_id, token_hash, purpose, expires_at, consumed_at, created_at)
             VALUES (?, ?, ?, ?, 'opt_in', ?, NULL, ?)`,
          ).run(
            params.tokenId,
            String(existing.id),
            publicationId,
            params.tokenHash,
            params.tokenExpiresAtIso,
            params.nowIso,
          );
          const updated = db
            .prepare('SELECT * FROM newsletter_subscribers WHERE id = ?')
            .get(String(existing.id))!;
          return { ok: true as const, subscriber: mapSubscriberRow(updated) };
        }

        db.prepare(
          `INSERT INTO newsletter_subscribers
           (id, publication_id, email, locale, tier, segments_json, status, created_at, confirmed_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'pending_opt_in', ?, NULL, ?)`,
        ).run(
          params.subscriberId,
          publicationId,
          params.email,
          params.locale,
          params.tier,
          JSON.stringify(params.segments),
          params.nowIso,
          params.nowIso,
        );

        db.prepare(
          `INSERT INTO newsletter_subscription_tokens
           (id, subscriber_id, publication_id, token_hash, purpose, expires_at, consumed_at, created_at)
           VALUES (?, ?, ?, ?, 'opt_in', ?, NULL, ?)`,
        ).run(
          params.tokenId,
          params.subscriberId,
          publicationId,
          params.tokenHash,
          params.tokenExpiresAtIso,
          params.nowIso,
        );

        const inserted = db
          .prepare('SELECT * FROM newsletter_subscribers WHERE id = ?')
          .get(params.subscriberId)!;
        return { ok: true as const, subscriber: mapSubscriberRow(inserted) };
      });
    },

    async consumeOptInToken(params) {
      return withSqliteImmediateTransaction(db, () => {
        const tokenRow = db
          .prepare(
            `SELECT t.id AS token_id, t.subscriber_id, t.publication_id AS token_publication_id,
                    t.token_hash, t.expires_at, t.consumed_at,
                    s.id AS sub_id, s.publication_id AS sub_publication_id,
                    s.email AS sub_email, s.status AS sub_status
             FROM newsletter_subscription_tokens t
             JOIN newsletter_subscribers s ON s.id = t.subscriber_id
             WHERE t.token_hash = ? AND t.purpose = 'opt_in'`,
          )
          .get(params.tokenHash);

        if (!tokenRow) {
          return { ok: false, errorCode: 'INVALID_OPT_IN_TOKEN' };
        }
        if (!hashesMatchConstantTime(String(tokenRow.token_hash), params.tokenHash)) {
          return { ok: false, errorCode: 'INVALID_OPT_IN_TOKEN' };
        }
        if (String(tokenRow.sub_email) !== params.email) {
          return { ok: false, errorCode: 'INVALID_OPT_IN_TOKEN' };
        }
        const tokenPubId = String(tokenRow.token_publication_id);
        const subPubId = String(tokenRow.sub_publication_id);
        if (tokenPubId !== subPubId) {
          return { ok: false, errorCode: 'INVALID_OPT_IN_TOKEN' };
        }
        if (params.publicationId && tokenPubId !== params.publicationId.trim()) {
          return { ok: false, errorCode: 'INVALID_OPT_IN_TOKEN' };
        }
        if (tokenRow.consumed_at) {
          return { ok: false, errorCode: 'TOKEN_ALREADY_USED' };
        }
        if (Date.parse(String(tokenRow.expires_at)) <= Date.parse(params.nowIso)) {
          return { ok: false, errorCode: 'TOKEN_EXPIRED' };
        }
        const status = String(tokenRow.sub_status) as SubscriberStatus;
        if (status !== 'pending_opt_in') {
          return { ok: false, errorCode: 'CANNOT_CONFIRM_STATUS' };
        }

        const consumeRes = db
          .prepare(
            `UPDATE newsletter_subscription_tokens
             SET consumed_at = ?
             WHERE id = ? AND consumed_at IS NULL`,
          )
          .run(params.nowIso, String(tokenRow.token_id));
        if (Number(consumeRes.changes) !== 1) {
          return { ok: false, errorCode: 'TOKEN_ALREADY_USED' };
        }

        db.prepare(
          `UPDATE newsletter_subscribers
           SET status = 'active', confirmed_at = ?, updated_at = ?
           WHERE id = ? AND publication_id = ?`,
        ).run(params.nowIso, params.nowIso, String(tokenRow.sub_id), subPubId);

        const confirmed = db
          .prepare('SELECT * FROM newsletter_subscribers WHERE id = ?')
          .get(String(tokenRow.sub_id))!;
        return { ok: true, subscriber: mapSubscriberRow(confirmed) };
      });
    },

    async issueUnsubscribeToken(params) {
      db.prepare(
        `INSERT INTO newsletter_subscription_tokens
         (id, subscriber_id, publication_id, token_hash, purpose, expires_at, consumed_at, created_at)
         VALUES (?, ?, ?, ?, 'unsubscribe', ?, NULL, ?)`,
      ).run(
        params.tokenId,
        params.subscriberId,
        params.publicationId,
        params.tokenHash,
        params.expiresAtIso,
        params.nowIso,
      );
    },

    async consumeUnsubscribeToken(params) {
      return withSqliteImmediateTransaction(db, () => {
        const tokenRow = db
          .prepare(
            `SELECT t.id AS token_id, t.subscriber_id, t.publication_id AS token_publication_id,
                    t.token_hash, t.expires_at, t.consumed_at,
                    s.email AS subscriber_email, s.publication_id AS subscriber_publication_id,
                    s.status AS subscriber_status
             FROM newsletter_subscription_tokens t
             JOIN newsletter_subscribers s ON s.id = t.subscriber_id
             WHERE t.token_hash = ? AND t.purpose = 'unsubscribe'`,
          )
          .get(params.tokenHash);
        if (!tokenRow) {
          return { ok: false, alreadySuppressed: false, errorCode: 'INVALID_UNSUBSCRIBE_TOKEN' };
        }
        if (!hashesMatchConstantTime(String(tokenRow.token_hash), params.tokenHash)) {
          return { ok: false, alreadySuppressed: false, errorCode: 'INVALID_UNSUBSCRIBE_TOKEN' };
        }
        const tokenPubId = String(tokenRow.token_publication_id);
        const subPubId = String(tokenRow.subscriber_publication_id);
        if (tokenPubId !== subPubId) {
          return { ok: false, alreadySuppressed: false, errorCode: 'INVALID_UNSUBSCRIBE_TOKEN' };
        }
        if (params.publicationId && tokenPubId !== params.publicationId.trim()) {
          return { ok: false, alreadySuppressed: false, errorCode: 'INVALID_UNSUBSCRIBE_TOKEN' };
        }
        if (Date.parse(String(tokenRow.expires_at)) <= Date.parse(params.nowIso)) {
          return { ok: false, alreadySuppressed: false, errorCode: 'TOKEN_EXPIRED' };
        }

        const email = String(tokenRow.subscriber_email);
        const subscriberId = String(tokenRow.subscriber_id);
        const currentStatus = String(tokenRow.subscriber_status) as SubscriberStatus;
        const alreadyUnsubscribed =
          currentStatus === 'unsubscribed' ||
          currentStatus === 'bounced' ||
          currentStatus === 'complained' ||
          Boolean(tokenRow.consumed_at);

        if (!tokenRow.consumed_at) {
          db.prepare(
            'UPDATE newsletter_subscription_tokens SET consumed_at = ? WHERE id = ?',
          ).run(params.nowIso, String(tokenRow.token_id));
        }

        // RFC 8058 One-Click Unsubscribe is strictly publication-scoped:
        // update ONLY the target subscriber row and NEVER write a global
        // platform suppression that would block other publications.
        db.prepare(
          `UPDATE newsletter_subscribers
           SET status = CASE WHEN status IN ('bounced', 'complained') THEN status ELSE 'unsubscribed' END,
               updated_at = ?
           WHERE id = ? AND publication_id = ?`,
        ).run(params.nowIso, subscriberId, subPubId);

        return {
          ok: true,
          alreadySuppressed: alreadyUnsubscribed,
          alreadyUnsubscribed,
          email,
          subscriberId,
          publicationId: subPubId,
        };
      });
    },

    async suppressEmail(params) {
      return withSqliteImmediateTransaction(db, () => {
        db.prepare(
          `INSERT INTO newsletter_suppressions (email, reason, source_event_id, suppressed_at, updated_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(email) DO UPDATE SET
             reason = CASE
               WHEN newsletter_suppressions.reason = 'complaint' THEN 'complaint'
               WHEN excluded.reason = 'complaint' THEN 'complaint'
               WHEN newsletter_suppressions.reason = 'hard_bounce' THEN 'hard_bounce'
               ELSE excluded.reason
             END,
             source_event_id = COALESCE(excluded.source_event_id, newsletter_suppressions.source_event_id),
             updated_at = excluded.updated_at`,
        ).run(params.email, params.reason, params.sourceEventId, params.nowIso, params.nowIso);

        const nextStatus = suppressionReasonToSubscriberStatus(params.reason);
        db.prepare(
          `UPDATE newsletter_subscribers SET status = ?, updated_at = ? WHERE email = ?`,
        ).run(nextStatus, params.nowIso, params.email);

        const row = db
          .prepare('SELECT * FROM newsletter_suppressions WHERE email = ?')
          .get(params.email)!;
        return mapSuppressionRow(row);
      });
    },

    async enqueueCampaignDispatch(params) {
      return withSqliteImmediateTransaction(db, () => {
        const existingIdem = db
          .prepare(
            `SELECT result_json FROM newsletter_idempotency_records
             WHERE scope = 'campaign_dispatch' AND idempotency_key = ?`,
          )
          .get(params.idempotencyKey);

        if (existingIdem) {
          const saved = JSON.parse(String(existingIdem.result_json)) as EnqueueCampaignReceipt;
          return { ...saved, replayed: true };
        }

        db.prepare(
          `INSERT INTO newsletter_campaigns
           (id, publication_id, issue_number, segment, idempotency_key, subject, html_body, text_body, unsubscribe_base_url, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?)`,
        ).run(
          params.campaignId,
          params.publicationId,
          params.issueNumber,
          params.segment,
          params.idempotencyKey,
          params.subject,
          params.htmlBody,
          params.textBody,
          params.unsubscribeBaseUrl,
          params.nowIso,
          params.nowIso,
        );

        const allSubs = db
          .prepare(
            'SELECT * FROM newsletter_subscribers WHERE publication_id = ? ORDER BY created_at ASC, id ASC',
          )
          .all(params.publicationId)
          .map(mapSubscriberRow);

        const suppressedRows = db.prepare('SELECT email FROM newsletter_suppressions').all();
        const suppressedSet = new Set(suppressedRows.map((r) => String(r.email)));

        let eligibleRecipientCount = 0;
        let queuedCount = 0;
        let skippedAlreadyQueuedCount = 0;
        let suppressedCount = 0;

        for (const sub of allSubs) {
          if (
            suppressedSet.has(sub.email) ||
            sub.status === 'unsubscribed' ||
            sub.status === 'bounced' ||
            sub.status === 'complained'
          ) {
            suppressedCount += 1;
            continue;
          }
          if (sub.status !== 'active') continue;
          if (!sub.segments.includes(params.segment)) continue;

          eligibleRecipientCount += 1;
          const deliveryIdempotencyKey = `${params.idempotencyKey}:${sub.subscriberId}`;
          const deliveryId = `dlv_${params.campaignId}_${sub.subscriberId}`;
          const outboxId = `obx_${params.campaignId}_${sub.subscriberId}`;

          const insertDelivery = db
            .prepare(
              `INSERT OR IGNORE INTO newsletter_deliveries
               (id, campaign_id, subscriber_id, recipient_email, idempotency_key, status, attempt_count, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, 'queued', 0, ?, ?)`,
            )
            .run(
              deliveryId,
              params.campaignId,
              sub.subscriberId,
              sub.email,
              deliveryIdempotencyKey,
              params.nowIso,
              params.nowIso,
            );

          if (Number(insertDelivery.changes) === 0) {
            skippedAlreadyQueuedCount += 1;
            continue;
          }

          db.prepare(
            `INSERT INTO newsletter_outbox_events
             (id, delivery_id, campaign_id, status, attempts, max_attempts, available_at, created_at, updated_at)
             VALUES (?, ?, ?, 'pending', 0, ?, ?, ?, ?)`,
          ).run(
            outboxId,
            deliveryId,
            params.campaignId,
            params.maxAttempts,
            params.nowIso,
            params.nowIso,
            params.nowIso,
          );
          queuedCount += 1;
        }

        const receipt: EnqueueCampaignReceipt = {
          campaignId: params.campaignId,
          idempotencyKey: params.idempotencyKey,
          publicationId: params.publicationId,
          issueNumber: params.issueNumber,
          segment: params.segment,
          queuedAtIso: params.nowIso,
          eligibleRecipientCount,
          queuedCount,
          skippedAlreadyQueuedCount,
          suppressedCount,
          replayed: false,
        };

        db.prepare(
          `INSERT INTO newsletter_idempotency_records (scope, idempotency_key, result_json, created_at)
           VALUES ('campaign_dispatch', ?, ?, ?)`,
        ).run(params.idempotencyKey, JSON.stringify(receipt), params.nowIso);

        return receipt;
      });
    },

    async claimOutboxBatch(params) {
      return withSqliteImmediateTransaction(db, () => {
        const whereClauses = [
          `((o.status = 'pending' AND o.available_at <= ?) OR (o.status = 'leased' AND o.lease_expires_at <= ?))`,
        ];
        const queryArgs: (string | number)[] = [params.nowIso, params.nowIso];
        if (params.publicationId) {
          whereClauses.push(`c.publication_id = ?`);
          queryArgs.push(params.publicationId);
        }
        queryArgs.push(params.limit);

        const candidates = db
          .prepare(
            `SELECT o.id AS outbox_id, o.delivery_id, o.campaign_id, o.attempts, o.max_attempts,
                    d.subscriber_id, d.recipient_email, d.idempotency_key AS delivery_idem_key,
                    c.publication_id, c.subject, c.html_body, c.text_body, c.unsubscribe_base_url,
                    s.status AS subscriber_status
             FROM newsletter_outbox_events o
             JOIN newsletter_deliveries d ON d.id = o.delivery_id
             JOIN newsletter_campaigns c ON c.id = o.campaign_id
             JOIN newsletter_subscribers s ON s.id = d.subscriber_id
             WHERE ${whereClauses.join(' AND ')}
             ORDER BY o.available_at ASC, o.created_at ASC, o.id ASC
             LIMIT ?`,
          )
          .all(...queryArgs);

        const claimed: ClaimedOutboxJob[] = [];
        for (const row of candidates) {
          const email = String(row.recipient_email);
          const subscriberStatus = String(row.subscriber_status) as SubscriberStatus;
          const suppressed = db
            .prepare('SELECT email FROM newsletter_suppressions WHERE email = ?')
            .get(email);
          if (
            suppressed ||
            subscriberStatus === 'unsubscribed' ||
            subscriberStatus === 'bounced' ||
            subscriberStatus === 'complained'
          ) {
            db.prepare(
              `UPDATE newsletter_deliveries
               SET status = 'failed', last_error_code = 'RECIPIENT_SUPPRESSED',
                   last_error_message = 'Recipient was suppressed before dispatch.', updated_at = ?
               WHERE id = ?`,
            ).run(params.nowIso, String(row.delivery_id));
            db.prepare(
              `UPDATE newsletter_outbox_events
               SET status = 'dead_letter', lease_owner = NULL, lease_token = NULL,
                   lease_expires_at = NULL, last_error = 'RECIPIENT_SUPPRESSED', updated_at = ?
               WHERE id = ?`,
            ).run(params.nowIso, String(row.outbox_id));
            continue;
          }

          const res = db
            .prepare(
              `UPDATE newsletter_outbox_events
               SET status = 'leased', lease_owner = ?, lease_token = ?,
                   lease_expires_at = ?, updated_at = ?
               WHERE id = ?
                 AND (
                   (status = 'pending' AND available_at <= ?)
                   OR (status = 'leased' AND lease_expires_at <= ?)
                 )`,
            )
            .run(
              params.workerId,
              params.leaseToken,
              params.leaseExpiresAtIso,
              params.nowIso,
              String(row.outbox_id),
              params.nowIso,
              params.nowIso,
            );

          if (Number(res.changes) === 1) {
            claimed.push({
              outboxId: String(row.outbox_id),
              deliveryId: String(row.delivery_id),
              campaignId: String(row.campaign_id),
              publicationId: String(row.publication_id),
              subscriberId: String(row.subscriber_id),
              recipientEmail: email,
              deliveryIdempotencyKey: String(row.delivery_idem_key),
              subject: String(row.subject),
              htmlBody: String(row.html_body),
              textBody: String(row.text_body),
              unsubscribeBaseUrl: String(row.unsubscribe_base_url),
              leaseToken: params.leaseToken,
              attempts: Number(row.attempts ?? 0),
              maxAttempts: Number(row.max_attempts ?? 5),
            });
          }
        }
        return claimed;
      });
    },

    async markOutboxAccepted(params) {
      return withSqliteImmediateTransaction(db, () => {
        const res = db
          .prepare(
            `UPDATE newsletter_outbox_events
             SET status = 'completed', attempts = attempts + 1,
                 lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL,
                 last_error = NULL, updated_at = ?
             WHERE id = ? AND status = 'leased' AND lease_token = ?`,
          )
          .run(params.nowIso, params.outboxId, params.leaseToken);
        if (Number(res.changes) !== 1) return false;

        db.prepare(
          `UPDATE newsletter_deliveries
           SET status = 'accepted', provider_kind = ?, provider_message_id = ?,
               attempt_count = attempt_count + 1, last_error_code = NULL,
               last_error_message = NULL, next_attempt_at = NULL, updated_at = ?
           WHERE id = ?`,
        ).run(params.providerKind, params.providerMessageId, params.nowIso, params.deliveryId);
        return true;
      });
    },

    async markOutboxFailure(params) {
      return withSqliteImmediateTransaction(db, () => {
        const nextOutboxStatus = params.deadLetter ? 'dead_letter' : 'pending';
        const nextDeliveryStatus: DeliveryStatus = params.deadLetter ? 'failed' : 'retrying';
        const availableAt = params.nextAttemptAtIso ?? params.nowIso;

        const res = db
          .prepare(
            `UPDATE newsletter_outbox_events
             SET status = ?, attempts = attempts + 1,
                 lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL,
                 available_at = ?, last_error = ?, updated_at = ?
             WHERE id = ? AND status = 'leased' AND lease_token = ?`,
          )
          .run(
            nextOutboxStatus,
            availableAt,
            `${params.errorCode}: ${params.errorMessage}`.slice(0, 500),
            params.nowIso,
            params.outboxId,
            params.leaseToken,
          );
        if (Number(res.changes) !== 1) return false;

        db.prepare(
          `UPDATE newsletter_deliveries
           SET status = ?, attempt_count = attempt_count + 1,
               last_error_code = ?, last_error_message = ?,
               next_attempt_at = ?, updated_at = ?
           WHERE id = ?`,
        ).run(
          nextDeliveryStatus,
          params.errorCode,
          params.errorMessage.slice(0, 500),
          params.deadLetter ? null : availableAt,
          params.nowIso,
          params.deliveryId,
        );
        return true;
      });
    },

    async recordProviderWebhookEvent(params) {
      return withSqliteImmediateTransaction(db, () => {
        const ins = db
          .prepare(
            `INSERT OR IGNORE INTO newsletter_provider_events
             (id, provider_kind, provider_event_id, provider_message_id, event_type, recipient_email, payload_json, received_at, processed_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            params.eventId,
            params.providerKind,
            params.providerEventId,
            params.providerMessageId,
            params.eventType,
            params.recipientEmail,
            params.payloadJson,
            params.nowIso,
            params.nowIso,
          );

        if (Number(ins.changes) === 0) {
          return { duplicate: true, deliveryUpdated: false, suppressed: false };
        }

        let deliveryUpdated = false;
        let matchedSubscriberId: string | null = null;
        const targetStatus = webhookEventToDeliveryStatus(params.eventType);
        if (params.providerMessageId) {
          const dlv = db
            .prepare('SELECT id, status, subscriber_id FROM newsletter_deliveries WHERE provider_message_id = ?')
            .get(params.providerMessageId);
          if (dlv) {
            matchedSubscriberId = String(dlv.subscriber_id);
            if (targetStatus && canTransitionDeliveryStatus(String(dlv.status) as DeliveryStatus, targetStatus)) {
              db.prepare(
                'UPDATE newsletter_deliveries SET status = ?, updated_at = ? WHERE id = ?',
              ).run(targetStatus, params.nowIso, String(dlv.id));
              deliveryUpdated = true;
            }
          }
        }

        let suppressed = false;
        const globalSuppressionReason = webhookEventToGlobalSuppressionReason(params.eventType);
        if (globalSuppressionReason) {
          db.prepare(
            `INSERT INTO newsletter_suppressions (email, reason, source_event_id, suppressed_at, updated_at)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(email) DO UPDATE SET
               reason = CASE
                 WHEN newsletter_suppressions.reason = 'complaint' THEN 'complaint'
                 WHEN excluded.reason = 'complaint' THEN 'complaint'
                 WHEN newsletter_suppressions.reason = 'hard_bounce' THEN 'hard_bounce'
                 ELSE excluded.reason
               END,
               source_event_id = COALESCE(excluded.source_event_id, newsletter_suppressions.source_event_id),
               updated_at = excluded.updated_at`,
          ).run(
            params.recipientEmail,
            globalSuppressionReason,
            params.providerEventId,
            params.nowIso,
            params.nowIso,
          );
          const subStatus = suppressionReasonToSubscriberStatus(globalSuppressionReason);
          db.prepare(
            'UPDATE newsletter_subscribers SET status = ?, updated_at = ? WHERE email = ?',
          ).run(subStatus, params.nowIso, params.recipientEmail);
          suppressed = true;
        } else if (params.eventType === 'unsubscribe' && matchedSubscriberId) {
          // Provider-reported unsubscribe matched to a specific delivery is
          // strictly publication-scoped and never suppresses other publications.
          db.prepare(
            `UPDATE newsletter_subscribers
             SET status = CASE WHEN status IN ('bounced', 'complained') THEN status ELSE 'unsubscribed' END,
                 updated_at = ?
             WHERE id = ?`,
          ).run(params.nowIso, matchedSubscriberId);
          suppressed = true;
        }

        return { duplicate: false, deliveryUpdated, suppressed };
      });
    },

    async listDeliveriesForCampaign(campaignId) {
      const rows = db
        .prepare('SELECT * FROM newsletter_deliveries WHERE campaign_id = ? ORDER BY created_at ASC, id ASC')
        .all(campaignId);
      return rows.map(mapDeliveryRow);
    },

    async countPendingOutboxEvents() {
      const row = db
        .prepare("SELECT count(*) AS n FROM newsletter_outbox_events WHERE status IN ('pending', 'leased')")
        .get();
      return Number(row?.n ?? 0);
    },
  };
}

export function createPostgresNewsletterStore(sql: PgDatabase): NewsletterStore {
  return {
    async findSubscriberByEmail(email, publicationId = 'default') {
      const normalizedPubId = publicationId.trim() || 'default';
      const rows = await sql.unsafe(
        'SELECT * FROM newsletter_subscribers WHERE publication_id = $1 AND email = $2',
        [normalizedPubId, email],
      );
      return rows[0] ? mapSubscriberRow(rows[0]) : null;
    },

    async findSubscriberById(subscriberId) {
      const rows = await sql.unsafe('SELECT * FROM newsletter_subscribers WHERE id = $1', [subscriberId]);
      return rows[0] ? mapSubscriberRow(rows[0]) : null;
    },

    async findSuppression(email) {
      const rows = await sql.unsafe('SELECT * FROM newsletter_suppressions WHERE email = $1', [email]);
      return rows[0] ? mapSuppressionRow(rows[0]) : null;
    },

    async listSubscribers(publicationId) {
      const rows = publicationId
        ? await sql.unsafe(
            'SELECT * FROM newsletter_subscribers WHERE publication_id = $1 ORDER BY created_at ASC, id ASC',
            [publicationId],
          )
        : await sql.unsafe('SELECT * FROM newsletter_subscribers ORDER BY created_at ASC, id ASC');
      return rows.map(mapSubscriberRow);
    },

    async createPendingSubscription(params) {
      return sql.begin(async (tx) => {
        const publicationId = params.publicationId?.trim() || 'default';
        const suppressed = await tx.unsafe(
          'SELECT * FROM newsletter_suppressions WHERE email = $1',
          [params.email],
        );
        if (suppressed[0]) {
          return {
            ok: false as const,
            errorCode: 'EMAIL_SUPPRESSED' as const,
            reason: String(suppressed[0].reason) as SuppressionReason,
          };
        }

        const existingRows = await tx.unsafe(
          'SELECT * FROM newsletter_subscribers WHERE publication_id = $1 AND email = $2 FOR UPDATE',
          [publicationId, params.email],
        );
        const existing = existingRows[0];
        if (existing) {
          const existingStatus = String(existing.status) as SubscriberStatus;
          if (
            existingStatus === 'unsubscribed' ||
            existingStatus === 'bounced' ||
            existingStatus === 'complained'
          ) {
            return {
              ok: false as const,
              errorCode: 'EMAIL_SUPPRESSED' as const,
              reason:
                existingStatus === 'bounced'
                  ? 'hard_bounce'
                  : existingStatus === 'complained'
                    ? 'complaint'
                    : 'unsubscribed',
            };
          }
          if (existingStatus === 'active') {
            return { ok: true as const, subscriber: mapSubscriberRow(existing) };
          }
          await tx.unsafe(
            `UPDATE newsletter_subscribers
             SET locale = $1, tier = $2, segments_json = $3, status = 'pending_opt_in', updated_at = $4
             WHERE id = $5`,
            [params.locale, params.tier, JSON.stringify(params.segments), params.nowIso, String(existing.id)],
          );
          await tx.unsafe(
            `INSERT INTO newsletter_subscription_tokens
             (id, subscriber_id, publication_id, token_hash, purpose, expires_at, consumed_at, created_at)
             VALUES ($1, $2, $3, $4, 'opt_in', $5, NULL, $6)`,
            [
              params.tokenId,
              String(existing.id),
              publicationId,
              params.tokenHash,
              params.tokenExpiresAtIso,
              params.nowIso,
            ],
          );
          const updated = await tx.unsafe('SELECT * FROM newsletter_subscribers WHERE id = $1', [String(existing.id)]);
          return { ok: true as const, subscriber: mapSubscriberRow(updated[0]!) };
        }

        await tx.unsafe(
          `INSERT INTO newsletter_subscribers
           (id, publication_id, email, locale, tier, segments_json, status, created_at, confirmed_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, 'pending_opt_in', $7, NULL, $8)`,
          [
            params.subscriberId,
            publicationId,
            params.email,
            params.locale,
            params.tier,
            JSON.stringify(params.segments),
            params.nowIso,
            params.nowIso,
          ],
        );
        await tx.unsafe(
          `INSERT INTO newsletter_subscription_tokens
           (id, subscriber_id, publication_id, token_hash, purpose, expires_at, consumed_at, created_at)
           VALUES ($1, $2, $3, $4, 'opt_in', $5, NULL, $6)`,
          [
            params.tokenId,
            params.subscriberId,
            publicationId,
            params.tokenHash,
            params.tokenExpiresAtIso,
            params.nowIso,
          ],
        );
        const inserted = await tx.unsafe('SELECT * FROM newsletter_subscribers WHERE id = $1', [params.subscriberId]);
        return { ok: true as const, subscriber: mapSubscriberRow(inserted[0]!) };
      });
    },

    async consumeOptInToken(params) {
      return sql.begin(async (tx) => {
        const tokenRows = await tx.unsafe(
          `SELECT t.id AS token_id, t.subscriber_id, t.publication_id AS token_publication_id,
                  t.token_hash, t.expires_at, t.consumed_at,
                  s.id AS sub_id, s.publication_id AS sub_publication_id,
                  s.email AS sub_email, s.status AS sub_status
           FROM newsletter_subscription_tokens t
           JOIN newsletter_subscribers s ON s.id = t.subscriber_id
           WHERE t.token_hash = $1 AND t.purpose = 'opt_in'
           FOR UPDATE OF t, s`,
          [params.tokenHash],
        );
        const tokenRow = tokenRows[0];
        if (!tokenRow) return { ok: false, errorCode: 'INVALID_OPT_IN_TOKEN' };
        if (!hashesMatchConstantTime(String(tokenRow.token_hash), params.tokenHash)) {
          return { ok: false, errorCode: 'INVALID_OPT_IN_TOKEN' };
        }
        if (String(tokenRow.sub_email) !== params.email) {
          return { ok: false, errorCode: 'INVALID_OPT_IN_TOKEN' };
        }
        const tokenPubId = String(tokenRow.token_publication_id);
        const subPubId = String(tokenRow.sub_publication_id);
        if (tokenPubId !== subPubId) {
          return { ok: false, errorCode: 'INVALID_OPT_IN_TOKEN' };
        }
        if (params.publicationId && tokenPubId !== params.publicationId.trim()) {
          return { ok: false, errorCode: 'INVALID_OPT_IN_TOKEN' };
        }
        if (tokenRow.consumed_at) return { ok: false, errorCode: 'TOKEN_ALREADY_USED' };
        if (Date.parse(isoDate(tokenRow.expires_at)) <= Date.parse(params.nowIso)) {
          return { ok: false, errorCode: 'TOKEN_EXPIRED' };
        }
        const status = String(tokenRow.sub_status) as SubscriberStatus;
        if (status !== 'pending_opt_in') {
          return { ok: false, errorCode: 'CANNOT_CONFIRM_STATUS' };
        }

        const updatedToken = await tx.unsafe(
          `UPDATE newsletter_subscription_tokens
           SET consumed_at = $1
           WHERE id = $2 AND consumed_at IS NULL
           RETURNING id`,
          [params.nowIso, String(tokenRow.token_id)],
        );
        if (updatedToken.length !== 1) return { ok: false, errorCode: 'TOKEN_ALREADY_USED' };

        const confirmed = await tx.unsafe(
          `UPDATE newsletter_subscribers
           SET status = 'active', confirmed_at = $1, updated_at = $1
           WHERE id = $2 AND publication_id = $3
           RETURNING *`,
          [params.nowIso, String(tokenRow.sub_id), subPubId],
        );
        return { ok: true, subscriber: mapSubscriberRow(confirmed[0]!) };
      });
    },

    async issueUnsubscribeToken(params) {
      await sql.unsafe(
        `INSERT INTO newsletter_subscription_tokens
         (id, subscriber_id, publication_id, token_hash, purpose, expires_at, consumed_at, created_at)
         VALUES ($1, $2, $3, $4, 'unsubscribe', $5, NULL, $6)`,
        [
          params.tokenId,
          params.subscriberId,
          params.publicationId,
          params.tokenHash,
          params.expiresAtIso,
          params.nowIso,
        ],
      );
    },

    async consumeUnsubscribeToken(params) {
      return sql.begin(async (tx) => {
        const rows = await tx.unsafe(
          `SELECT t.id AS token_id, t.subscriber_id, t.publication_id AS token_publication_id,
                  t.token_hash, t.expires_at, t.consumed_at,
                  s.email AS subscriber_email, s.publication_id AS subscriber_publication_id,
                  s.status AS subscriber_status
           FROM newsletter_subscription_tokens t
           JOIN newsletter_subscribers s ON s.id = t.subscriber_id
           WHERE t.token_hash = $1 AND t.purpose = 'unsubscribe'
           FOR UPDATE OF t, s`,
          [params.tokenHash],
        );
        const tokenRow = rows[0];
        if (!tokenRow || !hashesMatchConstantTime(String(tokenRow.token_hash), params.tokenHash)) {
          return { ok: false, alreadySuppressed: false, errorCode: 'INVALID_UNSUBSCRIBE_TOKEN' };
        }
        const tokenPubId = String(tokenRow.token_publication_id);
        const subPubId = String(tokenRow.subscriber_publication_id);
        if (tokenPubId !== subPubId) {
          return { ok: false, alreadySuppressed: false, errorCode: 'INVALID_UNSUBSCRIBE_TOKEN' };
        }
        if (params.publicationId && tokenPubId !== params.publicationId.trim()) {
          return { ok: false, alreadySuppressed: false, errorCode: 'INVALID_UNSUBSCRIBE_TOKEN' };
        }
        if (Date.parse(isoDate(tokenRow.expires_at)) <= Date.parse(params.nowIso)) {
          return { ok: false, alreadySuppressed: false, errorCode: 'TOKEN_EXPIRED' };
        }
        const email = String(tokenRow.subscriber_email);
        const subscriberId = String(tokenRow.subscriber_id);
        const currentStatus = String(tokenRow.subscriber_status) as SubscriberStatus;
        const alreadyUnsubscribed =
          currentStatus === 'unsubscribed' ||
          currentStatus === 'bounced' ||
          currentStatus === 'complained' ||
          Boolean(tokenRow.consumed_at);

        if (!tokenRow.consumed_at) {
          await tx.unsafe('UPDATE newsletter_subscription_tokens SET consumed_at = $1 WHERE id = $2', [
            params.nowIso,
            String(tokenRow.token_id),
          ]);
        }

        // RFC 8058 One-Click Unsubscribe is strictly publication-scoped:
        // update ONLY the target subscriber row and NEVER write a global
        // platform suppression that would block other publications.
        await tx.unsafe(
          `UPDATE newsletter_subscribers
           SET status = CASE WHEN status IN ('bounced', 'complained') THEN status ELSE 'unsubscribed' END,
               updated_at = $1
           WHERE id = $2 AND publication_id = $3`,
          [params.nowIso, subscriberId, subPubId],
        );
        return {
          ok: true,
          alreadySuppressed: alreadyUnsubscribed,
          alreadyUnsubscribed,
          email,
          subscriberId,
          publicationId: subPubId,
        };
      });
    },

    async suppressEmail(params) {
      return sql.begin(async (tx) => {
        const rows = await tx.unsafe(
          `INSERT INTO newsletter_suppressions (email, reason, source_event_id, suppressed_at, updated_at)
           VALUES ($1, $2, $3, $4, $4)
           ON CONFLICT (email) DO UPDATE SET
             reason = CASE
               WHEN newsletter_suppressions.reason = 'complaint' THEN 'complaint'
               WHEN EXCLUDED.reason = 'complaint' THEN 'complaint'
               WHEN newsletter_suppressions.reason = 'hard_bounce' THEN 'hard_bounce'
               ELSE EXCLUDED.reason
             END,
             source_event_id = COALESCE(EXCLUDED.source_event_id, newsletter_suppressions.source_event_id),
             updated_at = EXCLUDED.updated_at
           RETURNING *`,
          [params.email, params.reason, params.sourceEventId, params.nowIso],
        );
        const nextStatus = suppressionReasonToSubscriberStatus(params.reason);
        await tx.unsafe(
          'UPDATE newsletter_subscribers SET status = $1, updated_at = $2 WHERE email = $3',
          [nextStatus, params.nowIso, params.email],
        );
        return mapSuppressionRow(rows[0]!);
      });
    },

    async enqueueCampaignDispatch(params) {
      return sql.begin(async (tx) => {
        const existingIdem = await tx.unsafe(
          `SELECT result_json FROM newsletter_idempotency_records
           WHERE scope = 'campaign_dispatch' AND idempotency_key = $1`,
          [params.idempotencyKey],
        );
        if (existingIdem[0]) {
          const saved = JSON.parse(String(existingIdem[0].result_json)) as EnqueueCampaignReceipt;
          return { ...saved, replayed: true };
        }

        await tx.unsafe(
          `INSERT INTO newsletter_campaigns
           (id, publication_id, issue_number, segment, idempotency_key, subject, html_body, text_body, unsubscribe_base_url, status, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'queued', $10, $10)`,
          [
            params.campaignId,
            params.publicationId,
            params.issueNumber,
            params.segment,
            params.idempotencyKey,
            params.subject,
            params.htmlBody,
            params.textBody,
            params.unsubscribeBaseUrl,
            params.nowIso,
          ],
        );

        const allSubs = (
          await tx.unsafe(
            'SELECT * FROM newsletter_subscribers WHERE publication_id = $1 ORDER BY created_at ASC, id ASC',
            [params.publicationId],
          )
        ).map(mapSubscriberRow);
        const suppressedSet = new Set(
          (await tx.unsafe('SELECT email FROM newsletter_suppressions')).map((r) => String(r.email)),
        );

        let eligibleRecipientCount = 0;
        let queuedCount = 0;
        let skippedAlreadyQueuedCount = 0;
        let suppressedCount = 0;

        for (const sub of allSubs) {
          if (
            suppressedSet.has(sub.email) ||
            sub.status === 'unsubscribed' ||
            sub.status === 'bounced' ||
            sub.status === 'complained'
          ) {
            suppressedCount += 1;
            continue;
          }
          if (sub.status !== 'active') continue;
          if (!sub.segments.includes(params.segment)) continue;

          eligibleRecipientCount += 1;
          const deliveryIdempotencyKey = `${params.idempotencyKey}:${sub.subscriberId}`;
          const deliveryId = `dlv_${params.campaignId}_${sub.subscriberId}`;
          const outboxId = `obx_${params.campaignId}_${sub.subscriberId}`;

          const inserted = await tx.unsafe(
            `INSERT INTO newsletter_deliveries
             (id, campaign_id, subscriber_id, recipient_email, idempotency_key, status, attempt_count, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, 'queued', 0, $6, $6)
             ON CONFLICT DO NOTHING
             RETURNING id`,
            [deliveryId, params.campaignId, sub.subscriberId, sub.email, deliveryIdempotencyKey, params.nowIso],
          );
          if (inserted.length === 0) {
            skippedAlreadyQueuedCount += 1;
            continue;
          }
          await tx.unsafe(
            `INSERT INTO newsletter_outbox_events
             (id, delivery_id, campaign_id, status, attempts, max_attempts, available_at, created_at, updated_at)
             VALUES ($1, $2, $3, 'pending', 0, $4, $5, $5, $5)`,
            [outboxId, deliveryId, params.campaignId, params.maxAttempts, params.nowIso],
          );
          queuedCount += 1;
        }

        const receipt: EnqueueCampaignReceipt = {
          campaignId: params.campaignId,
          idempotencyKey: params.idempotencyKey,
          publicationId: params.publicationId,
          issueNumber: params.issueNumber,
          segment: params.segment,
          queuedAtIso: params.nowIso,
          eligibleRecipientCount,
          queuedCount,
          skippedAlreadyQueuedCount,
          suppressedCount,
          replayed: false,
        };

        await tx.unsafe(
          `INSERT INTO newsletter_idempotency_records (scope, idempotency_key, result_json, created_at)
           VALUES ('campaign_dispatch', $1, $2, $3)`,
          [params.idempotencyKey, JSON.stringify(receipt), params.nowIso],
        );

        return receipt;
      });
    },

    async claimOutboxBatch(params) {
      return sql.begin(async (tx) => {
        const whereClauses = [
          `((o.status = 'pending' AND o.available_at <= $1) OR (o.status = 'leased' AND o.lease_expires_at <= $1))`,
        ];
        const queryArgs: (string | number)[] = [params.nowIso, params.limit];
        if (params.publicationId) {
          queryArgs.push(params.publicationId);
          whereClauses.push(`c.publication_id = $${queryArgs.length}`);
        }

        const candidates = await tx.unsafe(
          `SELECT o.id AS outbox_id, o.delivery_id, o.campaign_id, o.attempts, o.max_attempts,
                  d.subscriber_id, d.recipient_email, d.idempotency_key AS delivery_idem_key,
                  c.publication_id, c.subject, c.html_body, c.text_body, c.unsubscribe_base_url,
                  s.status AS subscriber_status
           FROM newsletter_outbox_events o
           JOIN newsletter_deliveries d ON d.id = o.delivery_id
           JOIN newsletter_campaigns c ON c.id = o.campaign_id
           JOIN newsletter_subscribers s ON s.id = d.subscriber_id
           WHERE ${whereClauses.join(' AND ')}
           ORDER BY o.available_at ASC, o.created_at ASC, o.id ASC
           FOR UPDATE OF o SKIP LOCKED
           LIMIT $2`,
          queryArgs,
        );

        const claimed: ClaimedOutboxJob[] = [];
        for (const row of candidates) {
          const email = String(row.recipient_email);
          const subscriberStatus = String(row.subscriber_status) as SubscriberStatus;
          const suppressed = await tx.unsafe(
            'SELECT email FROM newsletter_suppressions WHERE email = $1',
            [email],
          );
          if (
            suppressed.length > 0 ||
            subscriberStatus === 'unsubscribed' ||
            subscriberStatus === 'bounced' ||
            subscriberStatus === 'complained'
          ) {
            await tx.unsafe(
              `UPDATE newsletter_deliveries
               SET status = 'failed', last_error_code = 'RECIPIENT_SUPPRESSED',
                   last_error_message = 'Recipient was suppressed before dispatch.', updated_at = $1
               WHERE id = $2`,
              [params.nowIso, String(row.delivery_id)],
            );
            await tx.unsafe(
              `UPDATE newsletter_outbox_events
               SET status = 'dead_letter', lease_owner = NULL, lease_token = NULL,
                   lease_expires_at = NULL, last_error = 'RECIPIENT_SUPPRESSED', updated_at = $1
               WHERE id = $2`,
              [params.nowIso, String(row.outbox_id)],
            );
            continue;
          }

          await tx.unsafe(
            `UPDATE newsletter_outbox_events
             SET status = 'leased', lease_owner = $1, lease_token = $2,
                 lease_expires_at = $3, updated_at = $4
             WHERE id = $5`,
            [params.workerId, params.leaseToken, params.leaseExpiresAtIso, params.nowIso, String(row.outbox_id)],
          );

          claimed.push({
            outboxId: String(row.outbox_id),
            deliveryId: String(row.delivery_id),
            campaignId: String(row.campaign_id),
            publicationId: String(row.publication_id),
            subscriberId: String(row.subscriber_id),
            recipientEmail: email,
            deliveryIdempotencyKey: String(row.delivery_idem_key),
            subject: String(row.subject),
            htmlBody: String(row.html_body),
            textBody: String(row.text_body),
            unsubscribeBaseUrl: String(row.unsubscribe_base_url),
            leaseToken: params.leaseToken,
            attempts: Number(row.attempts ?? 0),
            maxAttempts: Number(row.max_attempts ?? 5),
          });
        }
        return claimed;
      });
    },

    async markOutboxAccepted(params) {
      return sql.begin(async (tx) => {
        const updated = await tx.unsafe(
          `UPDATE newsletter_outbox_events
           SET status = 'completed', attempts = attempts + 1,
               lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL,
               last_error = NULL, updated_at = $1
           WHERE id = $2 AND status = 'leased' AND lease_token = $3
           RETURNING id`,
          [params.nowIso, params.outboxId, params.leaseToken],
        );
        if (updated.length !== 1) return false;
        await tx.unsafe(
          `UPDATE newsletter_deliveries
           SET status = 'accepted', provider_kind = $1, provider_message_id = $2,
               attempt_count = attempt_count + 1, last_error_code = NULL,
               last_error_message = NULL, next_attempt_at = NULL, updated_at = $3
           WHERE id = $4`,
          [params.providerKind, params.providerMessageId, params.nowIso, params.deliveryId],
        );
        return true;
      });
    },

    async markOutboxFailure(params) {
      return sql.begin(async (tx) => {
        const nextOutboxStatus = params.deadLetter ? 'dead_letter' : 'pending';
        const nextDeliveryStatus: DeliveryStatus = params.deadLetter ? 'failed' : 'retrying';
        const availableAt = params.nextAttemptAtIso ?? params.nowIso;
        const updated = await tx.unsafe(
          `UPDATE newsletter_outbox_events
           SET status = $1, attempts = attempts + 1,
               lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL,
               available_at = $2, last_error = $3, updated_at = $4
           WHERE id = $5 AND status = 'leased' AND lease_token = $6
           RETURNING id`,
          [
            nextOutboxStatus,
            availableAt,
            `${params.errorCode}: ${params.errorMessage}`.slice(0, 500),
            params.nowIso,
            params.outboxId,
            params.leaseToken,
          ],
        );
        if (updated.length !== 1) return false;
        await tx.unsafe(
          `UPDATE newsletter_deliveries
           SET status = $1, attempt_count = attempt_count + 1,
               last_error_code = $2, last_error_message = $3,
               next_attempt_at = $4, updated_at = $5
           WHERE id = $6`,
          [
            nextDeliveryStatus,
            params.errorCode,
            params.errorMessage.slice(0, 500),
            params.deadLetter ? null : availableAt,
            params.nowIso,
            params.deliveryId,
          ],
        );
        return true;
      });
    },

    async recordProviderWebhookEvent(params) {
      return sql.begin(async (tx) => {
        const inserted = await tx.unsafe(
          `INSERT INTO newsletter_provider_events
           (id, provider_kind, provider_event_id, provider_message_id, event_type, recipient_email, payload_json, received_at, processed_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)
           ON CONFLICT (provider_kind, provider_event_id) DO NOTHING
           RETURNING id`,
          [
            params.eventId,
            params.providerKind,
            params.providerEventId,
            params.providerMessageId,
            params.eventType,
            params.recipientEmail,
            params.payloadJson,
            params.nowIso,
          ],
        );
        if (inserted.length === 0) {
          return { duplicate: true, deliveryUpdated: false, suppressed: false };
        }

        let deliveryUpdated = false;
        let matchedSubscriberId: string | null = null;
        const targetStatus = webhookEventToDeliveryStatus(params.eventType);
        if (params.providerMessageId) {
          const rows = await tx.unsafe(
            'SELECT id, status, subscriber_id FROM newsletter_deliveries WHERE provider_message_id = $1 FOR UPDATE',
            [params.providerMessageId],
          );
          if (rows[0]) {
            matchedSubscriberId = String(rows[0].subscriber_id);
            if (targetStatus && canTransitionDeliveryStatus(String(rows[0].status) as DeliveryStatus, targetStatus)) {
              await tx.unsafe(
                'UPDATE newsletter_deliveries SET status = $1, updated_at = $2 WHERE id = $3',
                [targetStatus, params.nowIso, String(rows[0].id)],
              );
              deliveryUpdated = true;
            }
          }
        }

        let suppressed = false;
        const globalSuppressionReason = webhookEventToGlobalSuppressionReason(params.eventType);
        if (globalSuppressionReason) {
          await tx.unsafe(
            `INSERT INTO newsletter_suppressions (email, reason, source_event_id, suppressed_at, updated_at)
             VALUES ($1, $2, $3, $4, $4)
             ON CONFLICT (email) DO UPDATE SET
               reason = CASE
                 WHEN newsletter_suppressions.reason = 'complaint' THEN 'complaint'
                 WHEN EXCLUDED.reason = 'complaint' THEN 'complaint'
                 WHEN newsletter_suppressions.reason = 'hard_bounce' THEN 'hard_bounce'
                 ELSE EXCLUDED.reason
               END,
               source_event_id = COALESCE(EXCLUDED.source_event_id, newsletter_suppressions.source_event_id),
               updated_at = EXCLUDED.updated_at`,
            [params.recipientEmail, globalSuppressionReason, params.providerEventId, params.nowIso],
          );
          const subStatus = suppressionReasonToSubscriberStatus(globalSuppressionReason);
          await tx.unsafe(
            'UPDATE newsletter_subscribers SET status = $1, updated_at = $2 WHERE email = $3',
            [subStatus, params.nowIso, params.recipientEmail],
          );
          suppressed = true;
        } else if (params.eventType === 'unsubscribe' && matchedSubscriberId) {
          // Provider-reported unsubscribe matched to a specific delivery is
          // strictly publication-scoped and never suppresses other publications.
          await tx.unsafe(
            `UPDATE newsletter_subscribers
             SET status = CASE WHEN status IN ('bounced', 'complained') THEN status ELSE 'unsubscribed' END,
                 updated_at = $1
             WHERE id = $2`,
            [params.nowIso, matchedSubscriberId],
          );
          suppressed = true;
        }
        return { duplicate: false, deliveryUpdated, suppressed };
      });
    },

    async listDeliveriesForCampaign(campaignId) {
      const rows = await sql.unsafe(
        'SELECT * FROM newsletter_deliveries WHERE campaign_id = $1 ORDER BY created_at ASC, id ASC',
        [campaignId],
      );
      return rows.map(mapDeliveryRow);
    },

    async countPendingOutboxEvents() {
      const rows = await sql.unsafe(
        "SELECT count(*)::int AS n FROM newsletter_outbox_events WHERE status IN ('pending', 'leased')",
      );
      return Number(rows[0]?.n ?? 0);
    },
  };
}
