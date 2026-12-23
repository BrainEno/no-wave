import { expect } from "@playwright/test";
import { test } from "./support/csp-fixture.ts";
import {
  auditOverflowWithCulprits,
  auditTouchTargets,
  auditTypographyFloor,
} from "./support/layout-metrics.ts";
import {
  AUDIT_VIEWPORTS,
  auditAboveTheFold,
  auditRouteVisualInvariants,
} from "./support/visual-audit.ts";

/**
 * Visual & layout consistency verification suite (issues #361 & #284).
 *
 * Runs under the enforcing CSP fixture (`./support/csp-fixture.ts`) so any
 * inline-style or asset CSP regression fails immediately alongside layout
 * overflow, typography floor, touch-target, or missing design tokens.
 */

const PUBLIC_AUDIT_ROUTES = [
  "/",
  "/en",
  "/articles",
  "/authors",
  "/search",
  "/sign-in",
] as const;

const MOBILE_390_VIEWPORT = { name: "mobile-390x844", width: 390, height: 844 };

test.describe("visual consistency invariants (#361 & #284)", () => {
  for (const viewport of [...AUDIT_VIEWPORTS, MOBILE_390_VIEWPORT]) {
    test(`6 public routes have zero horizontal overflow, valid v3 tokens, and readable typography at ${viewport.name}`, async ({
      page,
    }) => {
      for (const routePath of PUBLIC_AUDIT_ROUTES) {
        const result = await auditRouteVisualInvariants(
          page,
          routePath,
          viewport,
        );
        expect(
          result.overflow.passed,
          `${routePath} overflowed horizontally by ${result.overflow.overflowPx}px at ${viewport.name}`,
        ).toBe(true);
        expect(
          result.tokens.missing,
          `${routePath} missing v3 CSS tokens at ${viewport.name}`,
        ).toEqual([]);
        expect(result.fonts.status).toBe("loaded");

        const culprits = await auditOverflowWithCulprits(page);
        expect(
          culprits.passed,
          `${routePath} overflow culprits at ${viewport.name}: ${culprits.culprits.join(", ")}`,
        ).toBe(true);

        const typography = await auditTypographyFloor(page, 14);
        expect(
          typography.passed,
          `${routePath} body typography too small (${typography.bodyFontSizePx}px / ${typography.bodyLineHeightPx}px)`,
        ).toBe(true);
      }
    });
  }

  test("primary heading and navigation controls meet above-the-fold and touch-target floors at 1440x900 (#284)", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/", { waitUntil: "domcontentloaded" });

    const h1Check = await auditAboveTheFold(page, "h1", 720);
    expect(h1Check.found).toBe(true);
    expect(h1Check.passed).toBe(true);

    const touchCheck = await auditTouchTargets(page);
    expect(
      touchCheck.passed,
      `Undersized nav targets: ${touchCheck.undersizedSamples.join(", ")}`,
    ).toBe(true);
  });

  test("writing entry route (/write) renders heading cleanly above the fold at 1440x900 without overflow (#284)", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/write", { waitUntil: "domcontentloaded" });

    const culprits = await auditOverflowWithCulprits(page);
    expect(
      culprits.passed,
      `/write overflowed at 1440x900: ${culprits.culprits.join(", ")}`,
    ).toBe(true);

    const headingCheck = await auditAboveTheFold(page, "h1, main", 760);
    expect(headingCheck.found).toBe(true);
    expect(headingCheck.passed).toBe(true);
  });
});
