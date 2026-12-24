import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ArticleView, AuthorView } from "../content.ts";
import {
  AUTHOR_FEED_LIMIT,
  authorFeedLinks,
  authorFeedPath,
  buildAbsoluteFeedUrl,
  isValidAuthorFeedUsername,
  loadAuthorFeedData,
  parseAuthorFeedFormat,
  renderAuthorFeed,
  type AuthorFeedSource,
} from "./author-feed.ts";

const sampleAuthor: AuthorView = {
  username: "lu-xun",
  displayName: "鲁迅",
  bio: "现代文学与杂文作者。",
  locale: "zh-CN",
  availableLocales: ["zh-CN", "en"],
};

const sampleArticles: ArticleView[] = [
  {
    slug: "wild-grass",
    title: "野草",
    description: "散文诗集选篇。",
    workType: "poetry",
    contentBlocks: [
      { id: "b1", type: "paragraph", text: "当我沉默着的时候，我觉得充实。" },
    ],
    publishedAt: "2026-03-10T08:00:00.000Z",
    author: sampleAuthor,
    categories: ["poetry"],
    tags: ["prose-poem"],
    locale: "zh-CN",
    availableLocales: ["zh-CN"],
    likeCount: 12,
  },
  {
    slug: "morning-blossoms",
    title: "朝花夕拾",
    description: "回忆性散文集。",
    workType: "other",
    contentBlocks: [{ id: "b2", type: "paragraph", text: "旧事重提。" }],
    publishedAt: "2026-03-01T08:00:00.000Z",
    author: sampleAuthor,
    categories: ["essay"],
    tags: ["memoir"],
    locale: "zh-CN",
    availableLocales: ["zh-CN"],
    likeCount: 5,
  },
];

describe("author-feed", () => {
  it("validates author usernames strictly", () => {
    assert.equal(isValidAuthorFeedUsername("lu-xun"), true);
    assert.equal(isValidAuthorFeedUsername("author_01.pen"), true);
    assert.equal(isValidAuthorFeedUsername(""), false);
    assert.equal(isValidAuthorFeedUsername("../etc"), false);
    assert.equal(isValidAuthorFeedUsername("bad/slash"), false);
    assert.equal(isValidAuthorFeedUsername("a".repeat(65)), false);
    assert.equal(isValidAuthorFeedUsername(null), false);
  });

  it("parses feed formats and constructs localized feed paths", () => {
    assert.equal(parseAuthorFeedFormat("atom"), "atom");
    assert.equal(parseAuthorFeedFormat("xml"), "rss");
    assert.equal(parseAuthorFeedFormat("json"), null);

    assert.equal(
      authorFeedPath("lu-xun", "zh-CN", "atom"),
      "/authors/lu-xun/feed.atom",
    );
    assert.equal(
      authorFeedPath("lu-xun", "zh-CN", "rss"),
      "/authors/lu-xun/feed.xml",
    );
    assert.equal(
      authorFeedPath("lu-xun", "en", "atom"),
      "/en/authors/lu-xun/feed.atom",
    );
    assert.equal(
      authorFeedPath("lu-xun", "en", "rss"),
      "/en/authors/lu-xun/feed.xml",
    );
  });

  it("builds localized autodiscovery link descriptors", () => {
    const zhLinks = authorFeedLinks(sampleAuthor, "zh-CN");
    assert.equal(zhLinks.length, 2);
    assert.equal(zhLinks[0]?.format, "atom");
    assert.equal(zhLinks[0]?.href, "/authors/lu-xun/feed.atom");
    assert.equal(zhLinks[0]?.type, "application/atom+xml");
    assert.ok(zhLinks[0]?.title.includes("鲁迅"));
    assert.equal(zhLinks[1]?.format, "rss");
    assert.equal(zhLinks[1]?.href, "/authors/lu-xun/feed.xml");
    assert.equal(zhLinks[1]?.type, "application/rss+xml");

    const enLinks = authorFeedLinks(
      { username: "beckett", displayName: "Samuel Beckett" },
      "en",
    );
    assert.equal(enLinks[0]?.href, "/en/authors/beckett/feed.atom");
    assert.ok(enLinks[0]?.title.includes("Samuel Beckett"));
  });

  it("renders valid Atom 1.0 and RSS 2.0 XML documents for an author", () => {
    const atom = renderAuthorFeed({
      author: sampleAuthor,
      articles: sampleArticles,
      locale: "zh-CN",
      siteUrl: "https://nowave.example",
      format: "atom",
    });
    assert.ok(atom.contentType.includes("application/atom+xml"));
    assert.ok(atom.body.includes('<feed xmlns="http://www.w3.org/2005/Atom"'));
    assert.ok(atom.body.includes("鲁迅 · 无浪潮"));
    assert.ok(atom.body.includes("现代文学与杂文作者。"));

    const atomHrefs = Array.from(
      atom.body.matchAll(/<link\b[^>]*\bhref="([^"]+)"/g),
      (match) => new URL(match[1]!),
    );
    assert.ok(
      atomHrefs.some(
        (url) =>
          url.origin === "https://nowave.example" &&
          url.pathname === "/authors/lu-xun/feed.atom",
      ),
    );
    assert.ok(
      atomHrefs.some(
        (url) =>
          url.origin === "https://nowave.example" &&
          url.pathname === "/articles/wild-grass",
      ),
    );

    const rss = renderAuthorFeed({
      author: sampleAuthor,
      articles: sampleArticles,
      locale: "zh-CN",
      siteUrl: "https://nowave.example",
      format: "rss",
    });
    assert.ok(rss.contentType.includes("application/rss+xml"));
    assert.ok(rss.body.includes('<rss version="2.0"'));
    assert.ok(rss.body.includes("<title>野草</title>"));
    const rssSelfMatch = /<atom:link\b[^>]*\bhref="([^"]+)"/.exec(rss.body);
    assert.ok(rssSelfMatch?.[1]);
    const rssSelfUrl = new URL(rssSelfMatch[1]);
    assert.equal(rssSelfUrl.origin, "https://nowave.example");
    assert.equal(rssSelfUrl.pathname, "/authors/lu-xun/feed.xml");
  });

  it("defensively filters out cross-locale or other-author articles when rendering", () => {
    const otherAuthor: AuthorView = {
      ...sampleAuthor,
      username: "other-writer",
      displayName: "其他作者",
    };
    const atom = renderAuthorFeed({
      author: sampleAuthor,
      articles: [
        sampleArticles[0]!,
        {
          ...sampleArticles[1]!,
          slug: "english-edition",
          title: "English Edition",
          locale: "en",
        },
        {
          ...sampleArticles[1]!,
          slug: "foreign-author-work",
          title: "他者作品",
          author: otherAuthor,
        },
      ],
      locale: "zh-CN",
      siteUrl: "https://nowave.example",
      format: "atom",
    });
    assert.ok(atom.body.includes('<title type="text">野草</title>'));
    assert.equal(atom.body.includes("English Edition"), false);
    assert.equal(atom.body.includes("他者作品"), false);
  });

  it("falls back to default localized subtitle when author bio is empty", () => {
    const noBioAuthor: AuthorView = {
      ...sampleAuthor,
      bio: "   ",
      locale: "en",
    };
    const atom = renderAuthorFeed({
      author: noBioAuthor,
      articles: [],
      locale: "en",
      siteUrl: "https://nowave.example",
      format: "atom",
    });
    assert.ok(atom.body.includes("Published works by 鲁迅 on No Wave."));
  });

  it("loads author feed data with bounded limit and returns null for unknown authors", async () => {
    const calls: unknown[] = [];
    const source: AuthorFeedSource = {
      async getPublicAuthor(username, locale) {
        calls.push({ getPublicAuthor: { username, locale } });
        return username === "lu-xun" ? sampleAuthor : null;
      },
      async listPublicArticles(options) {
        calls.push({ listPublicArticles: options });
        return sampleArticles;
      },
    };

    const found = await loadAuthorFeedData("lu-xun", "zh-CN", source);
    assert.equal(found?.author.username, "lu-xun");
    assert.equal(found?.articles.length, 2);
    assert.deepEqual(calls[1], {
      listPublicArticles: {
        locale: "zh-CN",
        authorUsername: "lu-xun",
        sort: "latest",
        limit: AUTHOR_FEED_LIMIT,
      },
    });

    assert.equal(await loadAuthorFeedData("nobody", "zh-CN", source), null);
    assert.equal(await loadAuthorFeedData("../bad", "zh-CN", source), null);
  });

  it("builds safe absolute URLs and rejects unsafe relative paths or non-HTTP origins", () => {
    assert.equal(
      buildAbsoluteFeedUrl(
        "/authors/lu-xun/feed.atom",
        "https://nowave.example/authors/lu-xun",
      ),
      "https://nowave.example/authors/lu-xun/feed.atom",
    );
    assert.equal(
      buildAbsoluteFeedUrl("/authors/lu-xun/feed.atom", "javascript:alert(1)"),
      "/authors/lu-xun/feed.atom",
    );
    assert.equal(
      buildAbsoluteFeedUrl(
        "/authors/lu-xun/feed.atom",
        "https://user:pass@nowave.example",
      ),
      "/authors/lu-xun/feed.atom",
    );
    assert.equal(
      buildAbsoluteFeedUrl("/authors/lu-xun/feed.atom", "not-a-url"),
      "/authors/lu-xun/feed.atom",
    );
    // Reject protocol-relative, absolute-URL, backslash, and control-char path injection
    assert.equal(
      buildAbsoluteFeedUrl(
        "//evil.example/feed.atom",
        "https://nowave.example",
      ),
      "",
    );
    assert.equal(
      buildAbsoluteFeedUrl(
        "https://evil.example/feed.atom",
        "https://nowave.example",
      ),
      "",
    );
    assert.equal(
      buildAbsoluteFeedUrl(
        "/\\evil.example/feed.atom",
        "https://nowave.example",
      ),
      "",
    );
    assert.equal(
      buildAbsoluteFeedUrl(
        "/authors/lu-xun\n/feed.atom",
        "https://nowave.example",
      ),
      "",
    );
  });
});
