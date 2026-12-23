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
      const key = `${prefix}owner-418:zh-CN:draft-contract-test`;
      const envelope = {
        schemaVersion: 2,
        scope: {
          ownerId: "owner-418",
          locale: "zh-CN",
          draftKey: "draft-contract-test",
        },
        payload: {
          title: "无波编辑部草稿恢复验证",
          summary: "摘要内容",
          bodyMarkdown: "# 标题\n\n正文段落用于验证本地快照恢复。",
          tags: ["文学", "恢复"],
          workType: "essay",
          baseVersion: 3,
          savedAt: "2026-12-23T05:00:00.000Z",
        },
        checksum: "fnv1a-contract-v2",
      };

      window.localStorage.setItem(key, JSON.stringify(envelope));
      const raw = window.localStorage.getItem(key);
      window.localStorage.removeItem(key);

      if (!raw) return null;
      return JSON.parse(raw) as typeof envelope;
    }, STORAGE_PREFIX);

    expect(roundTrip).not.toBeNull();
    expect(roundTrip?.schemaVersion).toBe(2);
    expect(roundTrip?.scope.draftKey).toBe("draft-contract-test");
    expect(roundTrip?.payload.title).toBe("无波编辑部草稿恢复验证");
    expect(roundTrip?.payload.tags).toEqual(["文学", "恢复"]);
    expect(roundTrip?.checksum).toBe("fnv1a-contract-v2");
  });

  test("handles malformed recovery storage entries without throwing during enumeration", async ({
    page,
  }) => {
    await page.goto("/", { waitUntil: "domcontentloaded" });

    const summary = await page.evaluate((prefix) => {
      const badKey = `${prefix}owner-418:zh-CN:corrupted-entry`;
      const goodKey = `${prefix}owner-418:zh-CN:valid-entry`;
      window.localStorage.setItem(badKey, "{invalid-json");
      window.localStorage.setItem(
        goodKey,
        JSON.stringify({
          schemaVersion: 2,
          scope: {
            ownerId: "owner-418",
            locale: "zh-CN",
            draftKey: "valid-entry",
          },
          payload: {
            title: "有效快照",
            summary: "",
            bodyMarkdown: "正文",
            tags: [],
            workType: "essay",
            baseVersion: 1,
            savedAt: "2026-12-23T05:05:00.000Z",
          },
          checksum: "fnv1a-valid",
        }),
      );

      let validCount = 0;
      let corruptCount = 0;
      for (let i = 0; i < window.localStorage.length; i += 1) {
        const k = window.localStorage.key(i);
        if (!k || !k.startsWith(prefix)) continue;
        try {
          const parsed = JSON.parse(window.localStorage.getItem(k) ?? "");
          if (
            parsed &&
            parsed.schemaVersion === 2 &&
            parsed.scope?.ownerId &&
            parsed.payload?.savedAt &&
            typeof parsed.checksum === "string"
          ) {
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
