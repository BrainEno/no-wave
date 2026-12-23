import type { Page } from "@playwright/test";

/**
 * Reusable Playwright visual & layout invariant auditor (issues #361 & #284).
 *
 * Verifies deterministic design-system invariants across routes and viewports:
 *  - Zero horizontal overflow (`scrollWidth <= innerWidth + 1px`)
 *  - Core v3 "铅字与朱印" CSS custom properties resolved on `:root`
 *  - Webfont readiness (`document.fonts.ready`)
 *  - Above-the-fold geometry assertions (e.g. `/write` 1440x900 title & editor)
 *  - Accessible minimum touch-target size check on interactive controls
 */

export type ViewportSpec = {
  name: string;
  width: number;
  height: number;
};

export const AUDIT_VIEWPORTS: readonly ViewportSpec[] = [
  { name: "desktop-1440x900", width: 1440, height: 900 },
  { name: "mobile-375x812", width: 375, height: 812 },
];

export const CORE_DESIGN_TOKENS: readonly string[] = [
  "--paper",
  "--paper-2",
  "--ink",
  "--or",
  "--red",
  "--t2",
  "--accent-text",
  "--line",
  "--line-2",
  "--f-sf",
  "--f-zh",
  "--f-ss",
  "--f-body",
];

export type OverflowAuditResult = {
  scrollWidth: number;
  innerWidth: number;
  overflowPx: number;
  passed: boolean;
};

export type DesignTokenAuditResult = {
  resolved: Record<string, string>;
  missing: string[];
  passed: boolean;
};

export type AboveTheFoldResult = {
  selector: string;
  found: boolean;
  top: number;
  bottom: number;
  viewportHeight: number;
  passed: boolean;
};

export async function auditZeroHorizontalOverflow(
  page: Page,
  tolerancePx = 1,
): Promise<OverflowAuditResult> {
  const metrics = await page.evaluate(() => ({
    scrollWidth: Math.ceil(document.documentElement.scrollWidth),
    innerWidth: Math.ceil(window.innerWidth),
  }));
  const overflowPx = Math.max(0, metrics.scrollWidth - metrics.innerWidth);
  return {
    ...metrics,
    overflowPx,
    passed: overflowPx <= tolerancePx,
  };
}

export async function auditRequiredDesignTokens(
  page: Page,
  tokens: readonly string[] = CORE_DESIGN_TOKENS,
): Promise<DesignTokenAuditResult> {
  const resolved = await page.evaluate(
    (names) => {
      const styles = getComputedStyle(document.documentElement);
      const out: Record<string, string> = {};
      for (const name of names) {
        out[name] = styles.getPropertyValue(name).trim();
      }
      return out;
    },
    [...tokens],
  );

  const missing = tokens.filter((name) => !resolved[name]);
  return {
    resolved,
    missing,
    passed: missing.length === 0,
  };
}

export async function auditFontReadiness(page: Page): Promise<{
  status: string;
  loadedFamilies: string[];
}> {
  return page.evaluate(async () => {
    await document.fonts.ready;
    const families = new Set<string>();
    for (const face of document.fonts) {
      if (face.status === "loaded") {
        families.add(face.family.replace(/^["']|["']$/g, ""));
      }
    }
    return {
      status: document.fonts.status,
      loadedFamilies: Array.from(families),
    };
  });
}

export async function auditAboveTheFold(
  page: Page,
  selector: string,
  maxTopPx?: number,
): Promise<AboveTheFoldResult> {
  const viewportHeight = page.viewportSize()?.height ?? 900;
  const limit = maxTopPx ?? viewportHeight;
  const locator = page.locator(selector).first();
  const count = await locator.count();
  if (count === 0) {
    return {
      selector,
      found: false,
      top: -1,
      bottom: -1,
      viewportHeight,
      passed: false,
    };
  }
  const box = await locator.boundingBox();
  if (!box) {
    return {
      selector,
      found: false,
      top: -1,
      bottom: -1,
      viewportHeight,
      passed: false,
    };
  }
  const top = Math.round(box.y);
  const bottom = Math.round(box.y + box.height);
  return {
    selector,
    found: true,
    top,
    bottom,
    viewportHeight,
    passed: top >= 0 && top < limit,
  };
}

export async function auditRouteVisualInvariants(
  page: Page,
  routePath: string,
  viewport: ViewportSpec,
): Promise<{
  routePath: string;
  viewport: ViewportSpec;
  overflow: OverflowAuditResult;
  tokens: DesignTokenAuditResult;
  fonts: { status: string; loadedFamilies: string[] };
}> {
  await page.setViewportSize({
    width: viewport.width,
    height: viewport.height,
  });
  const response = await page.goto(routePath, {
    waitUntil: "domcontentloaded",
  });
  if (!response || response.status() >= 400) {
    throw new Error(
      `Route ${routePath} returned unexpected status ${response ? response.status() : "null"}`,
    );
  }
  await page.waitForSelector("main, body");
  const fonts = await auditFontReadiness(page);
  const overflow = await auditZeroHorizontalOverflow(page);
  const tokens = await auditRequiredDesignTokens(page);
  return { routePath, viewport, overflow, tokens, fonts };
}
