/**
 * Newsletter Studio & Double Opt-In Outbox Application Service.
 *
 * Bridges:
 * - Authenticated creator studio endpoints (publication ownership RBAC,
 *   persisted drafts, editorial calendar, campaign enqueue/dispatch, queue &
 *   suppression observability)
 * - Public double opt-in subscription loop (encrypted durable opt-in outbox,
 *   real MailProvider confirmation email dispatch, fail-closed when mail
 *   provider is unconfigured, never leaking raw tokens in DB or HTTP responses)
 * - Public RFC 8058 One-Click Unsubscribe and verified webhook ingestion.
 */

import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { MailProviderError, type MailCapability } from "./mail-provider.ts";
import {
  createMailProviderNewsletterTransport,
  createUnconfiguredNewsletterTransport,
  type NewsletterMailTransport,
} from "./newsletter-mail-transport.ts";
import {
  hashNewsletterToken,
  NewsletterOrchestratorService,
  type EnqueueCampaignReceipt,
  type OrchestratorResult,
  type OutboxDrainReport,
  type ProviderWebhookCommand,
} from "./newsletter-orchestrator-service.ts";
import {
  resolveMailCapability,
  resolveMailFrom,
  resolveMailFromName,
  resolveMailProvider,
  resolveMailProviderKind,
  SMTP_PROVIDER_KIND,
} from "../infrastructure/mail/mail-provider-resolver.ts";
import { createSmtpMailProvider } from "../infrastructure/mail/smtp-provider.ts";
import type { SmtpSecurity } from "../infrastructure/smtp-client.ts";
import type {
  NewsletterStore,
  PersistedDelivery,
  PersistedSubscriber,
  PersistedSuppression,
} from "../persistence/newsletter-store.ts";
import type {
  EditorialEventKind,
  EditorialEventStatus,
  NewsletterDraftStatus,
  NewsletterStudioStore,
  PersistedCalendarEvent,
  PersistedCampaignSummary,
  PersistedNewsletterDraft,
  PersistedOptInOutboxJob,
  PersistedPublication,
} from "../persistence/newsletter-studio-store.ts";

export interface StudioStatsSnapshot {
  readonly totalSubscribers: number;
  readonly activeSubscribers: number;
  readonly pendingOptInSubscribers: number;
  readonly suppressedCount: number;
  readonly patronSubscribers: number;
  readonly queuedDeliveries: number;
  readonly retryingDeliveries: number;
  readonly acceptedDeliveries: number;
  readonly deliveredCount: number;
  readonly failedDeliveries: number;
  readonly bouncedCount: number;
  readonly complainedCount: number;
  readonly pendingOptInEmails: number;
  readonly failedOptInEmails: number;
}

export interface NewsletterStudioSnapshot {
  readonly publication: PersistedPublication;
  readonly publications: readonly PersistedPublication[];
  readonly drafts: readonly PersistedNewsletterDraft[];
  readonly subscribers: readonly PersistedSubscriber[];
  readonly suppressions: readonly PersistedSuppression[];
  readonly campaigns: readonly PersistedCampaignSummary[];
  readonly deliveries: readonly PersistedDelivery[];
  readonly optInOutbox: readonly Omit<PersistedOptInOutboxJob, "confirmationUrlEncrypted">[];
  readonly calendarEvents: readonly PersistedCalendarEvent[];
  readonly stats: StudioStatsSnapshot;
  readonly mailCapability: MailCapability;
}

export interface DoubleOptInRequestReceipt {
  readonly subscriberId: string;
  readonly email: string;
  readonly status: string;
  readonly optInOutboxId: string;
  readonly optInDispatchStatus: "queued" | "accepted" | "retrying" | "failed" | "mail_unconfigured";
  readonly mailProviderReady: boolean;
  readonly cooldownSuppressed?: boolean;
  readonly errorCode?: string;
}

export interface OptInOutboxDrainReport {
  readonly workerId: string;
  readonly claimedCount: number;
  readonly acceptedCount: number;
  readonly retryingCount: number;
  readonly failedCount: number;
  readonly errors: readonly {
    readonly outboxId: string;
    readonly code: string;
    readonly retryable: boolean;
  }[];
}

export interface StudioServiceError {
  readonly ok: false;
  readonly statusCode: 400 | 401 | 403 | 404 | 409 | 503;
  readonly errorCode: string;
  readonly errorMessage: string;
}

export interface StudioServiceSuccess<T> {
  readonly ok: true;
  readonly data: T;
}

export type StudioServiceResult<T> = StudioServiceSuccess<T> | StudioServiceError;

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const DEFAULT_PUBLIC_BASE_URL = "http://127.0.0.1:4173";
const DEFAULT_LEASE_MS = 60_000;
const DEFAULT_BASE_BACKOFF_MS = 30_000;

/**
 * Resolves the trusted server-side public origin for confirmation and
 * unsubscribe links. NEVER trusts caller-supplied HTTP `Host` headers.
 */
export function resolveTrustedPublicBaseUrl(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const candidates = [
    env.NEWSLETTER_PUBLIC_BASE_URL,
    env.SITE_URL,
    env.AUTH_IDENTITY_BASE_URL,
  ];
  for (const raw of candidates) {
    if (typeof raw !== "string" || raw.trim().length === 0) continue;
    try {
      const parsed = new URL(raw.trim());
      const isHttps = parsed.protocol === "https:";
      const isLoopbackHttp =
        parsed.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname);
      if (isHttps || isLoopbackHttp) {
        return parsed.origin;
      }
    } catch {
      // Ignore malformed env candidate and continue to next fallback.
    }
  }
  return DEFAULT_PUBLIC_BASE_URL;
}

/**
 * Resolves a production NewsletterMailTransport from environment variables
 * (`resend`, `sendgrid`, `brevo`, or `smtp`), returning an explicit
 * fail-closed unconfigured transport when mail is disabled or incomplete.
 */
export function resolveNewsletterMailTransportFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): { readonly transport: NewsletterMailTransport; readonly capability: MailCapability } {
  const capability = resolveMailCapability(env);
  if (!capability.ready) {
    return {
      transport: createUnconfiguredNewsletterTransport(
        capability.reason ?? "MAIL_PROVIDER_NOT_CONFIGURED",
      ),
      capability,
    };
  }
  const from = resolveMailFrom(env);
  const fromName = resolveMailFromName(env);
  const kind = resolveMailProviderKind(env);
  if (kind === SMTP_PROVIDER_KIND) {
    const host = (env.MAIL_SMTP_HOST ?? "").trim();
    const rawPort = Number(env.MAIL_SMTP_PORT ?? "587");
    const port = Number.isInteger(rawPort) && rawPort > 0 && rawPort <= 65535 ? rawPort : 587;
    const rawSec = (env.MAIL_SMTP_SECURITY ?? "starttls").trim().toLowerCase();
    const security: SmtpSecurity =
      rawSec === "implicit" || rawSec === "tls"
        ? "implicit"
        : rawSec === "none"
          ? "none"
          : "starttls";
    const user = (env.MAIL_SMTP_USER ?? "").trim();
    const password = (env.MAIL_SMTP_PASSWORD ?? "").trim();
    const smtpProvider = createSmtpMailProvider({
      config: {
        host,
        port,
        security,
        ...(user.length > 0 && password.length > 0 ? { user, password } : {}),
      },
    });
    return {
      transport: createMailProviderNewsletterTransport({
        provider: smtpProvider,
        from,
        fromName,
      }),
      capability,
    };
  }
  const httpProvider = resolveMailProvider(env);
  if (!httpProvider) {
    return {
      transport: createUnconfiguredNewsletterTransport("MAIL_PROVIDER_NOT_CONFIGURED"),
      capability: {
        enabled: capability.enabled,
        provider: capability.provider,
        ready: false,
        reason: "MAIL_PROVIDER_INCOMPLETE",
      },
    };
  }
  return {
    transport: createMailProviderNewsletterTransport({
      provider: httpProvider,
      from,
      fromName,
    }),
    capability,
  };
}

export const NEWSLETTER_OPT_IN_HKDF_SALT_V1 = "nowave:newsletter:optin:salt:v1";
export const NEWSLETTER_OPT_IN_HKDF_INFO_V1 = "aes-256-gcm-key";
const DEV_FALLBACK_OPT_IN_SECRET = "no-wave-dev-ephemeral-opt-in-outbox-key";

function deriveSingleHkdfKey(material: string): Buffer {
  return Buffer.from(
    hkdfSync(
      "sha256",
      Buffer.from(material, "utf8"),
      Buffer.from(NEWSLETTER_OPT_IN_HKDF_SALT_V1, "utf8"),
      Buffer.from(NEWSLETTER_OPT_IN_HKDF_INFO_V1, "utf8"),
      32,
    ),
  );
}

/**
 * Derives the AES-256-GCM key for encrypting opt-in confirmation URLs at rest.
 *
 * Production security policy (fail-closed):
 * - When `NODE_ENV === "production"`, an explicit secret MUST be configured via
 *   `secret` argument, `NEWSLETTER_OUTBOX_ENCRYPTION_KEY`, or `AUTH_JWT_SECRET`.
 *   Falling back to the development key is strictly forbidden and throws
 *   `NEWSLETTER_OUTBOX_ENCRYPTION_KEY_REQUIRED`.
 */
export function deriveEncryptionKey(
  secret?: string,
  env: NodeJS.ProcessEnv = process.env,
): Buffer {
  const configured =
    (secret && secret.trim().length > 0 ? secret.trim() : null) ??
    (env.NEWSLETTER_OUTBOX_ENCRYPTION_KEY?.trim() || null) ??
    (env.AUTH_JWT_SECRET?.trim() || null);

  if (!configured) {
    if ((env.NODE_ENV ?? "").trim().toLowerCase() === "production") {
      throw new Error(
        "NEWSLETTER_OUTBOX_ENCRYPTION_KEY_REQUIRED: Refusing to fall back to the development encryption key in production. Configure NEWSLETTER_OUTBOX_ENCRYPTION_KEY.",
      );
    }
    return deriveSingleHkdfKey(DEV_FALLBACK_OPT_IN_SECRET);
  }
  return deriveSingleHkdfKey(configured);
}

export function deriveFallbackEncryptionKeys(
  previousSecrets?: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): readonly Buffer[] {
  const candidates: string[] = [];
  if (previousSecrets) {
    for (const s of previousSecrets) {
      if (s && s.trim().length > 0) candidates.push(s.trim());
    }
  }
  const envPrev = env.NEWSLETTER_OUTBOX_ENCRYPTION_KEY_PREVIOUS?.trim();
  if (envPrev) {
    for (const part of envPrev.split(",")) {
      if (part.trim().length > 0) candidates.push(part.trim());
    }
  }
  return candidates.map((m) => deriveSingleHkdfKey(m));
}

export function encryptOptInConfirmationUrl(plaintextUrl: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintextUrl, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1.${iv.toString("base64url")}.${tag.toString("base64url")}.${encrypted.toString("base64url")}`;
}

function decryptWithSingleKey(iv: Buffer, tag: Buffer, encrypted: Buffer, key: Buffer): string {
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
}

export function decryptOptInConfirmationUrl(
  ciphertext: string,
  key: Buffer,
  fallbackKeys: readonly Buffer[] = [],
): string {
  const parts = ciphertext.split(".");
  if (parts.length !== 4 || parts[0] !== "v1") {
    throw new Error("Invalid encrypted confirmation URL format.");
  }
  const iv = Buffer.from(parts[1]!, "base64url");
  const tag = Buffer.from(parts[2]!, "base64url");
  const encrypted = Buffer.from(parts[3]!, "base64url");
  if (iv.length !== 12 || tag.length !== 16) {
    throw new Error("Invalid encrypted confirmation URL nonce or authentication tag length.");
  }

  const keysToTry = [key, ...fallbackKeys];
  let lastError: unknown;
  for (const candidateKey of keysToTry) {
    try {
      return decryptWithSingleKey(iv, tag, encrypted, candidateKey);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error("Failed to decrypt confirmation URL with configured encryption keys.");
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function renderMarkdownToSimpleHtml(markdown: string): string {
  const paragraphs = markdown
    .split(/\r?\n\r?\n/)
    .map((block) => block.trim())
    .filter((block) => block.length > 0);
  if (paragraphs.length === 0) return "<p></p>";
  return paragraphs
    .map((block) => {
      if (block.startsWith("## ")) {
        return `<h2>${escapeHtml(block.slice(3))}</h2>`;
      }
      if (block.startsWith("# ")) {
        return `<h1>${escapeHtml(block.slice(2))}</h1>`;
      }
      return `<p>${escapeHtml(block).replaceAll("\n", "<br/>")}</p>`;
    })
    .join("\n");
}

function buildOptInEmailBodies(options: {
  readonly locale: "zh-CN" | "en";
  readonly publicationTitle: string;
  readonly confirmationUrl: string;
}): { readonly subject: string; readonly text: string; readonly html: string } {
  const safeTitle = escapeHtml(options.publicationTitle);
  const safeUrl = escapeHtml(options.confirmationUrl);
  if (options.locale === "zh-CN") {
    return {
      subject: `确认订阅 ${options.publicationTitle}`,
      text:
        `感谢订阅 ${options.publicationTitle}。\n\n` +
        `请打开以下链接以确认您的订阅（24 小时内有效，一次性使用）：\n` +
        `${options.confirmationUrl}\n\n` +
        `如果这不是您本人发起的订阅请求，请忽略此邮件。`,
      html:
        `<div style="font-family:Georgia,serif;max-width:560px;margin:0 auto;line-height:1.7;">` +
        `<h1>确认订阅 ${safeTitle}</h1>` +
        `<p>请点击下方链接完成双确认订阅（24 小时内有效，一次性使用）：</p>` +
        `<p><a href="${safeUrl}">确认订阅</a></p>` +
        `<p style="color:#666;font-size:12px;">如果这不是您本人发起的订阅请求，请忽略此邮件。</p>` +
        `</div>`,
    };
  }
  return {
    subject: `Confirm your subscription to ${options.publicationTitle}`,
    text:
      `Thank you for subscribing to ${options.publicationTitle}.\n\n` +
      `Confirm your subscription using this one-time link (valid for 24 hours):\n` +
      `${options.confirmationUrl}\n\n` +
      `If you did not request this subscription, you can safely ignore this email.`,
    html:
      `<div style="font-family:Georgia,serif;max-width:560px;margin:0 auto;line-height:1.7;">` +
      `<h1>Confirm your subscription to ${safeTitle}</h1>` +
      `<p>Use the one-time link below to activate your subscription (valid for 24 hours):</p>` +
      `<p><a href="${safeUrl}">Confirm subscription</a></p>` +
      `<p style="color:#666;font-size:12px;">If you did not request this subscription, you can safely ignore this email.</p>` +
      `</div>`,
  };
}

export interface NewsletterStudioServiceOptions {
  readonly store: NewsletterStore;
  readonly studioStore: NewsletterStudioStore;
  readonly transport?: NewsletterMailTransport;
  readonly mailCapability?: MailCapability;
  readonly publicBaseUrl?: string;
  readonly encryptionSecret?: string;
  readonly previousEncryptionSecrets?: readonly string[];
  readonly optInCooldownMs?: number;
  readonly env?: NodeJS.ProcessEnv;
}

const DEFAULT_OPT_IN_COOLDOWN_MS = 60_000;

export class NewsletterStudioService {
  readonly orchestrator: NewsletterOrchestratorService;
  private readonly studioStore: NewsletterStudioStore;
  private readonly transport: NewsletterMailTransport;
  private readonly mailCapability: MailCapability;
  private readonly publicBaseUrl: string;
  private readonly encryptionKey: Buffer;
  private readonly fallbackEncryptionKeys: readonly Buffer[];
  private readonly optInCooldownMs: number;

  constructor(options: NewsletterStudioServiceOptions) {
    const resolvedEnv =
      options.transport && options.mailCapability
        ? { transport: options.transport, capability: options.mailCapability }
        : resolveNewsletterMailTransportFromEnv(options.env);
    this.transport = options.transport ?? resolvedEnv.transport;
    this.mailCapability = options.mailCapability ?? resolvedEnv.capability;
    this.studioStore = options.studioStore;
    this.publicBaseUrl = (
      options.publicBaseUrl ?? resolveTrustedPublicBaseUrl(options.env)
    ).replace(/\/+$/, "");
    this.encryptionKey = deriveEncryptionKey(options.encryptionSecret, options.env);
    this.fallbackEncryptionKeys = deriveFallbackEncryptionKeys(
      options.previousEncryptionSecrets,
      options.env,
    );
    this.optInCooldownMs = options.optInCooldownMs ?? DEFAULT_OPT_IN_COOLDOWN_MS;
    this.orchestrator = new NewsletterOrchestratorService({
      store: options.store,
      transport: this.transport,
    });
  }

  getMailCapability(): MailCapability {
    return this.mailCapability;
  }

  getPublicBaseUrl(): string {
    return this.publicBaseUrl;
  }

  private async resolveOwnedPublication(params: {
    readonly actorUserId: string;
    readonly publicationId?: string;
    readonly actorDisplayName?: string;
    readonly defaultLocale?: "zh-CN" | "en";
    readonly nowIso: string;
  }): Promise<StudioServiceResult<PersistedPublication>> {
    if (!params.actorUserId || params.actorUserId.trim().length === 0) {
      return {
        ok: false,
        statusCode: 401,
        errorCode: "AUTHENTICATION_REQUIRED",
        errorMessage: "Authentication is required to access Newsletter Studio.",
      };
    }

    if (params.publicationId && params.publicationId.trim().length > 0) {
      const targetId = params.publicationId.trim();
      const pub = await this.studioStore.getPublicationById(targetId);
      if (!pub) {
        return {
          ok: false,
          statusCode: 404,
          errorCode: "PUBLICATION_NOT_FOUND",
          errorMessage: `Publication "${targetId}" was not found.`,
        };
      }
      if (pub.ownerUserId !== params.actorUserId) {
        return {
          ok: false,
          statusCode: 403,
          errorCode: "PUBLICATION_FORBIDDEN",
          errorMessage: "You do not have permission to manage this publication.",
        };
      }
      return { ok: true, data: pub };
    }

    const defaultPubId = `pub-${params.actorUserId}`;
    const displayName = params.actorDisplayName?.trim() || "No Wave Dispatch";
    const ensured = await this.studioStore.ensurePublicationForOwner({
      publicationId: defaultPubId,
      ownerUserId: params.actorUserId,
      title: `${displayName} · Newsletter`,
      subtitle: "",
      fromName: displayName,
      defaultLocale: params.defaultLocale ?? "zh-CN",
      nowIso: params.nowIso,
    });
    return { ok: true, data: ensured };
  }

  async getStudioSnapshotForUser(params: {
    readonly actorUserId: string;
    readonly publicationId?: string;
    readonly actorDisplayName?: string;
    readonly nowIso?: string;
  }): Promise<StudioServiceResult<NewsletterStudioSnapshot>> {
    const nowIso = params.nowIso ?? new Date().toISOString();
    const pubRes = await this.resolveOwnedPublication({
      actorUserId: params.actorUserId,
      publicationId: params.publicationId,
      actorDisplayName: params.actorDisplayName,
      nowIso,
    });
    if (!pubRes.ok) return pubRes;
    const publication = pubRes.data;

    const [
      publications,
      drafts,
      subscribers,
      suppressions,
      campaigns,
      deliveries,
      rawOptInJobs,
      calendarEvents,
    ] = await Promise.all([
      this.studioStore.listPublicationsForOwner(params.actorUserId),
      this.studioStore.listDrafts(publication.id),
      this.studioStore.listSubscribersForPublication(publication.id),
      this.studioStore.listSuppressionsForPublication(publication.id),
      this.studioStore.listCampaignSummaries(publication.id),
      this.studioStore.listRecentDeliveries(publication.id),
      this.studioStore.listOptInOutboxJobs(publication.id),
      this.studioStore.listCalendarEvents(publication.id),
    ]);

    const optInOutbox = rawOptInJobs.map(
      ({ confirmationUrlEncrypted: _omit, ...safeJob }) => safeJob,
    );

    const stats: StudioStatsSnapshot = {
      totalSubscribers: subscribers.length,
      activeSubscribers: subscribers.filter((s) => s.status === "active").length,
      pendingOptInSubscribers: subscribers.filter((s) => s.status === "pending_opt_in").length,
      suppressedCount: suppressions.length,
      patronSubscribers: subscribers.filter((s) => s.status === "active" && s.tier === "patron")
        .length,
      queuedDeliveries: deliveries.filter((d) => d.status === "queued").length,
      retryingDeliveries: deliveries.filter((d) => d.status === "retrying").length,
      acceptedDeliveries: deliveries.filter((d) => d.status === "accepted").length,
      deliveredCount: deliveries.filter((d) => d.status === "delivered").length,
      failedDeliveries: deliveries.filter((d) => d.status === "failed").length,
      bouncedCount: deliveries.filter((d) => d.status === "bounced").length,
      complainedCount: deliveries.filter((d) => d.status === "complained").length,
      pendingOptInEmails: optInOutbox.filter(
        (j) => j.status === "pending" || j.status === "leased",
      ).length,
      failedOptInEmails: optInOutbox.filter((j) => j.status === "dead_letter").length,
    };

    return {
      ok: true,
      data: {
        publication,
        publications,
        drafts,
        subscribers,
        suppressions,
        campaigns,
        deliveries,
        optInOutbox,
        calendarEvents,
        stats,
        mailCapability: this.mailCapability,
      },
    };
  }

  async saveDraftForUser(params: {
    readonly actorUserId: string;
    readonly publicationId?: string;
    readonly draftId?: string;
    readonly issueNumber: number;
    readonly subject: string;
    readonly previewText?: string;
    readonly markdownBody: string;
    readonly segment?: string;
    readonly status?: NewsletterDraftStatus;
    readonly scheduledForIso?: string | null;
    readonly nowIso?: string;
  }): Promise<StudioServiceResult<PersistedNewsletterDraft>> {
    const nowIso = params.nowIso ?? new Date().toISOString();
    const pubRes = await this.resolveOwnedPublication({
      actorUserId: params.actorUserId,
      publicationId: params.publicationId,
      nowIso,
    });
    if (!pubRes.ok) return pubRes;

    const subject = params.subject.trim();
    if (subject.length === 0) {
      return {
        ok: false,
        statusCode: 400,
        errorCode: "INVALID_SUBJECT",
        errorMessage: "Newsletter subject cannot be empty.",
      };
    }
    if (!Number.isInteger(params.issueNumber) || params.issueNumber <= 0) {
      return {
        ok: false,
        statusCode: 400,
        errorCode: "INVALID_ISSUE_NUMBER",
        errorMessage: "Issue number must be a positive integer.",
      };
    }

    const saved = await this.studioStore.saveDraft({
      id: params.draftId?.trim() || `draft-${randomUUID()}`,
      publicationId: pubRes.data.id,
      issueNumber: params.issueNumber,
      subject,
      previewText: (params.previewText ?? "").trim(),
      markdownBody: params.markdownBody,
      segment: (params.segment ?? "all").trim() || "all",
      status: params.status ?? "draft",
      scheduledForIso: params.scheduledForIso ?? null,
      nowIso,
    });
    return { ok: true, data: saved };
  }

  async enqueueCampaignForUser(params: {
    readonly actorUserId: string;
    readonly publicationId?: string;
    readonly draftId?: string;
    readonly issueNumber: number;
    readonly segment?: string;
    readonly subject: string;
    readonly markdownBody: string;
    readonly nowIso?: string;
  }): Promise<StudioServiceResult<EnqueueCampaignReceipt>> {
    const nowIso = params.nowIso ?? new Date().toISOString();
    const pubRes = await this.resolveOwnedPublication({
      actorUserId: params.actorUserId,
      publicationId: params.publicationId,
      nowIso,
    });
    if (!pubRes.ok) return pubRes;

    const subject = params.subject.trim();
    if (subject.length === 0) {
      return {
        ok: false,
        statusCode: 400,
        errorCode: "INVALID_SUBJECT",
        errorMessage: "Campaign subject cannot be empty.",
      };
    }

    const htmlBody = renderMarkdownToSimpleHtml(params.markdownBody);
    const unsubscribeBaseUrl = `${this.publicBaseUrl}/api/v1/newsletter/unsubscribe`;
    const result = await this.orchestrator.enqueueIssueDispatch({
      publicationId: pubRes.data.id,
      issueNumber: params.issueNumber,
      segment: (params.segment ?? "all").trim() || "all",
      subject,
      htmlBody,
      textBody: params.markdownBody,
      unsubscribeBaseUrl,
      nowIso,
    });
    if (!result.ok || !result.data) {
      return {
        ok: false,
        statusCode: result.errorCode === "DISPATCH_GATE_BLOCKED" ? 409 : 400,
        errorCode: result.errorCode ?? "CAMPAIGN_ENQUEUE_FAILED",
        errorMessage: result.errorMessage ?? "Failed to enqueue newsletter campaign.",
      };
    }

    if (params.draftId && params.draftId.trim().length > 0) {
      await this.studioStore.markDraftDispatched({
        draftId: params.draftId.trim(),
        publicationId: pubRes.data.id,
        campaignId: result.data.campaignId,
        nowIso,
      });
    }

    return { ok: true, data: result.data };
  }

  async dispatchPendingForUser(params: {
    readonly actorUserId: string;
    readonly publicationId?: string;
    readonly workerId?: string;
    readonly limit?: number;
    readonly nowIso?: string;
  }): Promise<
    StudioServiceResult<{
      readonly campaignDispatch: OutboxDrainReport;
      readonly optInDispatch: OptInOutboxDrainReport;
    }>
  > {
    const nowIso = params.nowIso ?? new Date().toISOString();
    const pubRes = await this.resolveOwnedPublication({
      actorUserId: params.actorUserId,
      publicationId: params.publicationId,
      nowIso,
    });
    if (!pubRes.ok) return pubRes;

    const workerId = params.workerId ?? `studio-worker-${params.actorUserId}`;
    const limit = params.limit ?? 50;
    const publicationId = pubRes.data.id;
    const [optInDispatch, campaignDispatch] = await Promise.all([
      this.drainOptInOutbox({ workerId, publicationId, limit, nowIso }),
      this.orchestrator.drainOutboxBatch({ workerId, publicationId, limit, nowIso }),
    ]);

    return {
      ok: true,
      data: { campaignDispatch, optInDispatch },
    };
  }

  async saveCalendarEventForUser(params: {
    readonly actorUserId: string;
    readonly publicationId?: string;
    readonly eventId?: string;
    readonly title: string;
    readonly dateIso: string;
    readonly kind: EditorialEventKind;
    readonly status: EditorialEventStatus;
    readonly notes?: string;
    readonly nowIso?: string;
  }): Promise<StudioServiceResult<PersistedCalendarEvent>> {
    const nowIso = params.nowIso ?? new Date().toISOString();
    const pubRes = await this.resolveOwnedPublication({
      actorUserId: params.actorUserId,
      publicationId: params.publicationId,
      nowIso,
    });
    if (!pubRes.ok) return pubRes;

    const title = params.title.trim();
    if (title.length === 0) {
      return {
        ok: false,
        statusCode: 400,
        errorCode: "INVALID_TITLE",
        errorMessage: "Calendar event title cannot be empty.",
      };
    }

    const saved = await this.studioStore.saveCalendarEvent({
      id: params.eventId?.trim() || `evt-${randomUUID()}`,
      publicationId: pubRes.data.id,
      title,
      dateIso: params.dateIso.trim(),
      kind: params.kind,
      status: params.status,
      notes: (params.notes ?? "").trim(),
      nowIso,
    });
    return { ok: true, data: saved };
  }

  async deleteCalendarEventForUser(params: {
    readonly actorUserId: string;
    readonly publicationId?: string;
    readonly eventId: string;
    readonly nowIso?: string;
  }): Promise<StudioServiceResult<{ readonly deleted: boolean }>> {
    const nowIso = params.nowIso ?? new Date().toISOString();
    const pubRes = await this.resolveOwnedPublication({
      actorUserId: params.actorUserId,
      publicationId: params.publicationId,
      nowIso,
    });
    if (!pubRes.ok) return pubRes;

    const deleted = await this.studioStore.deleteCalendarEvent({
      eventId: params.eventId,
      publicationId: pubRes.data.id,
    });
    return { ok: true, data: { deleted } };
  }

  /**
   * Public Double Opt-In subscription entrypoint (P0-2).
   *
   * 1. Validates email & suppression list via `orchestrator.requestSubscription`.
   * 2. Persists subscriber (`pending_opt_in`) + SHA-256 hash of 256-bit token.
   * 3. Builds confirmation URL from trusted server-side `publicBaseUrl`.
   * 4. Encrypts confirmation URL (AES-256-GCM) and enqueues durable
   *    `newsletter_opt_in_outbox` record (NEVER stores plaintext token in DB).
   * 5. Optionally drains immediately (`dispatchImmediately: true`), returning
   *    explicit dispatch status without EVER leaking the raw opt-in token.
   */
  async requestDoubleOptInSubscription(params: {
    readonly email: string;
    readonly locale: "zh-CN" | "en";
    readonly tier?: "free" | "patron";
    readonly segments?: readonly string[];
    readonly publicationId?: string;
    readonly nowIso?: string;
    readonly dispatchImmediately?: boolean;
  }): Promise<StudioServiceResult<DoubleOptInRequestReceipt>> {
    const nowIso = params.nowIso ?? new Date().toISOString();
    const publicationId = params.publicationId?.trim() || "default";
    const normalizedEmail = params.email.trim().toLowerCase();

    if (this.optInCooldownMs > 0 && normalizedEmail.length > 0) {
      const sinceIso = new Date(Date.parse(nowIso) - this.optInCooldownMs).toISOString();
      const recentJob = await this.studioStore.findRecentOptInOutboxForEmail({
        publicationId,
        recipientEmail: normalizedEmail,
        sinceIso,
      });
      if (recentJob) {
        const existingSub = await this.orchestrator.getSubscriber(normalizedEmail, publicationId);
        if (existingSub && existingSub.status === "pending_opt_in") {
          return {
            ok: true,
            data: {
              subscriberId: existingSub.subscriberId,
              email: existingSub.email,
              status: existingSub.status,
              optInOutboxId: recentJob.id,
              optInDispatchStatus:
                recentJob.status === "completed"
                  ? "accepted"
                  : recentJob.status === "dead_letter"
                    ? "failed"
                    : "queued",
              mailProviderReady: this.transport.isProductionReady,
              cooldownSuppressed: true,
            },
          };
        }
      }
    }

    const subResult = await this.orchestrator.requestSubscription({
      email: params.email,
      publicationId,
      locale: params.locale,
      tier: params.tier ?? "free",
      segments: params.segments,
      nowIso,
    });
    if (!subResult.ok || !subResult.data) {
      return {
        ok: false,
        statusCode: subResult.errorCode === "EMAIL_SUPPRESSED" ? 409 : 400,
        errorCode: subResult.errorCode ?? "SUBSCRIPTION_REJECTED",
        errorMessage: subResult.errorMessage ?? "Subscription request was rejected.",
      };
    }

    const { subscriber, optInToken } = subResult.data;

    if (!optInToken) {
      // Already active subscriber
      return {
        ok: true,
        data: {
          subscriberId: subscriber.subscriberId,
          email: subscriber.email,
          status: subscriber.status,
          optInOutboxId: "",
          optInDispatchStatus: "accepted",
          mailProviderReady: this.transport.isProductionReady,
        },
      };
    }

    const pub =
      publicationId !== "default"
        ? await this.studioStore.getPublicationById(publicationId)
        : null;
    const publicationTitle = pub?.title ?? "No Wave";

    const confirmationUrl = `${this.publicBaseUrl}/newsletter/confirm?email=${encodeURIComponent(
      subscriber.email,
    )}&token=${encodeURIComponent(optInToken)}&publicationId=${encodeURIComponent(publicationId)}`;
    const encryptedUrl = encryptOptInConfirmationUrl(confirmationUrl, this.encryptionKey);
    const tokenFingerprint = hashNewsletterToken(optInToken).slice(0, 16);
    const outboxId = `optin-${randomUUID()}`;
    const idempotencyKey = `optin:${subscriber.subscriberId}:${tokenFingerprint}`;
    const subject =
      params.locale === "zh-CN"
        ? `确认订阅 ${publicationTitle}`
        : `Confirm your subscription to ${publicationTitle}`;

    const job = await this.studioStore.enqueueOptInOutbox({
      id: outboxId,
      subscriberId: subscriber.subscriberId,
      publicationId,
      recipientEmail: subscriber.email,
      locale: params.locale,
      idempotencyKey,
      subject,
      confirmationUrlEncrypted: encryptedUrl,
      maxAttempts: 5,
      nowIso,
    });

    if (this.transport.kind === "unconfigured") {
      return {
        ok: true,
        data: {
          subscriberId: subscriber.subscriberId,
          email: subscriber.email,
          status: subscriber.status,
          optInOutboxId: job.id,
          optInDispatchStatus: "mail_unconfigured",
          mailProviderReady: false,
          errorCode: "MAIL_PROVIDER_NOT_CONFIGURED",
        },
      };
    }

    if (params.dispatchImmediately) {
      // Scope strictly to this single newly-created opt-in job and publication so
      // a public subscribe request can NEVER drain other jobs or other publications.
      const report = await this.drainOptInOutbox({
        workerId: "inline-opt-in-dispatcher",
        publicationId,
        outboxId: job.id,
        limit: 1,
        nowIso,
      });
      const failedErr = report.errors.find((e) => e.outboxId === job.id);
      if (failedErr) {
        return {
          ok: true,
          data: {
            subscriberId: subscriber.subscriberId,
            email: subscriber.email,
            status: subscriber.status,
            optInOutboxId: job.id,
            optInDispatchStatus: failedErr.retryable ? "retrying" : "failed",
            mailProviderReady: true,
            errorCode: failedErr.code,
          },
        };
      }
      if (report.acceptedCount > 0) {
        return {
          ok: true,
          data: {
            subscriberId: subscriber.subscriberId,
            email: subscriber.email,
            status: subscriber.status,
            optInOutboxId: job.id,
            optInDispatchStatus: "accepted",
            mailProviderReady: true,
          },
        };
      }
    }

    return {
      ok: true,
      data: {
        subscriberId: subscriber.subscriberId,
        email: subscriber.email,
        status: subscriber.status,
        optInOutboxId: job.id,
        optInDispatchStatus: "queued",
        mailProviderReady: this.transport.isProductionReady,
      },
    };
  }

  async drainOptInOutbox(params: {
    readonly workerId: string;
    readonly publicationId?: string;
    readonly outboxId?: string;
    readonly limit?: number;
    readonly leaseMs?: number;
    readonly nowIso?: string;
  }): Promise<OptInOutboxDrainReport> {
    const nowIso = params.nowIso ?? new Date().toISOString();
    const nowMs = Date.parse(nowIso);
    const leaseToken = `optin-lease-${randomUUID()}`;
    const leaseExpiresAtIso = new Date(nowMs + (params.leaseMs ?? DEFAULT_LEASE_MS)).toISOString();

    const claimed = await this.studioStore.claimOptInOutboxBatch({
      workerId: params.workerId,
      leaseToken,
      leaseExpiresAtIso,
      limit: params.limit ?? 25,
      nowIso,
      ...(params.publicationId ? { publicationId: params.publicationId.trim() } : {}),
      ...(params.outboxId ? { outboxId: params.outboxId.trim() } : {}),
    });

    let acceptedCount = 0;
    let retryingCount = 0;
    let failedCount = 0;
    const errors: { outboxId: string; code: string; retryable: boolean }[] = [];

    for (const job of claimed) {
      try {
        const confirmationUrl = decryptOptInConfirmationUrl(
          job.confirmationUrlEncrypted,
          this.encryptionKey,
          this.fallbackEncryptionKeys,
        );
        const pub =
          job.publicationId !== "default"
            ? await this.studioStore.getPublicationById(job.publicationId)
            : null;
        const bodies = buildOptInEmailBodies({
          locale: job.locale,
          publicationTitle: pub?.title ?? "No Wave",
          confirmationUrl,
        });

        const receipt = await this.transport.send({
          to: job.recipientEmail,
          subject: bodies.subject,
          text: bodies.text,
          html: bodies.html,
          idempotencyKey: job.idempotencyKey,
          messageKind: "opt_in_confirmation",
        });

        await this.studioStore.markOptInOutboxCompleted({
          outboxId: job.id,
          leaseToken,
          providerKind: receipt.provider,
          providerMessageId: receipt.messageId,
          nowIso,
        });
        acceptedCount += 1;
      } catch (err: unknown) {
        const isMailErr = err instanceof MailProviderError;
        const code = isMailErr ? err.code : "OPT_IN_DISPATCH_ERROR";
        const retryable = isMailErr ? err.retryable : false;
        const message = err instanceof Error ? err.message : "Failed to send confirmation email.";
        const exhausted = !retryable || job.attempts >= job.maxAttempts;
        const backoffMs = DEFAULT_BASE_BACKOFF_MS * Math.pow(2, Math.max(0, job.attempts - 1));
        const nextAttemptAtIso = exhausted ? null : new Date(nowMs + backoffMs).toISOString();

        await this.studioStore.markOptInOutboxFailure({
          outboxId: job.id,
          leaseToken,
          errorCode: code,
          errorMessage: message,
          nextAttemptAtIso,
          deadLetter: exhausted,
          nowIso,
        });
        errors.push({ outboxId: job.id, code, retryable: !exhausted });
        if (exhausted) {
          failedCount += 1;
        } else {
          retryingCount += 1;
        }
      }
    }

    return {
      workerId: params.workerId,
      claimedCount: claimed.length,
      acceptedCount,
      retryingCount,
      failedCount,
      errors,
    };
  }

  async confirmDoubleOptIn(params: {
    readonly email: string;
    readonly token: string;
    readonly publicationId?: string;
    readonly nowIso?: string;
  }): Promise<OrchestratorResult<PersistedSubscriber>> {
    return this.orchestrator.confirmDoubleOptIn({
      email: params.email,
      token: params.token,
      ...(params.publicationId ? { publicationId: params.publicationId } : {}),
      nowIso: params.nowIso ?? new Date().toISOString(),
    });
  }

  async oneClickUnsubscribe(params: {
    readonly token: string;
    readonly publicationId?: string;
    readonly nowIso?: string;
  }): Promise<
    OrchestratorResult<{
      readonly email: string;
      readonly subscriberId?: string;
      readonly publicationId?: string;
      readonly alreadySuppressed: boolean;
      readonly alreadyUnsubscribed: boolean;
    }>
  > {
    return this.orchestrator.unsubscribeByToken({
      token: params.token,
      ...(params.publicationId ? { publicationId: params.publicationId } : {}),
      nowIso: params.nowIso ?? new Date().toISOString(),
    });
  }

  async ingestVerifiedWebhook(
    cmd: ProviderWebhookCommand,
  ): Promise<OrchestratorResult<{ readonly duplicate: boolean; readonly suppressed: boolean }>> {
    return this.orchestrator.processProviderWebhook(cmd);
  }
}
