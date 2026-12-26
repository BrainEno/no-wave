/**
 * REST transport handlers for Creator Writing Trust, Server-Side Manuscript Revisions,
 * Originality Declarations & Verifiable Authorship Timestamp Attestations.
 */

import type { RestRouteContext, RestRouteHandler } from './context.ts';
import {
  authenticatedActorId,
  authenticatedWriteActor,
  decodeSlug,
  parseInteger,
  readJsonObject,
  sendBadInput,
  sendJson,
  sendJsonBodyError,
  sendUnauthenticated,
  sendUnavailable,
} from '../http.ts';
import { CreatorTrustError } from '../../../application/creator-trust-service.ts';

function handleTrustError(ctx: RestRouteContext, error: unknown): void {
  if (error instanceof CreatorTrustError) {
    sendJson(ctx.response, error.status, {
      error: { code: error.code, message: error.message },
    });
    return;
  }
  sendJson(ctx.response, 500, {
    error: {
      code: 'INTERNAL_SERVER_ERROR',
      message: error instanceof Error ? error.message : 'Unexpected creator trust error.',
    },
  });
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

async function requireReadActorAndCreatorTrust(
  ctx: RestRouteContext,
): Promise<{ actorId: string; creatorTrust: NonNullable<RestRouteContext['creatorTrust']> } | null> {
  if (!ctx.services) {
    sendUnavailable(ctx.response);
    return null;
  }
  const actorId = await authenticatedActorId(ctx.request, ctx.services, ctx.env);
  if (!actorId) {
    sendUnauthenticated(ctx.response);
    return null;
  }
  if (!ctx.creatorTrust) {
    sendUnavailable(ctx.response);
    return null;
  }
  return { actorId, creatorTrust: ctx.creatorTrust };
}

async function requireWriteActorAndCreatorTrust(
  ctx: RestRouteContext,
): Promise<{ actorId: string; creatorTrust: NonNullable<RestRouteContext['creatorTrust']> } | null> {
  if (!ctx.services) {
    sendUnavailable(ctx.response);
    return null;
  }
  const actorId = await authenticatedWriteActor(ctx.request, ctx.response, ctx.services, ctx.env);
  if (!actorId) {
    return null;
  }
  if (!ctx.creatorTrust) {
    sendUnavailable(ctx.response);
    return null;
  }
  return { actorId, creatorTrust: ctx.creatorTrust };
}

const CREATOR_TRUST_ROUTE_HANDLERS: Readonly<Record<string, RestRouteHandler>> = Object.freeze({
  'me.articles.revisions': async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, url, routeParams } = ctx;
    if (request.method === 'GET') {
      const resolved = await requireReadActorAndCreatorTrust(ctx);
      if (!resolved) return;
      const articleId = routeParams.id ?? '';
      if (!articleId || articleId.length > 128) {
        sendBadInput(response, 'Invalid article id.');
        return;
      }
      try {
        const locale = url.searchParams.get('locale') ?? 'zh-CN';
        const limit = parseInteger(url.searchParams, 'limit', 30, 1, 100);
        if (limit === null) {
          sendBadInput(response, 'Invalid limit parameter.');
          return;
        }
        const revisions = await resolved.creatorTrust.listRevisions(
          resolved.actorId,
          articleId,
          locale,
          limit,
        );
        sendJson(response, 200, { data: { revisions } });
      } catch (error) {
        handleTrustError(ctx, error);
      }
      return;
    }

    // Auth-first before reading request body or checking store availability (ADR 0058).
    const resolved = await requireWriteActorAndCreatorTrust(ctx);
    if (!resolved) return;
    const articleId = routeParams.id ?? '';
    if (!articleId || articleId.length > 128) {
      sendBadInput(response, 'Invalid article id.');
      return;
    }
    const bodyResult = await readJsonObject(request);
    if (bodyResult.ok === false) {
      sendJsonBodyError(response, request, bodyResult);
      return;
    }
    const body = bodyResult.value;
    try {
      const result = await resolved.creatorTrust.createRevision(resolved.actorId, {
        articleId,
        locale: asString(body.locale),
        title: asString(body.title),
        summary: asString(body.summary),
        workType: asString(body.workType),
        contentJson: asString(body.contentJson) ?? '',
        plainText: asString(body.plainText),
        snapshotReason: asString(body.snapshotReason),
        label: asString(body.label),
      });
      sendJson(response, result.deduplicated ? 200 : 201, { data: result });
    } catch (error) {
      handleTrustError(ctx, error);
    }
  },

  'me.articles.revisions.item': async (ctx: RestRouteContext): Promise<void> => {
    const resolved = await requireReadActorAndCreatorTrust(ctx);
    if (!resolved) return;
    const { response, routeParams } = ctx;
    try {
      const articleId = routeParams.id ?? '';
      const revisionId = routeParams.revisionId ?? '';
      const revision = await resolved.creatorTrust.getRevision(
        resolved.actorId,
        articleId,
        revisionId,
      );
      sendJson(response, 200, { data: { revision } });
    } catch (error) {
      handleTrustError(ctx, error);
    }
  },

  'me.articles.rights': async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, routeParams } = ctx;
    if (request.method === 'GET') {
      const resolved = await requireReadActorAndCreatorTrust(ctx);
      if (!resolved) return;
      const articleId = routeParams.id ?? '';
      if (!articleId || articleId.length > 128) {
        sendBadInput(response, 'Invalid article id.');
        return;
      }
      try {
        const data = await resolved.creatorTrust.getRightsAndAttestations(
          resolved.actorId,
          articleId,
        );
        sendJson(response, 200, { data });
      } catch (error) {
        handleTrustError(ctx, error);
      }
      return;
    }

    const resolved = await requireWriteActorAndCreatorTrust(ctx);
    if (!resolved) return;
    const articleId = routeParams.id ?? '';
    if (!articleId || articleId.length > 128) {
      sendBadInput(response, 'Invalid article id.');
      return;
    }
    const bodyResult = await readJsonObject(request);
    if (bodyResult.ok === false) {
      sendJsonBodyError(response, request, bodyResult);
      return;
    }
    const body = bodyResult.value;
    try {
      const rights = await resolved.creatorTrust.saveRights(resolved.actorId, {
        articleId,
        slug: asString(body.slug),
        originalityKind: asString(body.originalityKind) ?? 'original_first',
        licenseCode: asString(body.licenseCode) ?? 'ALL_RIGHTS_RESERVED',
        allowReprint: Boolean(body.allowReprint),
        allowAiTraining: Boolean(body.allowAiTraining),
        firstPublishedNote: asString(body.firstPublishedNote),
        sourceAttribution: asString(body.sourceAttribution),
        rightsStatement: asString(body.rightsStatement),
      });
      sendJson(response, 200, { data: { rights } });
    } catch (error) {
      handleTrustError(ctx, error);
    }
  },

  'me.articles.attestations': async (ctx: RestRouteContext): Promise<void> => {
    const resolved = await requireWriteActorAndCreatorTrust(ctx);
    if (!resolved) return;
    const { request, response, routeParams } = ctx;
    const bodyResult = await readJsonObject(request);
    if (bodyResult.ok === false) {
      sendJsonBodyError(response, request, bodyResult);
      return;
    }
    const body = bodyResult.value;
    try {
      const attestation = await resolved.creatorTrust.issueAttestation(resolved.actorId, {
        articleId: routeParams.id ?? '',
        authorDisplayName: asString(body.authorDisplayName),
        locale: asString(body.locale),
        title: asString(body.title) ?? '',
        summary: asString(body.summary),
        workType: asString(body.workType),
        plainText: asString(body.plainText) ?? '',
        originalityKind: asString(body.originalityKind),
        licenseCode: asString(body.licenseCode),
        allowAiTraining:
          typeof body.allowAiTraining === 'boolean' ? body.allowAiTraining : undefined,
      });
      sendJson(response, 201, { data: { attestation } });
    } catch (error) {
      handleTrustError(ctx, error);
    }
  },

  'articles.rights': async (ctx: RestRouteContext): Promise<void> => {
    const { response, creatorTrust, routeParams } = ctx;
    if (!creatorTrust) {
      sendUnavailable(response);
      return;
    }
    const slug = decodeSlug(routeParams.slug ?? '');
    if (!slug) {
      sendBadInput(response, 'Invalid article slug.');
      return;
    }
    try {
      const result = await creatorTrust.getPublicRightsBySlug(slug);
      sendJson(response, 200, {
        data: result
          ? {
              declared: true,
              rights: result.rights,
              latestAttestation: result.latestAttestation,
            }
          : {
              declared: false,
              rights: null,
              latestAttestation: null,
            },
      });
    } catch (error) {
      handleTrustError(ctx, error);
    }
  },
});

export const CREATOR_TRUST_ROUTE_IDS: readonly string[] = Object.freeze(
  Object.keys(CREATOR_TRUST_ROUTE_HANDLERS),
);

export async function handleCreatorTrustRoutes(ctx: RestRouteContext): Promise<boolean> {
  if (!ctx.routeId) return false;
  const handler = CREATOR_TRUST_ROUTE_HANDLERS[ctx.routeId];
  if (!handler) return false;
  await handler(ctx);
  return true;
}
