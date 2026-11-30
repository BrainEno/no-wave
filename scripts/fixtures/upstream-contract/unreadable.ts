/**
 * A fixture for the paths the scanner must refuse to model.
 *
 * `suffix` is a value the source never places: it is neither a whole path
 * segment nor a query suffix, so a scanner that guessed would invent a route
 * the API does not serve. The scanner has to say the path cannot be read.
 */

declare function forwardAuthoringRequest(
  request: Request,
  path: string,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  config?: unknown,
): Promise<Response>;

declare const suffix: string;

export async function unreadable(request: Request): Promise<void> {
  await forwardAuthoringRequest(request, `api/v1/articles${suffix}`, "GET");
}

export async function notAnApiPath(request: Request): Promise<void> {
  // The Web's own browser route, not an API path. The scanner leaves it alone.
  await forwardAuthoringRequest(request, "/api/notifications", "GET");
}
