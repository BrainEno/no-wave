/**
 * A fixture for the Web/API contract scanner.
 *
 * The file is never executed. The scanner reads it as source and the test
 * compares what it found with the expectation checked in beside it. Every
 * shape the real Web uses appears here once, so a change to the scanner that
 * loses one of them fails here rather than in front of a reader.
 *
 * The helpers below stand in for the Web's own boundary functions. Their
 * signatures are the contract the scanner reads: the path is the second
 * argument, the method the third.
 */

declare function forwardAuthoringRequest(
  request: Request,
  path: string,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  config?: unknown,
): Promise<Response>;

declare function forwardViewerRead(
  request: Request,
  path: string,
  config?: unknown,
): Promise<Response>;

declare function apiUrl(base: string, path: string): string;

export type SampleConfig = { base: string };

/** A slash-bound segment next to a query suffix. */
export function commentsPath(slug: string, locale: string): string {
  return `api/v1/articles/${encodeURIComponent(slug)}/comments?locale=${encodeURIComponent(locale)}`;
}

/** A path built by joining pieces. */
export function feedPath(locale: string, limit: number): string {
  return (
    "api/v1/me/feed?locale=" + encodeURIComponent(locale) + "&limit=" + limit
  );
}

/** A query-only suffix: the value starts at the delimiter, not at a slash. */
export function mediaPath(cursor: string | null): string {
  const suffix = cursor === null ? "" : `?cursor=${encodeURIComponent(cursor)}`;
  return `api/v1/me/media${suffix}`;
}

/** Two paths the source chooses between. */
export function articleListPath(author: string | null): string {
  return author === null
    ? "api/v1/articles"
    : `api/v1/authors/${encodeURIComponent(author)}/articles`;
}

/** A path a helper builds, reached through another helper. */
export function conversationPath(id: string): string {
  return `api/v1/conversations/${encodeURIComponent(id)}`;
}

export function messagesPath(id: string): string {
  return `${conversationPath(id)}/messages`;
}

/** The verb the request carries, chosen from the ones the route accepts. */
export function followMethod(request: Request): "POST" | "DELETE" | null {
  return request.method === "POST"
    ? "POST"
    : request.method === "DELETE"
      ? "DELETE"
      : null;
}

export async function sample(
  request: Request,
  config: SampleConfig,
): Promise<void> {
  await forwardAuthoringRequest(
    request,
    commentsPath("slug", "zh-CN"),
    "GET",
    config,
  );
  await forwardAuthoringRequest(request, feedPath("zh-CN", 20), "GET", config);
  await forwardAuthoringRequest(request, mediaPath(null), "GET", config);
  await forwardAuthoringRequest(request, articleListPath(null), "GET", config);
  await forwardAuthoringRequest(request, messagesPath("id"), "GET", config);
  await forwardAuthoringRequest(
    request,
    apiUrl(config.base, "api/v1/me"),
    "GET",
    config,
  );
  await forwardViewerRead(
    request,
    "api/v1/articles/slug/like?locale=zh-CN",
    config,
  );
  await forwardAuthoringRequest(
    request,
    "api/v1/users/id/follow?locale=zh-CN",
    "POST",
    config,
  );
  await forwardAuthoringRequest(
    request,
    "api/v1/users/id/follow?locale=zh-CN",
    "DELETE",
    config,
  );
}

export async function sampleFollow(
  request: Request,
  config: SampleConfig,
): Promise<void> {
  const method = followMethod(request);
  if (method === null) return;
  await forwardAuthoringRequest(
    request,
    "api/v1/users/id/follow?locale=zh-CN",
    method,
    config,
  );
}

/** A path the source compares against, rather than one it calls. */
export function isFeatured(path: string): boolean {
  return path === "api/v1/featured";
}

/** A pattern that names several routes at once. */
export function isAuthorCollection(path: string): boolean {
  return /^api\/v1\/(?:authors|categories|tags)\/[^/?]+\/articles$/.test(path);
}

/** A fragment: the path continues in the next piece of a concatenation. */
export function articlePrefix(): string {
  return "api/v1/articles/";
}

/** The Web's own URL, not the API's. */
export function bffUrl(): string {
  return "/api/v1/me/notifications";
}
