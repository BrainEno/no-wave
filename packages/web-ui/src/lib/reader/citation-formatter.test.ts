import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CITATION_STYLES,
  buildBibtexFilename,
  buildBibtexKey,
  escapeBibtexValue,
  formatAuthorApa,
  formatAuthorInverted,
  formatCitation,
  formatExcerptCard,
  sanitizeCitationUrl,
  type CitationInput,
} from "./citation-formatter.ts";

const ZH_ARTICLE: CitationInput = {
  slug: "winter-harbor",
  title: "冬港书简",
  author: "沈青",
  publishedAt: "2026-02-14T08:00:00Z",
  locale: "zh-CN",
  workType: "novel",
  url: "https://nowave.example/articles/winter-harbor",
};

const EN_ARTICLE: CitationInput = {
  slug: "salt-and-glass",
  title: "Salt and Glass",
  author: "Clara Vance",
  publishedAt: "2026-03-05",
  locale: "en",
  workType: "poetry",
  url: "https://nowave.example/en/articles/salt-and-glass",
};

const FIXED_ACCESS = new Date("2026-12-24T00:00:00Z");

describe("citation-formatter", () => {
  it("exposes all 5 citation styles in deterministic order", () => {
    assert.deepEqual(CITATION_STYLES, ["gbt7714", "mla", "apa", "chicago", "bibtex"]);
  });

  it("formats GB/T 7714-2015 citations for Chinese works with publication and access dates", () => {
    const out = formatCitation(ZH_ARTICLE, "gbt7714", { accessedAt: FIXED_ACCESS });
    assert.equal(
      out,
      "沈青. 冬港书简[EB/OL]. 无浪潮 No Wave, (2026-02-14)[2026-12-24]. https://nowave.example/articles/winter-harbor.",
    );
  });

  it("formats MLA 9th citations with inverted Western author names and preserves CJK names", () => {
    const enOut = formatCitation(EN_ARTICLE, "mla", { accessedAt: FIXED_ACCESS });
    assert.equal(
      enOut,
      'Vance, Clara. "Salt and Glass." No Wave, 5 Mar. 2026, https://nowave.example/en/articles/salt-and-glass. Accessed 24 Dec. 2026.',
    );

    const zhOut = formatCitation(ZH_ARTICLE, "mla", { accessedAt: FIXED_ACCESS });
    assert.ok(zhOut.startsWith('沈青. "冬港书简."'));
  });

  it("formats APA 7th citations with Western initials and full month names", () => {
    const enOut = formatCitation(EN_ARTICLE, "apa", { accessedAt: FIXED_ACCESS });
    assert.equal(
      enOut,
      "Vance, C. (2026, March 5). Salt and Glass. No Wave. https://nowave.example/en/articles/salt-and-glass",
    );
  });

  it("formats Chicago 17th citations cleanly", () => {
    const enOut = formatCitation(EN_ARTICLE, "chicago", { accessedAt: FIXED_ACCESS });
    assert.equal(
      enOut,
      'Vance, Clara. "Salt and Glass." No Wave, March 5, 2026. https://nowave.example/en/articles/salt-and-glass.',
    );
  });

  it("formats BibTeX entries with deterministic keys and LaTeX-escaped special characters", () => {
    const bib = formatCitation(
      {
        ...EN_ARTICLE,
        title: "100% Salt & Glass #1_draft",
        author: "Jean-Luc O'Connor",
      },
      "bibtex",
      { accessedAt: FIXED_ACCESS },
    );
    assert.ok(bib.startsWith("@online{connor2026-salt-and-glass,"));
    assert.ok(bib.includes("title = {{100\\% Salt \\& Glass \\#1\\_draft}},"));
    assert.ok(bib.includes("date = {2026-03-05},"));
    assert.ok(bib.includes("urldate = {2026-12-24},"));
    assert.ok(bib.includes("langid = {english},"));
  });

  it("handles missing or malformed URLs and invalid dates safely", () => {
    assert.equal(sanitizeCitationUrl("javascript:alert(1)"), "");
    assert.equal(sanitizeCitationUrl("ftp://example.com/a"), "");
    assert.equal(sanitizeCitationUrl("https://nowave.example/a"), "https://nowave.example/a");

    const out = formatCitation(
      { ...EN_ARTICLE, publishedAt: "not-a-date", url: "javascript:evil()" },
      "apa",
      { accessedAt: FIXED_ACCESS },
    );
    assert.equal(out, "Vance, C. (n.d.). Salt and Glass. No Wave.");
  });

  it("handles author name helpers for multi-part, single-word, and CJK names", () => {
    assert.equal(formatAuthorInverted("Mary Ann Evans"), "Evans, Mary Ann");
    assert.equal(formatAuthorInverted("Novalis"), "Novalis");
    assert.equal(formatAuthorInverted("鲁迅"), "鲁迅");

    assert.equal(formatAuthorApa("Mary Ann Evans"), "Evans, M. A.");
    assert.equal(formatAuthorApa("Novalis"), "Novalis");
    assert.equal(formatAuthorApa("鲁迅"), "鲁迅");
  });

  it("escapes all reserved LaTeX characters in BibTeX values", () => {
    assert.equal(
      escapeBibtexValue("\\ { } & % $ # _ ^ ~"),
      "\\textbackslash{} \\{ \\} \\& \\% \\$ \\# \\_ \\textasciicircum{} \\textasciitilde{}",
    );
  });

  it("builds safe BibTeX keys and filenames for CJK authors and noisy slugs", () => {
    assert.equal(buildBibtexKey(ZH_ARTICLE), "nowave2026-winter-harbor");
    assert.equal(buildBibtexFilename("Winter_Harbor!!"), "winter-harbor.bib");
    assert.equal(buildBibtexFilename("   "), "nowave-work.bib");
  });

  it("formats Markdown and plain-text attributed excerpt cards for both locales", () => {
    const mdZh = formatExcerptCard("第一行\n\n第二行", ZH_ARTICLE, "markdown");
    assert.equal(
      mdZh,
      "> 第一行\n>\n> 第二行\n\n— 沈青，[《冬港书简》](https://nowave.example/articles/winter-harbor)",
    );

    const plainEn = formatExcerptCard("Waves break on glass.", EN_ARTICLE, "plain");
    assert.equal(
      plainEn,
      'Waves break on glass.\n\n— Clara Vance, "Salt and Glass"\nhttps://nowave.example/en/articles/salt-and-glass',
    );

    assert.equal(formatExcerptCard("   \n  ", EN_ARTICLE, "markdown"), "");
  });
});
