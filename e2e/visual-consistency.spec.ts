import { expect } from "@playwright/test";
import { test } from "./support/csp-fixture.ts";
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
 * overflow or missing design tokens.
 */

const PUBLIC_AUDIT_ROUTES = [
  "/",
  "/en",
  "/articles",
  "/authors",
  "/sign-in",
] as const;

test.describe("visual consistency invariants (#361)", () => {
  for (const viewport of AUDIT_VIEWPORTS) {
    test(`public routes have zero horizontal overflow and valid v3 tokens at ${viewport.name}`, async ({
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
      }
    });
  }

  test("primary heading sits cleanly above the fold at 1440x900 (#284)", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    const h1Check = await auditAboveTheFold(page, "h1", 720);
    expect(h1Check.found).toBe(true);
    expect(h1Check.passed).toBe(true);
  });
});
