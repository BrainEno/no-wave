import assert from "node:assert/strict";
import test from "node:test";
import { buildEpubFilename, buildEpubPackage, escapeXml } from "./epub-builder.ts";
import { buildPrintMonographHtml } from "./print-monograph.ts";
import { parseZipStoreArchive } from "./zip-store.ts";
import type { LiteraryIssueDraft } from "./issue-curation.ts";
import { getPublishingStudioCopy } from "./publishing-copy.ts";

function makeIssue(): LiteraryIssueDraft {
  return {
    id: "issue-epub-1",
    slug: "autumn-issue",
    title: "Autumn Letters & <Essays>",
    subtitle: "Notes on Form & Memory",
    volumeNumber: 2,
    issueNumber: 4,
    publicationDate: "2026-10-15",
    locale: "en",
    publisherName: "No Wave Press",
    siteOrigin: "https://nowave.example",
    issn: "2049-3630",
    editorialNote: "An autumn gathering of essays and poems.\n\nSecond paragraph.",
    colophonNote: "Set in Instrument Serif and Noto Serif SC.",
    editors: [{ username: "ed", displayName: "E. Lin", role: "editor" }],
    entries: [
      {
        id: "ch1",
        slug: "glass-archive",
        title: "The Glass Archive <Draft>",
        standfirst: "On preservation & decay.",
        locale: "en",
        section: "essay",
        contributors: [{ username: "mira", displayName: "Mira Chen", role: "author" }],
        wordCount: 950,
        epigraph: {
          quote: "Every library is a delayed fire.",
          attribution: "Anonymous",
        },
        paragraphs: [
          "Paragraph with <script>alert(1)</script> & ampersands.",
          "Second paragraph with clean prose.",
        ],
        footnotes: [{ id: "1", text: "See archival ledger, 1984." }],
      },
      {
        id: "ch2",
        slug: "rain-over-pier",
        title: "Rain Over Pier 4",
        locale: "en",
        section: "poetry",
        contributors: [{ username: "leo", displayName: "Leo Tan", role: "author" }],
        wordCount: 180,
        paragraphs: ["Salt on the iron rail\nlanterns half-asleep"],
      },
    ],
  };
}

test("buildEpubPackage generates spec-conformant EPUB 3.3 OCF archive with escaped XML", () => {
  const issue = makeIssue();
  const built = buildEpubPackage(issue);

  assert.equal(built.filename, "nowave-v2-n4-autumn-issue.epub");
  assert.equal(built.identifier, "urn:issn:2049-3630:v2:n4");

  const entries = parseZipStoreArchive(built.archiveBytes);
  // EPUB OCF 3.3 §3.3: mimetype MUST be first entry, uncompressed, offset 0, extraLen 0
  assert.equal(entries[0]!.path, "mimetype");
  assert.equal(entries[0]!.localHeaderOffset, 0);
  assert.equal(entries[0]!.compressionMethod, 0);
  assert.equal(entries[0]!.extraFieldLength, 0);
  assert.equal(new TextDecoder().decode(entries[0]!.data), "application/epub+zip");

  const byPath = new Map(
    entries.map((e) => [e.path, new TextDecoder().decode(e.data)]),
  );
  assert.ok(byPath.has("META-INF/container.xml"));
  assert.ok(byPath.has("OEBPS/content.opf"));
  assert.ok(byPath.has("OEBPS/nav.xhtml"));
  assert.ok(byPath.has("OEBPS/toc.ncx"));
  assert.ok(byPath.has("OEBPS/styles/editorial.css"));
  assert.ok(byPath.has("OEBPS/cover.xhtml"));
  assert.ok(byPath.has("OEBPS/preface.xhtml"));
  assert.ok(byPath.has("OEBPS/ch-001.xhtml"));
  assert.ok(byPath.has("OEBPS/ch-002.xhtml"));
  assert.ok(byPath.has("OEBPS/colophon.xhtml"));

  const ch1 = byPath.get("OEBPS/ch-001.xhtml")!;
  assert.ok(!ch1.includes("<script>"));
  assert.ok(ch1.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(ch1.includes("See archival ledger, 1984."));

  const ch2 = byPath.get("OEBPS/ch-002.xhtml")!;
  assert.ok(ch2.includes('class="poetry"'));

  const opf = byPath.get("OEBPS/content.opf")!;
  assert.ok(opf.includes('version="3.0"'));
  assert.ok(opf.includes("Autumn Letters &amp; &lt;Essays&gt;"));
  assert.ok(opf.includes('properties="nav"'));
});

test("buildEpubPackage rejects empty issues and buildEpubFilename strips unsafe dots", () => {
  const empty = { ...makeIssue(), entries: [] };
  assert.throws(() => buildEpubPackage(empty), /empty issue/);

  const weirdSlug = { ...makeIssue(), slug: "...///Weird Issue..." };
  const name = buildEpubFilename(weirdSlug);
  assert.equal(name, "nowave-v2-n4-weird-issue.epub");
  assert.equal(escapeXml("a\x00b<c>"), "ab&lt;c&gt;");
});

test("buildPrintMonographHtml renders paged-media CSS, escaped body, and page estimate", () => {
  const issue = makeIssue();
  const result = buildPrintMonographHtml(issue, {
    pageSize: "trade-6x9",
    includeTableOfContents: true,
    includeColophon: true,
    includeDropCaps: true,
  });

  assert.equal(result.filename, "nowave-monograph-v2-n4-autumn-issue.html");
  assert.ok(result.estimatedPages >= 5);
  assert.ok(result.html.includes("@page { size: 6in 9in;"));
  assert.ok(!result.html.includes("<script>"));
  assert.ok(result.html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(result.html.includes("Table of Contents"));
  assert.ok(result.html.includes("Colophon"));
});

test("publishing studio English copy contains zero Han characters", () => {
  const enCopy = getPublishingStudioCopy("en");
  const allStrings = JSON.stringify(enCopy);
  assert.equal(/[\u4e00-\u9fff]/.test(allStrings), false);
});
