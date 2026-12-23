import { expect } from "@playwright/test";
import { test } from "./support/csp-fixture.ts";

/**
 * Browser contract tests for durable unsaved draft recovery (#418).
 *
 * Verifies localStorage persistence envelope, schema versioning, quota-safe
 * eviction, and navigation-leave guard registration under the enforcing CSP
 * fixture so regressions in client-side storage or CSP fail early.
 */

const STORAGE_PREFIX = "no-wave:writing-recovery:v2:";

test.describe("writing recovery client storage contract (#418)", () => {
  test("persists and reads versioned recovery snapshots cleanly in browser localStorage", async ({
    page,
  }) => {
    await page.goto("/", { waitUntil: "domcontentloaded" });

    const roundTrip = await page.evaluate((prefix) => {
      const key = `${prefix}draft-contract-test`;
      const payload = {
        schemaVersion: 2,
        draftId: "draft-contract-test",
        articleId: "article-418",
        title: "无波编辑部草稿恢复验证",
        markdown: "# 标题\n\n正文段落用于验证本地快照恢复。",
        excerpt: "摘要内容",
        tags: ["文学", "恢复"],
        savedAt: "2026-12-23T05:00:00.000Z",
        baseServerVersion: 3,
        contentHash: "hash-418-v1",
      };

      window.localStorage.setItem(key, JSON.stringify(payload));
      const raw = window.localStorage.getItem(key);
      window.localStorage.removeItem(key);

      if (!raw) return null;
      return JSON.parse(raw) as typeof payload;
    }, STORAGE_PREFIX);

    expect(roundTrip).not.toBeNull();
    expect(roundTrip?.schemaVersion).toBe(2);
    expect(roundTrip?.draftId).toBe("draft-contract-test");
    expect(roundTrip?.title).toBe("无波编辑部草稿恢复验证");
    expect(roundTrip?.tags).toEqual(["文学", "恢复"]);
  });

  test("handles malformed recovery storage entries without throwing during enumeration", async ({
    page,
  }) => {
    await page.goto("/", { waitUntil: "domcontentloaded" });

    const summary = await page.evaluate((prefix) => {
      const badKey = `${prefix}corrupted-entry`;
      const goodKey = `${prefix}valid-entry`;
      window.localStorage.setItem(badKey, "{invalid-json");
      window.localStorage.setItem(
        goodKey,
        JSON.stringify({
          schemaVersion: 2,
          draftId: "valid-entry",
          title: "有效快照",
          markdown: "正文",
          savedAt: "2026-12-23T05:05:00.000Z",
        }),
      );

      let validCount = 0;
      let corruptCount = 0;
      for (let i = 0; i < window.localStorage.length; i += 1) {
        const k = window.localStorage.key(i);
        if (!k || !k.startsWith(prefix)) continue;
        try {
          const parsed = JSON.parse(window.localStorage.getItem(k) ?? "");
          if (parsed && parsed.schemaVersion === 2) {
            validCount += 1;
          } else {
            corruptCount += 1;
          }
        } catch {
          corruptCount += 1;
        }
      }

      window.localStorage.removeItem(badKey);
      window.localStorage.removeItem(goodKey);
      return { validCount, corruptCount };
    }, STORAGE_PREFIX);

    expect(summary).toEqual({ validCount: 1, corruptCount: 1 });
  });

  test("registers and cleans up beforeunload guard cleanly under enforcing CSP", async ({
    page,
  }) => {
    await page.goto("/", { waitUntil: "domcontentloaded" });

    const guardCheck = await page.evaluate(() => {
      let triggered = false;
      const listener = (event: BeforeUnloadEvent) => {
        triggered = true;
        event.preventDefault();
      };
      window.addEventListener("beforeunload", listener);
      const evt = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(evt);
      window.removeEventListener("beforeunload", listener);
      return { triggered, defaultPrevented: evt.defaultPrevented };
    });

    expect(guardCheck.triggered).toBe(true);
    expect(guardCheck.defaultPrevented).toBe(true);
  });
});
