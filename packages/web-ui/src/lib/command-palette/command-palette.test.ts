import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildHighlightSegments,
  matchCommand,
  normalizeSearchText,
  tokenizeSearchQuery,
} from "./fuzzy-matcher.ts";
import {
  buildPaletteCommands,
  rankPaletteCommands,
} from "./command-registry.ts";
import {
  clearRecentCommands,
  readRecentCommands,
  recordRecentCommand,
  type StorageLike,
} from "./recent-history.ts";

function createMemoryStorage(failOnWrite = false): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem(key) {
      return map.get(key) ?? null;
    },
    setItem(key, value) {
      if (failOnWrite) throw new Error("QuotaExceededError");
      map.set(key, value);
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

describe("command-palette/fuzzy-matcher", () => {
  it("normalizes full-width characters and collapses whitespace", () => {
    assert.equal(
      normalizeSearchText("  Ｎｏ　Ｗａｖｅ  １２３ "),
      "no wave 123",
    );
    assert.deepEqual(tokenizeSearchQuery("写作  校对"), ["写作", "校对"]);
  });

  it("ranks exact and prefix matches above subsequence and subtitle matches", () => {
    const exact = matchCommand(
      { title: "写作台", subtitle: "编辑器" },
      "写作台",
    );
    const prefix = matchCommand(
      { title: "写作台 · 开始新稿", subtitle: "编辑器" },
      "写作台",
    );
    const subtitle = matchCommand(
      { title: "作品目录", subtitle: "从写作台进入" },
      "写作台",
    );
    assert.equal(exact.matched, true);
    assert.equal(prefix.matched, true);
    assert.equal(subtitle.matched, true);
    assert.ok(exact.score > prefix.score);
    assert.ok(prefix.score > subtitle.score);
  });

  it("matches acronyms and highlights exact character indices", () => {
    const hit = matchCommand({ title: "Editorial Proofread Desk" }, "epd");
    assert.equal(hit.matched, true);
    const highlighted = hit.titleSegments
      .filter((s) => s.matched)
      .map((s) => s.text);
    assert.deepEqual(highlighted, ["E", "P", "D"]);
  });

  it("requires all tokens in multi-token queries (AND semantics)", () => {
    const hit = matchCommand(
      {
        title: "双语对译与文体沙龙",
        subtitle: "对照翻译与术语表",
        keywords: ["translate", "glossary"],
      },
      "双语 glossary",
    );
    assert.equal(hit.matched, true);

    const miss = matchCommand(
      { title: "双语对译与文体沙龙", keywords: ["translate"] },
      "双语 nonexistent",
    );
    assert.equal(miss.matched, false);
  });

  it("builds contiguous highlight segments safely", () => {
    const segments = buildHighlightSegments("No Wave", new Set([0, 1, 3]));
    assert.deepEqual(segments, [
      { text: "No", matched: true },
      { text: " ", matched: false },
      { text: "W", matched: true },
      { text: "ave", matched: false },
    ]);
  });
});

describe("command-palette/command-registry", () => {
  it("exposes editor context commands only on /write", () => {
    const onWrite = buildPaletteCommands({
      locale: "zh-CN",
      pathname: "/write",
      alternateHref: "/en",
      signedIn: true,
    });
    const onHome = buildPaletteCommands({
      locale: "zh-CN",
      pathname: "/",
      alternateHref: "/en",
      signedIn: true,
    });
    assert.ok(onWrite.some((c) => c.id === "ctx:editor:typography-polisher"));
    assert.ok(!onHome.some((c) => c.id === "ctx:editor:typography-polisher"));
  });

  it("hides auth-only commands when signed out", () => {
    const signedOut = buildPaletteCommands({
      locale: "en",
      pathname: "/en",
      alternateHref: "/",
      signedIn: false,
    });
    assert.ok(!signedOut.some((c) => c.id === "account:messages"));
    assert.ok(signedOut.some((c) => c.id === "nav:reading-list"));
  });

  it("promotes recent commands to the recent group when query is empty", () => {
    const commands = buildPaletteCommands({
      locale: "zh-CN",
      pathname: "/",
      alternateHref: "/en",
      signedIn: true,
    });
    const ranked = rankPaletteCommands(commands, "", [
      "studio:proofread",
      "write:desk",
    ]);
    assert.equal(ranked[0]?.command.id, "studio:proofread");
    assert.equal(ranked[0]?.displayGroup, "recent");
    assert.equal(ranked[1]?.command.id, "write:desk");
    assert.equal(ranked[1]?.displayGroup, "recent");
  });

  it("finds Chinese and English commands by pinyin/keyword aliases", () => {
    const commands = buildPaletteCommands({
      locale: "zh-CN",
      pathname: "/write",
      alternateHref: "/en",
      signedIn: true,
    });
    const results = rankPaletteCommands(commands, "pangu", []);
    assert.equal(results[0]?.command.id, "ctx:editor:typography-polisher");
  });
});

describe("command-palette/recent-history", () => {
  it("records, deduplicates, bounds at 8, and clears recent commands", () => {
    const storage = createMemoryStorage();
    for (let i = 0; i < 10; i++) {
      recordRecentCommand(`cmd:${i}`, 1000 + i * 10, storage);
    }
    const list = readRecentCommands(storage);
    assert.equal(list.length, 8);
    assert.equal(list[0]?.id, "cmd:9");

    // Re-recording bumps recency and count
    const bumped = recordRecentCommand("cmd:5", 5000, storage);
    assert.equal(bumped[0]?.id, "cmd:5");
    assert.equal(bumped[0]?.count, 2);

    clearRecentCommands(storage);
    assert.deepEqual(readRecentCommands(storage), []);
  });

  it("degrades gracefully when storage throws QuotaExceededError", () => {
    const broken = createMemoryStorage(true);
    const list = recordRecentCommand("write:desk", 2000, broken);
    assert.equal(list[0]?.id, "write:desk");
  });
});
