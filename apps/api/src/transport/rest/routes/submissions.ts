/**
 * Editorial Submissions, Double-Blind Peer Review & Serialization REST Routes
 * (`/api/v1/me/submissions/*`).
 *
 * Every mutating route authenticates the caller via `authenticatedWriteActor`
 * BEFORE reading the request body (ADR 0058).
 */

import type { RestRouteContext, RestRouteHandler } from './context.ts';
import {
  authenticatedActorId,
  authenticatedWriteActor,
  readJsonObject,
  sendBadInput,
  sendJson,
  sendJsonBodyError,
  sendServiceError,
  sendUnauthenticated,
  sendUnavailable,
} from '../http.ts';
import type {
  PersistedBallotVote,
  PersistedChapterAccessTier,
  PersistedReaderRole,
  PersistedSerialCadence,
  PersistedSerialChapter,
  PersistedSubmissionLanguage,
} from '../../../persistence/submissions-store.ts';
import type {
  ServiceResult,
  SubmissionsActor,
} from '../../../application/submissions-runtime-service.ts';

const SAFE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

async function resolveReadActor(ctx: RestRouteContext): Promise<SubmissionsActor | null> {
  if (!ctx.services) {
    sendUnavailable(ctx.response);
    return null;
  }
  const actorId = await authenticatedActorId(ctx.request, ctx.services, ctx.env);
  if (!actorId) {
    sendUnauthenticated(ctx.response);
    return null;
  }
  return { userId: actorId };
}

async function resolveWriteActor(ctx: RestRouteContext): Promise<SubmissionsActor | null> {
  if (!ctx.services) {
    sendUnavailable(ctx.response);
    return null;
  }
  const actorId = await authenticatedWriteActor(ctx.request, ctx.response, ctx.services, ctx.env);
  if (!actorId) return null;
  return { userId: actorId };
}

async function readBodyOrRespond(ctx: RestRouteContext): Promise<Record<string, unknown> | null> {
  const parsed = await readJsonObject(ctx.request);
  if (!parsed.ok) {
    sendJsonBodyError(ctx.response, ctx.request, parsed);
    return null;
  }
  return parsed.value;
}

function asString(val: unknown): string {
  return typeof val === 'string' ? val : '';
}

function asOptionalString(val: unknown): string | undefined {
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
}

function asOptionalNumber(val: unknown): number | undefined {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim().length > 0) {
    const parsed = Number(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function sendDeskResult<T>(ctx: RestRouteContext, result: ServiceResult<T>): void {
  if (!result.ok) {
    sendJson(ctx.response, result.statusCode, {
      error: {
        code: result.errorCode ?? 'INTERNAL_ERROR',
        message: result.errorMessage ?? 'Request failed.',
      },
    });
    return;
  }
  sendJson(ctx.response, result.statusCode, { data: result.data });
}

const handleGetDesk: RestRouteHandler = async (ctx) => {
  ctx.response.setHeader('cache-control', 'no-store');
  ctx.response.setHeader('x-robots-tag', 'noindex, nofollow');
  const actor = await resolveReadActor(ctx);
  if (!actor) return;
  if (!ctx.submissionsDesk) {
    sendUnavailable(ctx.response);
    return;
  }
  const publicationId = ctx.url.searchParams.get('publicationId')?.trim() || undefined;
  if (publicationId && !SAFE_ID_PATTERN.test(publicationId)) {
    sendBadInput(ctx.response, 'Invalid publicationId.');
    return;
  }
  try {
    const result = await ctx.submissionsDesk.getDeskSnapshotForUser(actor, publicationId);
    sendDeskResult(ctx, result);
  } catch (error) {
    sendServiceError(ctx.response, error);
  }
};

const handleCreateSubmission: RestRouteHandler = async (ctx) => {
  ctx.response.setHeader('cache-control', 'no-store');
  const actor = await resolveWriteActor(ctx);
  if (!actor) return;
  if (!ctx.submissionsDesk) {
    sendUnavailable(ctx.response);
    return;
  }
  const body = await readBodyOrRespond(ctx);
  if (!body) return;

  const publicationId = asOptionalString(body.publicationId);
  if (publicationId && !SAFE_ID_PATTERN.test(publicationId)) {
    sendBadInput(ctx.response, 'Invalid publicationId.');
    return;
  }
  const headerIdem = ctx.request.headers['idempotency-key'];
  const idempotencyKey =
    asOptionalString(body.idempotencyKey) ??
    (typeof headerIdem === 'string' && headerIdem.trim().length > 0 ? headerIdem.trim() : undefined);

  try {
    const result = await ctx.submissionsDesk.submitManuscript(actor, {
      publicationId,
      idempotencyKey,
      authorName: asString(body.authorName),
      authorEmail: asOptionalString(body.authorEmail),
      authorHandle: asOptionalString(body.authorHandle),
      authorAffiliation: asOptionalString(body.authorAffiliation),
      title: asString(body.title),
      bodyText: asString(body.bodyText),
      genre: asString(body.genre),
      language: asOptionalString(body.language) as PersistedSubmissionLanguage | undefined,
      simultaneousSubmission: Boolean(body.simultaneousSubmission),
      requiredReaders: asOptionalNumber(body.requiredReaders),
    });
    sendDeskResult(ctx, result);
  } catch (error) {
    sendServiceError(ctx.response, error);
  }
};

const handleGetSubmission: RestRouteHandler = async (ctx) => {
  ctx.response.setHeader('cache-control', 'no-store');
  ctx.response.setHeader('x-robots-tag', 'noindex, nofollow');
  const actor = await resolveReadActor(ctx);
  if (!actor) return;
  if (!ctx.submissionsDesk) {
    sendUnavailable(ctx.response);
    return;
  }
  const submissionId = ctx.routeParams.id ?? '';
  if (!SAFE_ID_PATTERN.test(submissionId)) {
    sendBadInput(ctx.response, 'Invalid submission id.');
    return;
  }
  try {
    const result = await ctx.submissionsDesk.getSubmissionForActor(actor, submissionId);
    sendDeskResult(ctx, result);
  } catch (error) {
    sendServiceError(ctx.response, error);
  }
};

const handleAssignReaders: RestRouteHandler = async (ctx) => {
  ctx.response.setHeader('cache-control', 'no-store');
  const actor = await resolveWriteActor(ctx);
  if (!actor) return;
  if (!ctx.submissionsDesk) {
    sendUnavailable(ctx.response);
    return;
  }
  const submissionId = ctx.routeParams.id ?? '';
  if (!SAFE_ID_PATTERN.test(submissionId)) {
    sendBadInput(ctx.response, 'Invalid submission id.');
    return;
  }
  const body = await readBodyOrRespond(ctx);
  if (!body) return;

  if (!Array.isArray(body.readers)) {
    sendBadInput(ctx.response, 'readers must be an array.');
    return;
  }

  const readers = body.readers
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => ({
      readerUserId: asString(item.readerUserId),
      readerRole: asString(item.readerRole) as PersistedReaderRole,
      readerAffiliation: asOptionalString(item.readerAffiliation),
    }));

  try {
    const result = await ctx.submissionsDesk.assignReaders(actor, {
      submissionId,
      readers,
    });
    sendDeskResult(ctx, result);
  } catch (error) {
    sendServiceError(ctx.response, error);
  }
};

const handleRecordBallot: RestRouteHandler = async (ctx) => {
  ctx.response.setHeader('cache-control', 'no-store');
  const actor = await resolveWriteActor(ctx);
  if (!actor) return;
  if (!ctx.submissionsDesk) {
    sendUnavailable(ctx.response);
    return;
  }
  const submissionId = ctx.routeParams.id ?? '';
  if (!SAFE_ID_PATTERN.test(submissionId)) {
    sendBadInput(ctx.response, 'Invalid submission id.');
    return;
  }
  const body = await readBodyOrRespond(ctx);
  if (!body) return;

  try {
    const result = await ctx.submissionsDesk.recordBallot(actor, {
      submissionId,
      readerRole: asOptionalString(body.readerRole) as PersistedReaderRole | undefined,
      voice: asOptionalNumber(body.voice) ?? 0,
      structure: asOptionalNumber(body.structure) ?? 0,
      originality: asOptionalNumber(body.originality) ?? 0,
      craft: asOptionalNumber(body.craft) ?? 0,
      thematicFit: asOptionalNumber(body.thematicFit) ?? 0,
      vote: asString(body.vote) as PersistedBallotVote,
      confidentialNote: asOptionalString(body.confidentialNote),
      authorFeedback: asOptionalString(body.authorFeedback),
    });
    sendDeskResult(ctx, result);
  } catch (error) {
    sendServiceError(ctx.response, error);
  }
};

const handleRecordDecision: RestRouteHandler = async (ctx) => {
  ctx.response.setHeader('cache-control', 'no-store');
  const actor = await resolveWriteActor(ctx);
  if (!actor) return;
  if (!ctx.submissionsDesk) {
    sendUnavailable(ctx.response);
    return;
  }
  const submissionId = ctx.routeParams.id ?? '';
  if (!SAFE_ID_PATTERN.test(submissionId)) {
    sendBadInput(ctx.response, 'Invalid submission id.');
    return;
  }
  const body = await readBodyOrRespond(ctx);
  if (!body) return;

  try {
    const result = await ctx.submissionsDesk.recordDecision(actor, {
      submissionId,
      decision: asString(body.decision) as 'accepted' | 'revision_requested' | 'declined',
      decisionNote: asString(body.decisionNote),
    });
    sendDeskResult(ctx, result);
  } catch (error) {
    sendServiceError(ctx.response, error);
  }
};

const handleSubmitRevision: RestRouteHandler = async (ctx) => {
  ctx.response.setHeader('cache-control', 'no-store');
  const actor = await resolveWriteActor(ctx);
  if (!actor) return;
  if (!ctx.submissionsDesk) {
    sendUnavailable(ctx.response);
    return;
  }
  const submissionId = ctx.routeParams.id ?? '';
  if (!SAFE_ID_PATTERN.test(submissionId)) {
    sendBadInput(ctx.response, 'Invalid submission id.');
    return;
  }
  const body = await readBodyOrRespond(ctx);
  if (!body) return;

  try {
    const result = await ctx.submissionsDesk.submitRevision(actor, {
      submissionId,
      title: asOptionalString(body.title),
      bodyText: asString(body.bodyText),
    });
    sendDeskResult(ctx, result);
  } catch (error) {
    sendServiceError(ctx.response, error);
  }
};

const handleWithdrawSubmission: RestRouteHandler = async (ctx) => {
  ctx.response.setHeader('cache-control', 'no-store');
  const actor = await resolveWriteActor(ctx);
  if (!actor) return;
  if (!ctx.submissionsDesk) {
    sendUnavailable(ctx.response);
    return;
  }
  const submissionId = ctx.routeParams.id ?? '';
  if (!SAFE_ID_PATTERN.test(submissionId)) {
    sendBadInput(ctx.response, 'Invalid submission id.');
    return;
  }
  try {
    const result = await ctx.submissionsDesk.withdrawSubmission(actor, submissionId);
    sendDeskResult(ctx, result);
  } catch (error) {
    sendServiceError(ctx.response, error);
  }
};

const handleSaveSerializationPlan: RestRouteHandler = async (ctx) => {
  ctx.response.setHeader('cache-control', 'no-store');
  const actor = await resolveWriteActor(ctx);
  if (!actor) return;
  if (!ctx.submissionsDesk) {
    sendUnavailable(ctx.response);
    return;
  }
  const body = await readBodyOrRespond(ctx);
  if (!body) return;

  const publicationId = asOptionalString(body.publicationId);
  if (publicationId && !SAFE_ID_PATTERN.test(publicationId)) {
    sendBadInput(ctx.response, 'Invalid publicationId.');
    return;
  }
  if (!Array.isArray(body.chapters)) {
    sendBadInput(ctx.response, 'chapters must be an array.');
    return;
  }

  const chapters: PersistedSerialChapter[] = body.chapters
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item, idx) => ({
      chapterNumber: asOptionalNumber(item.chapterNumber) ?? idx + 1,
      slug: asString(item.slug),
      title: asString(item.title),
      wordCount: asOptionalNumber(item.wordCount) ?? 1500,
      language: (asOptionalString(item.language) ?? 'zh-CN') as PersistedSubmissionLanguage,
      accessTier: (asOptionalString(item.accessTier) ?? 'public') as PersistedChapterAccessTier,
      summary: asString(item.summary),
      readyForRelease: Boolean(item.readyForRelease),
    }));

  try {
    const result = await ctx.submissionsDesk.saveSerializationPlan(actor, {
      id: asOptionalString(body.id),
      publicationId,
      seriesSlug: asString(body.seriesSlug),
      seriesTitle: asString(body.seriesTitle),
      authorName: asString(body.authorName),
      cadence: asString(body.cadence) as PersistedSerialCadence,
      launchDateIso: asString(body.launchDateIso),
      chapters,
    });
    sendDeskResult(ctx, result);
  } catch (error) {
    sendServiceError(ctx.response, error);
  }
};

const handleDeleteSerializationPlan: RestRouteHandler = async (ctx) => {
  ctx.response.setHeader('cache-control', 'no-store');
  const actor = await resolveWriteActor(ctx);
  if (!actor) return;
  if (!ctx.submissionsDesk) {
    sendUnavailable(ctx.response);
    return;
  }
  const planId = ctx.routeParams.id ?? '';
  if (!SAFE_ID_PATTERN.test(planId)) {
    sendBadInput(ctx.response, 'Invalid plan id.');
    return;
  }
  const publicationId = ctx.url.searchParams.get('publicationId')?.trim() || undefined;
  if (publicationId && !SAFE_ID_PATTERN.test(publicationId)) {
    sendBadInput(ctx.response, 'Invalid publicationId.');
    return;
  }
  try {
    const result = await ctx.submissionsDesk.deleteSerializationPlan(actor, planId, publicationId);
    sendDeskResult(ctx, result);
  } catch (error) {
    sendServiceError(ctx.response, error);
  }
};

const HANDLERS: Readonly<Record<string, RestRouteHandler>> = Object.freeze({
  'me.submissions.desk': handleGetDesk,
  'me.submissions.create': handleCreateSubmission,
  'me.submissions.item': handleGetSubmission,
  'me.submissions.assign': handleAssignReaders,
  'me.submissions.ballots': handleRecordBallot,
  'me.submissions.decision': handleRecordDecision,
  'me.submissions.revisions': handleSubmitRevision,
  'me.submissions.withdraw': handleWithdrawSubmission,
  'me.submissions.serializations': handleSaveSerializationPlan,
  'me.submissions.serializations.item': handleDeleteSerializationPlan,
});

export const SUBMISSIONS_ROUTE_IDS = Object.freeze(Object.keys(HANDLERS));

export async function handleSubmissionsRoutes(context: RestRouteContext): Promise<boolean> {
  const handler = context.routeId ? HANDLERS[context.routeId] : undefined;
  if (!handler) return false;
  await handler(context);
  return true;
}
