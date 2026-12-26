import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import {
  errorResponse,
  forwardAuthoringRequest,
  isSameOriginRequest,
} from '@no-wave/web-http';
import { apiProxyConfig } from '../lib/runtime.ts';

const SAFE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

function buildDeskPath(url: URL): string | Response {
  const pubId = url.searchParams.get('publicationId');
  if (pubId === null || pubId.trim().length === 0) {
    return 'api/v1/me/submissions/desk';
  }
  const trimmed = pubId.trim();
  if (!SAFE_ID_PATTERN.test(trimmed)) {
    return errorResponse('BAD_USER_INPUT', 'Invalid publicationId.', 400);
  }
  return `api/v1/me/submissions/desk?publicationId=${encodeURIComponent(trimmed)}`;
}

/**
 * `GET /api/authoring/submissions` — authenticated BFF read for Submissions & Blind Review Desk.
 */
export async function loader({ request }: LoaderFunctionArgs) {
  const pathOrErr = buildDeskPath(new URL(request.url));
  if (pathOrErr instanceof Response) return pathOrErr;
  return forwardAuthoringRequest(request, pathOrErr, 'GET', apiProxyConfig());
}

/**
 * `POST /api/authoring/submissions` — authenticated BFF mutations for Submissions Desk.
 *
 * Enforces exact same-origin check and forwards session cookies as Bearer auth.
 */
export async function action({ request }: ActionFunctionArgs) {
  if (request.method.toUpperCase() !== 'POST') {
    return errorResponse('METHOD_NOT_ALLOWED', 'Only POST is supported.', 405);
  }
  if (isSameOriginRequest(request) === false) {
    return errorResponse(
      'FORBIDDEN_ORIGIN',
      'Cross-origin submissions mutations are refused.',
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
  const config = apiProxyConfig();

  if (intent === 'submit_manuscript') {
    return forwardAuthoringRequest(
      request,
      'api/v1/me/submissions',
      'POST',
      config,
      JSON.stringify(payload),
    );
  }

  if (
    intent === 'assign_readers' ||
    intent === 'record_ballot' ||
    intent === 'record_decision' ||
    intent === 'submit_revision' ||
    intent === 'withdraw_submission'
  ) {
    const submissionId = typeof payload.submissionId === 'string' ? payload.submissionId.trim() : '';
    if (!SAFE_ID_PATTERN.test(submissionId)) {
      return errorResponse('BAD_USER_INPUT', 'Invalid submissionId.', 400);
    }
    const encodedId = encodeURIComponent(submissionId);
    const body = JSON.stringify(payload);
    if (intent === 'assign_readers') {
      return forwardAuthoringRequest(request, `api/v1/me/submissions/${encodedId}/assign`, 'POST', config, body);
    }
    if (intent === 'record_ballot') {
      return forwardAuthoringRequest(request, `api/v1/me/submissions/${encodedId}/ballots`, 'POST', config, body);
    }
    if (intent === 'record_decision') {
      return forwardAuthoringRequest(request, `api/v1/me/submissions/${encodedId}/decision`, 'POST', config, body);
    }
    if (intent === 'submit_revision') {
      return forwardAuthoringRequest(request, `api/v1/me/submissions/${encodedId}/revisions`, 'POST', config, body);
    }
    return forwardAuthoringRequest(request, `api/v1/me/submissions/${encodedId}/withdraw`, 'POST', config, body);
  }

  if (intent === 'save_serialization_plan') {
    return forwardAuthoringRequest(
      request,
      'api/v1/me/submissions/serializations',
      'POST',
      config,
      JSON.stringify(payload),
    );
  }

  if (intent === 'delete_serialization_plan') {
    const planId = typeof payload.planId === 'string' ? payload.planId.trim() : '';
    if (!SAFE_ID_PATTERN.test(planId)) {
      return errorResponse('BAD_USER_INPUT', 'Invalid planId.', 400);
    }
    const pubId = typeof payload.publicationId === 'string' ? payload.publicationId.trim() : '';
    const qs =
      pubId && SAFE_ID_PATTERN.test(pubId)
        ? `?publicationId=${encodeURIComponent(pubId)}`
        : '';
    return forwardAuthoringRequest(
      request,
      `api/v1/me/submissions/serializations/${encodeURIComponent(planId)}${qs}`,
      'DELETE',
      config,
    );
  }

  return errorResponse('BAD_USER_INPUT', 'Unsupported submissions desk action intent.', 400);
}
