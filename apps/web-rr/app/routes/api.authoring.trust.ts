import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import {
  errorResponse,
  forwardAuthoringRequest,
  isSameOriginRequest,
} from '@no-wave/web-http';
import { apiProxyConfig } from '../lib/runtime.ts';

const SAFE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const ALLOWED_LOCALES = new Set(['zh-CN', 'zh-TW', 'en']);

/**
 * `GET /api/authoring/trust` — authenticated BFF read for manuscript revisions
 * and originality/copyright declarations.
 */
export async function loader({ request }: LoaderFunctionArgs) {
  const url = new URL(request.url);
  const kind = url.searchParams.get('kind') ?? '';
  const articleId = (url.searchParams.get('articleId') ?? '').trim();
  if (!SAFE_ID_PATTERN.test(articleId)) {
    return errorResponse('BAD_USER_INPUT', 'Invalid articleId.', 400);
  }
  const encodedId = encodeURIComponent(articleId);
  const config = apiProxyConfig();

  if (kind === 'revisions') {
    const locale = url.searchParams.get('locale') ?? 'zh-CN';
    if (!ALLOWED_LOCALES.has(locale)) {
      return errorResponse('BAD_USER_INPUT', 'Invalid locale.', 400);
    }
    const limit = url.searchParams.get('limit') ?? '30';
    return forwardAuthoringRequest(
      request,
      `api/v1/me/articles/${encodedId}/revisions?locale=${encodeURIComponent(locale)}&limit=${encodeURIComponent(limit)}`,
      'GET',
      config,
    );
  }

  if (kind === 'revision') {
    const revisionId = (url.searchParams.get('revisionId') ?? '').trim();
    if (!SAFE_ID_PATTERN.test(revisionId)) {
      return errorResponse('BAD_USER_INPUT', 'Invalid revisionId.', 400);
    }
    return forwardAuthoringRequest(
      request,
      `api/v1/me/articles/${encodedId}/revisions/${encodeURIComponent(revisionId)}`,
      'GET',
      config,
    );
  }

  if (kind === 'rights') {
    return forwardAuthoringRequest(
      request,
      `api/v1/me/articles/${encodedId}/rights`,
      'GET',
      config,
    );
  }

  return errorResponse('BAD_USER_INPUT', 'Unknown trust query kind.', 400);
}

/**
 * `POST /api/authoring/trust` — authenticated BFF mutations for manuscript
 * revisions, originality/copyright declarations, and SHA-256 authorship attestations.
 */
export async function action({ request }: ActionFunctionArgs) {
  if (request.method.toUpperCase() !== 'POST') {
    return errorResponse('METHOD_NOT_ALLOWED', 'Only POST is supported.', 405);
  }
  if (isSameOriginRequest(request) === false) {
    return errorResponse(
      'FORBIDDEN_ORIGIN',
      'Cross-origin authoring trust mutations are refused.',
      403,
    );
  }

  let payload: Record<string, unknown>;
  try {
    const parsed = (await request.json()) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return errorResponse('BAD_USER_INPUT', 'Request body must be a JSON object.', 400);
    }
    payload = parsed as Record<string, unknown>;
  } catch {
    return errorResponse('BAD_USER_INPUT', 'Invalid JSON payload.', 400);
  }

  const intent = typeof payload.intent === 'string' ? payload.intent : '';
  const articleId = typeof payload.articleId === 'string' ? payload.articleId.trim() : '';
  if (!SAFE_ID_PATTERN.test(articleId)) {
    return errorResponse('BAD_USER_INPUT', 'Invalid articleId.', 400);
  }
  const encodedId = encodeURIComponent(articleId);
  const config = apiProxyConfig();
  const body = JSON.stringify(payload);

  if (intent === 'create_revision') {
    return forwardAuthoringRequest(
      request,
      `api/v1/me/articles/${encodedId}/revisions`,
      'POST',
      config,
      body,
    );
  }

  if (intent === 'save_rights') {
    return forwardAuthoringRequest(
      request,
      `api/v1/me/articles/${encodedId}/rights`,
      'PUT',
      config,
      body,
    );
  }

  if (intent === 'issue_attestation') {
    return forwardAuthoringRequest(
      request,
      `api/v1/me/articles/${encodedId}/attestations`,
      'POST',
      config,
      body,
    );
  }

  return errorResponse('BAD_USER_INPUT', 'Unsupported trust intent.', 400);
}
