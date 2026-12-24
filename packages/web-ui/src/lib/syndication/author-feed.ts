import {
  authorPath,
  getMessages,
  type ArticleView,
  type AuthorView,
  type Locale,
} from "../content.ts";
import type { PublicContentSource } from "../api-content.ts";
import {
  feedButtonLabel,
  feedFileName,
  feedMimeTypes,
  parseFeedFormat,
  renderArticleFeed,
  type FeedFormat,
} from "../article-feed.ts";

/**
 * Per-author Atom 1.0 and RSS 2.0 syndication feeds.
 *
 * Lives under `/authors/:username/feed.atom` and `/authors/:username/feed.xml`
 * (plus `/en/authors/:username/feed.atom` and `/en/authors/:username/feed.xml`).
 * Shares `renderArticleFeed` with the site-wide and tag feeds so every public
 * feed enforces the same XML escaping, locale purity, and bounded window.
 */
export const AUTHOR_FEED_LIMIT = 20;

/** Conservative username gate matching author route identifiers before hitting the API. */
const AUTHOR_USERNAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function isValidAuthorFeedUsername(value: unknown): value is string {
  return typeof value === "string" && AUTHOR_USERNAME_PATTERN.test(value);
}

export function parseAuthorFeedFormat(value: unknown): FeedFormat | null {
  return parseFeedFormat(value);
}

export function authorFeedPath(
  username: string,
  locale: Locale,
  format: FeedFormat,
): string {
  return `${authorPath(username, locale)}/${feedFileName(format)}`;
}

export type AuthorFeedLinkDescriptor = {
  format: FeedFormat;
  href: string;
  type: string;
  title: string;
  label: string;
};

export function authorFeedLinks(
  author: Pick<AuthorView, "username" | "displayName">,
  locale: Locale,
): AuthorFeedLinkDescriptor[] {
  const name = author.displayName.trim() || author.username;
  return (["atom", "rss"] as const).map((format) => ({
    format,
    href: authorFeedPath(author.username, locale, format),
    type: feedMimeTypes[format],
    title:
      locale === "en"
        ? `${name} — No Wave (${format === "atom" ? "Atom" : "RSS"})`
        : `${name} · 无浪潮（${format === "atom" ? "Atom" : "RSS"}）`,
    label: feedButtonLabel(locale, format),
  }));
}

export type AuthorFeedInput = {
  author: AuthorView;
  articles: readonly ArticleView[];
  locale: Locale;
  siteUrl: string;
  format: FeedFormat;
};

export function renderAuthorFeed({
  author,
  articles,
  locale,
  siteUrl,
  format,
}: AuthorFeedInput) {
  const labels = getMessages(locale).workTypeLabels;
  const displayName = author.displayName.trim() || author.username;
  const bio = author.bio.trim();
  const subtitle = bio
    ? bio
    : locale === "en"
      ? `Published works by ${displayName} on No Wave.`
      : `${displayName} 在无浪潮发表的作品。`;

  const authorKey = author.username.trim().toLowerCase();
  const scopedArticles = articles.filter(
    (article) =>
      article.locale === locale &&
      article.author.username.trim().toLowerCase() === authorKey,
  );

  return renderArticleFeed({
    articles: scopedArticles,
    locale,
    siteUrl,
    format,
    limit: AUTHOR_FEED_LIMIT,
    title:
      locale === "en" ? `${displayName} — No Wave` : `${displayName} · 无浪潮`,
    subtitle,
    alternatePath: authorPath(author.username, locale),
    selfPath: authorFeedPath(author.username, locale, format),
    category: (article) => labels[article.workType],
  });
}

export type AuthorFeedSource = Pick<
  PublicContentSource,
  "getPublicAuthor" | "listPublicArticles"
>;

export type LoadedAuthorFeed = {
  author: AuthorView;
  articles: ArticleView[];
};

/**
 * Bounded anonymous read for an author's public feed.
 * Returns `null` when the author does not exist so the route responds with 404.
 */
export async function loadAuthorFeedData(
  username: string,
  locale: Locale,
  source: AuthorFeedSource,
): Promise<LoadedAuthorFeed | null> {
  if (!isValidAuthorFeedUsername(username)) return null;
  const author = await source.getPublicAuthor(username, locale);
  if (!author) return null;
  const articles = await source.listPublicArticles({
    locale,
    authorUsername: author.username,
    sort: "latest",
    limit: AUTHOR_FEED_LIMIT,
  });
  return { author, articles };
}

export function buildAbsoluteFeedUrl(
  relativePath: string,
  origin: string,
): string {
  if (
    !relativePath.startsWith("/") ||
    relativePath.startsWith("//") ||
    /[\\\u0000-\u001f\u007f]/.test(relativePath)
  ) {
    return "";
  }
  try {
    const parsedOrigin = new URL(origin);
    if (
      (parsedOrigin.protocol !== "http:" &&
        parsedOrigin.protocol !== "https:") ||
      !parsedOrigin.hostname ||
      parsedOrigin.username ||
      parsedOrigin.password
    ) {
      return relativePath;
    }
    const resolved = new URL(relativePath, parsedOrigin.origin);
    if (resolved.origin !== parsedOrigin.origin) {
      return "";
    }
    return resolved.toString();
  } catch {
    return relativePath;
  }
}
