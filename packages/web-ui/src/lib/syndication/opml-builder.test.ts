import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildAuthorOpmlEntry,
  buildAuthorOpmlFilename,
  buildOpmlDocument,
  buildSiteOpmlEntry,
  parseOpmlDocument,
  type OpmlOutlineEntry,
} from "./opml-builder.ts";

describe("opml-builder", () => {
  it("builds valid author and site OPML outline entries", () => {
    const authorEntry = buildAuthorOpmlEntry(
      {
        username: "eileen-chang",
        displayName: "张爱玲",
        bio: "都市传奇与散文。",
      },
      "zh-CN",
      "https://nowave.example",
      "atom",
    );
    assert.deepEqual(authorEntry, {
      title: "张爱玲 · 无浪潮",
      xmlUrl: "https://nowave.example/authors/eileen-chang/feed.atom",
      htmlUrl: "https://nowave.example/authors/eileen-chang",
      category: "作者订阅",
      description: "都市传奇与散文。",
      type: "rss",
    });

    const siteEntry = buildSiteOpmlEntry("en", "https://nowave.example", "rss");
    assert.equal(
      siteEntry.xmlUrl,
      "https://nowave.example/en/articles/feed.xml",
    );
    assert.equal(siteEntry.htmlUrl, "https://nowave.example/en/articles");
    assert.equal(siteEntry.category, "Publication");
  });

  it("rejects non-HTTP site origins when building entries", () => {
    assert.throws(
      () =>
        buildAuthorOpmlEntry(
          { username: "test", displayName: "Test", bio: "" },
          "en",
          "javascript:alert(1)",
        ),
      /Invalid site URL/,
    );
    assert.throws(
      () => buildSiteOpmlEntry("zh-CN", "ftp://files.example"),
      /Invalid site URL/,
    );
  });

  it("serializes flat and grouped OPML 2.0 documents and round-trips cleanly", () => {
    const entries: OpmlOutlineEntry[] = [
      buildAuthorOpmlEntry(
        {
          username: "writer-a",
          displayName: "A & B <Literary>",
          bio: 'Quotes "here" & notes',
        },
        "en",
        "https://nowave.example",
        "atom",
      ),
      buildSiteOpmlEntry("en", "https://nowave.example", "atom"),
    ];

    const groupedXml = buildOpmlDocument({
      title: "No Wave Reader Bundle",
      ownerName: "Beckett",
      dateCreated: "2026-04-01T12:00:00.000Z",
      entries,
      groupByCategory: true,
    });

    assert.ok(groupedXml.includes('<?xml version="1.0" encoding="UTF-8"?>'));
    assert.ok(groupedXml.includes('<opml version="2.0">'));
    assert.ok(groupedXml.includes("<ownerName>Beckett</ownerName>"));
    assert.ok(groupedXml.includes("A &amp; B &lt;Literary&gt;"));
    assert.ok(groupedXml.includes("Quotes &quot;here&quot; &amp; notes"));

    const parsed = parseOpmlDocument(groupedXml);
    assert.equal(parsed.title, "No Wave Reader Bundle");
    assert.equal(parsed.dateCreated, "Wed, 01 Apr 2026 12:00:00 GMT");
    assert.equal(parsed.entries.length, 2);
    assert.equal(parsed.entries[0]?.title, "A & B <Literary> — No Wave");
    assert.equal(parsed.entries[0]?.category, "Authors");
    assert.equal(parsed.entries[0]?.description, 'Quotes "here" & notes');
    assert.equal(parsed.entries[1]?.category, "Publication");
  });

  it("deduplicates entries by normalized xmlUrl and filters unsafe protocols", () => {
    const xml = buildOpmlDocument({
      title: "Sanitized Feeds",
      entries: [
        {
          title: "Valid Feed",
          xmlUrl: "https://nowave.example/authors/a/feed.atom",
          htmlUrl: "https://nowave.example/authors/a",
          type: "rss",
        },
        {
          title: "Duplicate Case Feed",
          xmlUrl: "HTTPS://NOWAVE.EXAMPLE/authors/a/feed.atom",
          htmlUrl: "https://nowave.example/authors/a",
          type: "rss",
        },
        {
          title: "XSS Feed",
          xmlUrl: "javascript:alert(1)",
          htmlUrl: "https://nowave.example/authors/b",
          type: "rss",
        },
        {
          title: "Credential Feed",
          xmlUrl: "https://user:pass@nowave.example/feed.atom",
          htmlUrl: "https://nowave.example/authors/c",
          type: "rss",
        },
      ],
    });

    const parsed = parseOpmlDocument(xml);
    assert.equal(parsed.entries.length, 1);
    assert.equal(parsed.entries[0]?.title, "Valid Feed");
  });

  it("sanitizes OPML download filenames", () => {
    assert.equal(
      buildAuthorOpmlFilename("Lu_Xun.01"),
      "nowave-lu_xun.01-feeds.opml",
    );
    assert.equal(
      buildAuthorOpmlFilename("  /weird name!  "),
      "nowave-weird-name-feeds.opml",
    );
    assert.equal(buildAuthorOpmlFilename("..."), "nowave-author-feeds.opml");
    assert.equal(buildAuthorOpmlFilename("!!!"), "nowave-author-feeds.opml");
  });

  it("parses external OPML variations (single quotes, optional htmlUrl, nested categories) and rejects XXE/unsafe URLs", () => {
    const externalOpml = `<?xml version="1.0" encoding="UTF-8"?>
<opml version="2.0">
  <head><title>External Reader</title></head>
  <body>
    <outline text='Literature'>
      <outline text='Poetry'>
        <outline type='rss' text='Single Quoted' xmlUrl='https://nowave.example/authors/poet/feed.atom' />
      </outline>
      <outline type="rss" text="Parent Folder Feed" xmlUrl="https://nowave.example/authors/essay/feed.xml" htmlUrl="https://nowave.example/authors/essay" />
      <outline type="rss" text="Duplicate Feed" xmlUrl="HTTPS://NOWAVE.EXAMPLE/authors/essay/feed.xml" htmlUrl="https://nowave.example/authors/essay" />
      <outline type="rss" text="Bad HTML URL" xmlUrl="https://nowave.example/authors/x/feed.xml" htmlUrl="javascript:alert(1)" />
      <outline type="rss" text="Protocol Relative" xmlUrl="//evil.example/feed.xml" />
      <outline type="rss" text="Backslash Host" xmlUrl="https://evil.example\\@nowave.example/feed.xml" />
    </outline>
  </body>
</opml>`;

    const parsed = parseOpmlDocument(externalOpml);
    assert.equal(parsed.entries.length, 2);
    assert.equal(parsed.entries[0]?.title, "Single Quoted");
    assert.equal(parsed.entries[0]?.category, "Poetry");
    assert.equal(parsed.entries[0]?.htmlUrl, "https://nowave.example");
    assert.equal(parsed.entries[1]?.title, "Parent Folder Feed");
    assert.equal(parsed.entries[1]?.category, "Literature");

    // Reject DOCTYPE / ENTITY (XXE) and oversized documents
    const xxeOpml = `<?xml version="1.0"?>
<!DOCTYPE opml [ <!ENTITY xxe SYSTEM "file:///etc/passwd"> ]>
<opml version="2.0"><body><outline xmlUrl="https://nowave.example/feed.xml" /></body></opml>`;
    assert.deepEqual(parseOpmlDocument(xxeOpml).entries, []);
    assert.deepEqual(parseOpmlDocument("x".repeat(600_000)).entries, []);
  });
});
