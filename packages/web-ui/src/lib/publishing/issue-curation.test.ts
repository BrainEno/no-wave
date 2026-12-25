import assert from "node:assert/strict";
import test from "node:test";
import {
  auditLiteraryIssue,
  buildContributorIndex,
  buildIssueJsonLd,
  estimateEntryReadingMinutes,
  exportIssueBibTeX,
  exportIssueColophonMarkdown,
  groupIssueSections,
  reorderIssueEntries,
  validateIsbn,
  validateIssn,
  type LiteraryIssueDraft,
} from "./issue-curation.ts";

function makeSampleIssue(
  overrides: Partial<LiteraryIssueDraft> = {},
): LiteraryIssueDraft {
  return {
    id: "issue-2026-01",
    slug: "winter-2026-monograph",
    title: "无浪潮 · 冬日专号",
    subtitle: "论慢速阅读与纸面记忆",
    volumeNumber: 3,
    issueNumber: 1,
    publicationDate: "2026-12-20",
    locale: "zh-CN",
    publisherName: "无浪潮文学社",
    siteOrigin: "https://nowave.example",
    issn: "2049-3630",
    isbn: "978-0-306-40615-7",
    license: "CC BY-NC-ND 4.0",
    editorialNote:
      "这一期我们把目光重新放回纸页的留白与长篇叙事的呼吸节律之上。",
    colophonNote: "本辑刊由无浪潮编辑部以开放标准排版。",
    editors: [
      {
        username: "editor_lin",
        displayName: "林编辑",
        role: "editor",
        bio: "无浪潮主编",
      },
    ],
    entries: [
      {
        id: "e1",
        workId: "w1",
        slug: "slow-reading-manifesto",
        title: "慢速阅读宣言",
        locale: "zh-CN",
        section: "essay",
        contributors: [
          { username: "shen", displayName: "沈岸", role: "author" },
        ],
        wordCount: 1680,
        paragraphs: ["第一段正文。", "第二段正文。"],
      },
      {
        id: "e2",
        workId: "w1",
        slug: "slow-reading-manifesto",
        title: "A Manifesto for Slow Reading",
        locale: "en",
        section: "translation",
        contributors: [
          { username: "shen", displayName: "Shen An", role: "author" },
          { username: "claire", displayName: "Claire Wu", role: "translator" },
        ],
        wordCount: 660,
        paragraphs: ["First translated paragraph.", "Second translated paragraph."],
      },
      {
        id: "e3",
        workId: "w2",
        slug: "harbor-nocturne",
        title: "港口夜曲",
        locale: "zh-CN",
        section: "poetry",
        contributors: [
          { username: "yu", displayName: "余舟", role: "author" },
        ],
        wordCount: 420,
        paragraphs: ["灯塔在雾里停顿\n潮水把日期折叠"],
      },
    ],
    ...overrides,
  };
}

test("validateIsbn verifies valid ISBN-10, ISBN-13, and rejects bad check digits", () => {
  assert.equal(validateIsbn("0-306-40615-2").valid, true);
  assert.equal(validateIsbn("0-306-40615-2").kind, "isbn-10");
  assert.equal(validateIsbn("0-8044-2957-X").valid, true);
  assert.equal(validateIsbn("978-0-306-40615-7").valid, true);
  assert.equal(validateIsbn("978-0-306-40615-7").kind, "isbn-13");

  assert.equal(validateIsbn("978-0-306-40615-8").valid, false);
  assert.equal(validateIsbn("0-306-40615-9").valid, false);
  assert.equal(validateIsbn("12345").valid, false);
});

test("validateIssn verifies valid ISSNs including X check digit and rejects invalid ones", () => {
  const ok1 = validateIssn("2049-3630");
  assert.equal(ok1.valid, true);
  assert.equal(ok1.normalized, "2049-3630");

  const ok2 = validateIssn("03178471");
  assert.equal(ok2.valid, true);
  assert.equal(ok2.normalized, "0317-8471");

  const okX = validateIssn("2434-561X");
  assert.equal(okX.valid, true);

  assert.equal(validateIssn("2049-3631").valid, false);
  assert.equal(validateIssn("bad-issn").valid, false);
});

test("auditLiteraryIssue computes readiness, bilingual parity, sections, and catches errors", () => {
  const issue = makeSampleIssue();
  const report = auditLiteraryIssue(issue);
  assert.equal(report.readyToPublish, true);
  assert.equal(report.readinessScore, 100);
  assert.equal(report.entryCount, 3);
  assert.equal(report.bilingualCoverage.zhCount, 2);
  assert.equal(report.bilingualCoverage.enCount, 1);
  assert.equal(report.bilingualCoverage.pairedWorkCount, 1);
  assert.equal(report.sections.length, 3);

  const broken = makeSampleIssue({
    volumeNumber: 0,
    publicationDate: "2026-99-99",
    isbn: "978-0-306-40615-9",
    issn: "2049-3639",
    editorialNote: "短",
    entries: [
      {
        id: "dup",
        slug: "same",
        title: "One",
        locale: "zh-CN",
        section: "essay",
        contributors: [],
        wordCount: 100,
        paragraphs: [],
      },
      {
        id: "dup",
        slug: "same",
        title: "Two",
        locale: "zh-CN",
        section: "essay",
        contributors: [{ username: "a", displayName: "A", role: "author" }],
        wordCount: 100,
        paragraphs: ["Body"],
      },
    ],
  });
  const badReport = auditLiteraryIssue(broken);
  assert.equal(badReport.readyToPublish, false);
  const codes = new Set(badReport.findings.map((f) => f.code));
  assert.ok(codes.has("INVALID_VOLUME_OR_ISSUE"));
  assert.ok(codes.has("INVALID_PUBLICATION_DATE"));
  assert.ok(codes.has("INVALID_ISBN"));
  assert.ok(codes.has("INVALID_ISSN"));
  assert.ok(codes.has("DUPLICATE_ENTRY_ID"));
  assert.ok(codes.has("DUPLICATE_SLUG"));
  assert.ok(codes.has("MISSING_CONTRIBUTOR"));
  assert.ok(codes.has("EMPTY_BODY"));
});

test("reorderIssueEntries, groupIssueSections, buildContributorIndex, and reading minutes work accurately", () => {
  const issue = makeSampleIssue();
  const reordered = reorderIssueEntries(issue.entries, 2, 0);
  assert.equal(reordered[0]!.id, "e3");
  assert.equal(reordered[1]!.id, "e1");
  assert.equal(reordered[2]!.id, "e2");

  const groups = groupIssueSections(issue.entries);
  assert.deepEqual(
    groups.map((g) => g.section),
    ["essay", "poetry", "translation"],
  );

  const roster = buildContributorIndex(issue);
  assert.equal(roster.length, 4);
  assert.equal(estimateEntryReadingMinutes(issue.entries[0]!), 4);
  assert.equal(estimateEntryReadingMinutes(issue.entries[1]!), 3);
});

test("buildIssueJsonLd, exportIssueBibTeX, and exportIssueColophonMarkdown produce structured outputs", () => {
  const issue = makeSampleIssue();
  const jsonLd = buildIssueJsonLd(issue);
  assert.equal(jsonLd["@type"], "PublicationIssue");
  assert.equal(jsonLd.issueNumber, 1);
  assert.equal((jsonLd.hasPart as unknown[]).length, 3);

  const bib = exportIssueBibTeX(issue);
  assert.ok(bib.includes("@book{nowave_v3_n1_winter-2026-monograph,"));
  assert.ok(bib.includes("@incollection{nowave_v3_n1_winter-2026-monograph_1,"));
  assert.ok(bib.includes("issn = {2049-3630}"));
  assert.ok(bib.includes("isbn = {9780306406157}"));

  const md = exportIssueColophonMarkdown(issue);
  assert.ok(md.includes("# 无浪潮 · 冬日专号"));
  assert.ok(md.includes("## 卷首语"));
  assert.ok(md.includes("## 目录"));
  assert.ok(md.includes("慢速阅读宣言"));
});
