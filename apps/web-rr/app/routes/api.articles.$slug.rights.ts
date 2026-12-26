import type { LoaderFunctionArgs } from 'react-router';
import { apiUrl, errorResponse } from '@no-wave/web-http';
import { apiProxyConfig } from '../lib/runtime.ts';

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * `GET /api/articles/:slug/rights` — public read proxy for published article
 * originality declaration, copyright license, and latest authorship attestation.
 */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const slug = (params.slug ?? '').trim();
  if (!SLUG_PATTERN.test(slug) || slug.length > 180) {
    return errorResponse('BAD_USER_INPUT', 'Invalid article slug.', 400);
  }
  const config = apiProxyConfig();
  if (!config.apiBaseUrl) {
    return errorResponse('UPSTREAM_UNAVAILABLE', 'API endpoint is not configured.', 503);
  }
  const target = apiUrl(
    config.apiBaseUrl,
    `api/v1/articles/${encodeURIComponent(slug)}/rights`,
  );
  try {
    const upstream = await fetch(target, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: request.signal,
    });
    const body = await upstream.text();
    return new Response(body, {
      status: upstream.status,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'public, max-age=60',
      },
    });
  } catch {
    return errorResponse('UPSTREAM_UNAVAILABLE', 'Rights service temporarily unavailable.', 503);
  }
}
