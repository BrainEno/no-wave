/**
 * A fixture for the calls the Web must not make.
 *
 * The gate's own test proves that the Web's real source has no violation. That
 * alone would also pass if the gate were broken and reported nothing, so this
 * file holds the calls a gate has to reject: a path the API does not serve, a
 * method the route does not accept, and a path whose action is outside the
 * fixed set the API allows.
 *
 * The file is never executed, and nothing in the repository calls it.
 */

declare function forwardAuthoringRequest(
  request: Request,
  path: string,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  config?: unknown,
): Promise<Response>;

/** A path the API does not serve: the comment thread is `/comments`. */
export async function unmatchedPath(request: Request): Promise<void> {
  await forwardAuthoringRequest(
    request,
    "api/v1/articles/slug/commentz",
    "GET",
  );
}

/** A method the route does not accept: `me` is a read. */
export async function wrongMethod(request: Request): Promise<void> {
  await forwardAuthoringRequest(request, "api/v1/me", "POST");
}

/** An action outside the fixed set the auth route allows. */
export async function unknownAuthAction(request: Request): Promise<void> {
  await forwardAuthoringRequest(request, "api/v1/auth/register-all", "POST");
}

/**
 * A wrapper that carries a path onward.
 *
 * The operation was chosen by whoever called this, so the path belongs to that
 * call and not to this wrapper. The gate must not report the wrapper as an
 * unmatched path of its own.
 */
export async function wrapper(
  request: Request,
  path: string,
): Promise<void> {
  await forwardAuthoringRequest(request, path, "GET");
}

/**
 * A path the source compares against, but the API does not serve it.
 *
 * The comparison is not a request, so the call pass never sees it. The gate
 * has to read it anyway: a renamed route would leave this branch matching
 * nothing, and nothing else would say so.
 */
export function isArchivedList(path: string): boolean {
  return path === "api/v1/me/articles/archived";
}
