import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { handleAuthorFeedRequest } from "../lib/author-feed-response.server.ts";
import { localeFor } from "../lib/locale.ts";
import { publicContentSource, siteUrl } from "../lib/runtime.ts";

function respond(
  request: Request,
  params: { username?: string; feed?: string },
  url: URL,
) {
  const format =
    params.feed === "feed.atom"
      ? "atom"
      : params.feed === "feed.xml"
        ? "xml"
        : undefined;
  return handleAuthorFeedRequest(
    request,
    {
      username: params.username,
      format,
      locale: localeFor(url),
      siteUrl: siteUrl(),
    },
    () => publicContentSource(request),
  );
}

/** Resource route for per-author Atom/RSS syndication feeds. */
export function loader({ request, params, url }: LoaderFunctionArgs) {
  return respond(request, params, url);
}

export function action({ request, params, url }: ActionFunctionArgs) {
  return respond(request, params, url);
}
