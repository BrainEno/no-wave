import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type {
  ArticleView,
  AuthorView,
} from "../../../../packages/web-ui/src/lib/content.ts";
import type { AuthorFeedSource } from "../../../../packages/web-ui/src/lib/syndication/author-feed.ts";
import { handleAuthorFeedRequest } from "./author-feed-response.server.ts";

const sampleAuthor: AuthorView = {
  username: "zhou-zuoren",
  displayName: "周作人",
  bio: "苦雨斋随笔作者。",
  locale: "zh-CN",
  availableLocales: ["zh-CN"],
};

const sampleArticles: ArticleView[] = [
  {
    slug: "bitter-tea",
    title: "喝茶",
    description: "喝茶当于瓦屋纸窗之下。",
    workType: "other",
    contentBlocks: [
      {
        id: "p1",
        type: "paragraph",
        text: "喝茶当于瓦屋纸窗之下，清泉绿茶，用素雅的陶瓷茶具。",
      },
    ],
    publishedAt: "2026-03-05T08:00:00.000Z",
    author: sampleAuthor,
    categories: ["essay"],
    tags: ["tea"],
    locale: "zh-CN",
    availableLocales: ["zh-CN"],
    likeCount: 3,
  },
];

function stubSource(
  author: AuthorView | null = sampleAuthor,
): () => AuthorFeedSource {
  return () => ({
    async getPublicAuthor() {
      return author;
    },
    async listPublicArticles() {
      return sampleArticles;
    },
  });
}

describe("handleAuthorFeedRequest", () => {
  it("returns 200 Atom XML with ETag and supports 304 Not Modified", async () => {
    const req = new Request(
      "https://nowave.example/authors/zhou-zuoren/feed.atom",
      { method: "GET" },
    );
    const res = await handleAuthorFeedRequest(
      req,
      {
        username: "zhou-zuoren",
        format: "atom",
        locale: "zh-CN",
        siteUrl: "https://nowave.example",
      },
      stubSource(),
    );
    assert.equal(res.status, 200);
    assert.ok(
      res.headers.get("content-type")?.includes("application/atom+xml"),
    );
    const etag = res.headers.get("etag");
    assert.ok(etag);
    const xml = await res.text();
    assert.ok(xml.includes("周作人 · 无浪潮"));
    assert.ok(xml.includes('<title type="text">喝茶</title>'));

    const cachedReq = new Request(
      "https://nowave.example/authors/zhou-zuoren/feed.atom",
      {
        method: "GET",
        headers: { "if-none-match": etag },
      },
    );
    const cachedRes = await handleAuthorFeedRequest(
      cachedReq,
      {
        username: "zhou-zuoren",
        format: "atom",
        locale: "zh-CN",
        siteUrl: "https://nowave.example",
      },
      stubSource(),
    );
    assert.equal(cachedRes.status, 304);
  });

  it("returns 200 RSS XML for xml format and supports HEAD requests", async () => {
    const req = new Request(
      "https://nowave.example/authors/zhou-zuoren/feed.xml",
      { method: "HEAD" },
    );
    const res = await handleAuthorFeedRequest(
      req,
      {
        username: "zhou-zuoren",
        format: "xml",
        locale: "zh-CN",
        siteUrl: "https://nowave.example",
      },
      stubSource(),
    );
    assert.equal(res.status, 200);
    assert.ok(res.headers.get("content-type")?.includes("application/rss+xml"));
    assert.equal(await res.text(), "");
  });

  it("returns 405 for POST, 404 for invalid format or unknown author", async () => {
    const postRes = await handleAuthorFeedRequest(
      new Request("https://nowave.example/authors/zhou-zuoren/feed.atom", {
        method: "POST",
      }),
      {
        username: "zhou-zuoren",
        format: "atom",
        locale: "zh-CN",
        siteUrl: "https://nowave.example",
      },
      stubSource(),
    );
    assert.equal(postRes.status, 405);

    const badFormatRes = await handleAuthorFeedRequest(
      new Request("https://nowave.example/authors/zhou-zuoren/feed.json", {
        method: "GET",
      }),
      {
        username: "zhou-zuoren",
        format: "json",
        locale: "zh-CN",
        siteUrl: "https://nowave.example",
      },
      stubSource(),
    );
    assert.equal(badFormatRes.status, 404);

    const missingAuthorRes = await handleAuthorFeedRequest(
      new Request("https://nowave.example/authors/nobody/feed.atom", {
        method: "GET",
      }),
      {
        username: "nobody",
        format: "atom",
        locale: "zh-CN",
        siteUrl: "https://nowave.example",
      },
      stubSource(null),
    );
    assert.equal(missingAuthorRes.status, 404);
  });
});
