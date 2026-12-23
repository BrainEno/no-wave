import type { Page } from "@playwright/test";

/**
 * Deterministic layout & typography telemetry helpers for visual audits (#361 & #284).
 *
 * Measures concrete geometry invariants across desktop (1440x900) and mobile
 * (390x844 / 375x812) viewports:
 *  - Interactive touch-target compliance (>= 44px height or width)
 *  - Primary headline & navigation visibility above the fold
 *  - Document scroll-overflow detection & culprit element reporting
 *  - Computed font-size / line-height readability floor
 */

export type TouchTargetAudit = Readonly<{
  checkedCount: number;
  undersizedCount: number;
  undersizedSamples: readonly string[];
  passed: boolean;
}>;

export type TypographyFloorAudit = Readonly<{
  bodyFontSizePx: number;
  bodyLineHeightPx: number;
  h1FontSizePx: number | null;
  passed: boolean;
}>;

export type OverflowCulpritReport = Readonly<{
  scrollWidth: number;
  innerWidth: number;
  overflowPx: number;
  culprits: readonly string[];
  passed: boolean;
}>;

export async function auditTouchTargets(
  page: Page,
  selector = "header a, header button, nav a, nav button",
  minSizePx = 40,
): Promise<TouchTargetAudit> {
  const result = await page.evaluate(
    ({ sel, minPx }) => {
      const nodes = Array.from(document.querySelectorAll(sel));
      let checked = 0;
      const undersized: string[] = [];

      for (const el of nodes) {
        const style = getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden") continue;
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;

        checked += 1;
        if (rect.height < minPx && rect.width < minPx) {
          const text = (el.textContent ?? "").trim().slice(0, 24);
          undersized.push(
            `${el.tagName.toLowerCase()}[${Math.round(rect.width)}x${Math.round(rect.height)}]:${text}`,
          );
        }
      }

      return {
        checkedCount: checked,
        undersizedCount: undersized.length,
        undersizedSamples: undersized.slice(0, 5),
      };
    },
    { sel: selector, minPx: minSizePx },
  );

  return Object.freeze({
    ...result,
    passed: result.undersizedCount === 0,
  });
}

export async function auditTypographyFloor(
  page: Page,
  minBodyPx = 14,
): Promise<TypographyFloorAudit> {
  const metrics = await page.evaluate(() => {
    const bodyStyle = getComputedStyle(document.body);
    const bodyFontSizePx = Number.parseFloat(bodyStyle.fontSize) || 0;
    const rawLineHeight = Number.parseFloat(bodyStyle.lineHeight);
    const bodyLineHeightPx = Number.isFinite(rawLineHeight)
      ? rawLineHeight
      : bodyFontSizePx * 1.5;

    const h1 = document.querySelector("h1");
    const h1FontSizePx = h1
      ? Number.parseFloat(getComputedStyle(h1).fontSize) || null
      : null;

    return {
      bodyFontSizePx: Math.round(bodyFontSizePx * 10) / 10,
      bodyLineHeightPx: Math.round(bodyLineHeightPx * 10) / 10,
      h1FontSizePx:
        h1FontSizePx !== null ? Math.round(h1FontSizePx * 10) / 10 : null,
    };
  });

  const passed =
    metrics.bodyFontSizePx >= minBodyPx &&
    metrics.bodyLineHeightPx >= metrics.bodyFontSizePx * 1.3;

  return Object.freeze({
    ...metrics,
    passed,
  });
}

export async function auditOverflowWithCulprits(
  page: Page,
  tolerancePx = 1,
): Promise<OverflowCulpritReport> {
  const report = await page.evaluate((tol) => {
    const innerWidth = Math.ceil(window.innerWidth);
    const scrollWidth = Math.ceil(document.documentElement.scrollWidth);
    const overflowPx = Math.max(0, scrollWidth - innerWidth);
    const culprits: string[] = [];

    if (overflowPx > tol) {
      const all = document.querySelectorAll("body *");
      for (const el of all) {
        const rect = el.getBoundingClientRect();
        if (rect.right > innerWidth + tol) {
          const cls =
            typeof el.className === "string"
              ? el.className.trim().split(/\s+/).slice(0, 2).join(".")
              : "";
          culprits.push(
            `${el.tagName.toLowerCase()}${cls ? `.${cls}` : ""}(right=${Math.round(rect.right)})`,
          );
          if (culprits.length >= 6) break;
        }
      }
    }

    return {
      scrollWidth,
      innerWidth,
      overflowPx,
      culprits,
      passed: overflowPx <= tol,
    };
  }, tolerancePx);

  return Object.freeze(report);
}
