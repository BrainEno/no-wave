import type { Locale } from "../../../../packages/web-ui/src/lib/content.ts";
import {
  authorFeedPath,
  isValidAuthorFeedUsername,
  loadAuthorFeedData,
  parseAuthorFeedFormat,
  renderAuthorFeed,
  type AuthorFeedSource,
} from "../../../../packages/web-ui/src/lib/syndication/author-feed.ts";
import { feedFailure, respondWithFeed } from "./feed-response.server.ts";

export { matchesResourceEtag as matchesAuthorFeedEtag } from "./resource-etag.server.ts";

type AuthorFeedRequestOptions = {
  username?: string;
  format?: string;
  locale: Locale;
  siteUrl: string;
};

/**
 * `/authors/:username/feed.atom` and `/authors/:username/feed.xml`
 * (and their `/en/...` counterparts).
 *
 * Strictly anonymous read: no session or viewer state leaks into the feed, and
 * unknown authors return a clean 404.
 */
export async function handleAuthorFeedRequest(
  request: Request,
  options: AuthorFeedRequestOptions,
  source: () => AuthorFeedSource,
): Promise<Response> {
  const noun = "Author feed";
  if (request.method !== "GET" && request.method !== "HEAD") {
    return feedFailure(request, 405, noun);
  }
  const format = parseAuthorFeedFormat(options.format);
  const username = options.username;
  if (!isValidAuthorFeedUsername(username) || !format) {
    return feedFailure(request, 404, noun);
  }
  return respondWithFeed(request, {
    noun,
    canonicalPath: authorFeedPath(username, options.locale, format),
    render: async () => {
      const loaded = await loadAuthorFeedData(
        username,
        options.locale,
        source(),
      );
      if (!loaded) return null;
      return renderAuthorFeed({
        author: loaded.author,
        articles: loaded.articles,
        locale: options.locale,
        siteUrl: options.siteUrl,
        format,
      });
    },
  });
}
