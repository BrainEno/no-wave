import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page } from "@playwright/test";

/**
 * The accessibility bar, written down once.
 *
 * The audit entry that used to sit in the register asked for exactly this:
 * "the definition of 'no serious violation' is written down once instead of
 * being re-decided per page". Every surface is therefore scanned with the same
 * rule set, and the rule set lives here rather than in the spec that happens
 * to scan a particular page.
 *
 * Two kinds of finding block a surface:
 *
 * 1. axe reports the violation with impact `serious` or `critical` — the
 *    findings that make a surface unusable for somebody, not merely untidy;
 * 2. axe reports a rule this product treats as a structural blocker whatever
 *    axe calls it: a heading level that skips a step (`heading-order`) and a
 *    page without a level-one heading (`page-has-heading-one`). A document
 *    whose outline cannot be walked is not accessible, and a reader who lands
 *    on it has no way to know what the page is.
 *
 * What is deliberately *not* here: a per-surface relaxation, a disabled axe
 * rule, an excluded element, a "known issue" list, or a threshold that grows
 * with the number of findings. There is no `exclude` and no `disableRules` in
 * any scan this module performs — the whole document is scanned, every time.
 * A finding that the product has decided to live with is fixed or written down
 * in [docs/testing/accessibility.md](../../../docs/testing/accessibility.md) as
 * an open question, never quietly skipped in the scan.
 */
export const BLOCKING_AXE_IMPACTS: readonly string[] = ["serious", "critical"];

export const BLOCKING_AXE_RULES: readonly string[] = [
  "heading-order",
  "page-has-heading-one",
];

/** The finding's identity, in the shape a failure message can carry. */
export type BlockingFinding = {
  id: string;
  impact: string | null;
  description: string;
  nodes: { target: string[]; failure: string }[];
};

/** Why a finding blocks, so a failure message says which rule spoke. */
export function blockingReason(finding: {
  id: string;
  impact: string | null;
}): string | null {
  if (finding.impact && BLOCKING_AXE_IMPACTS.includes(finding.impact))
    return `impact ${finding.impact}`;
  if (BLOCKING_AXE_RULES.includes(finding.id)) return `rule ${finding.id}`;
  return null;
}

/** The blocking findings of one scan, in the order axe reported them. */
export async function blockingFindings(page: Page): Promise<BlockingFinding[]> {
  const results = await new AxeBuilder({ page }).analyze();
  const findings: BlockingFinding[] = [];
  for (const violation of results.violations) {
    if (!blockingReason({ id: violation.id, impact: violation.impact ?? null }))
      continue;
    findings.push({
      id: violation.id,
      impact: violation.impact ?? null,
      description: violation.description,
      nodes: violation.nodes.map((node) => ({
        target: node.target.map(String),
        failure: node.failureSummary ?? "",
      })),
    });
  }
  return findings;
}

/**
 * Scan the whole document of the current page and fail on any blocking
 * finding.
 *
 * The caller states when the surface is ready: a scan taken while the page is
 * still assembling itself would report the loading state rather than the
 * surface. `description` is the surface's name, and it is the first thing a
 * failure message says — a scan of thirty surfaces is only useful if the
 * failure names the one that broke.
 */
export async function assertNoBlockingAxeViolations(
  page: Page,
  description: string,
): Promise<void> {
  const findings = await blockingFindings(page);
  expect(
    findings.map((finding) => ({
      id: finding.id,
      impact: finding.impact,
      description: finding.description,
      nodes: finding.nodes.slice(0, 3),
    })),
    `${description}: axe findings that block a surface`,
  ).toEqual([]);
}

/**
 * A touch target has to be at least 44 by 44 CSS pixels.
 *
 * The number is WCAG 2.2's target size (minimum) and the site's own rule; it
 * is written here so that every surface measures it the same way. Invisible
 * targets are skipped: a control that is not on screen cannot be missed by a
 * finger.
 */
export async function assertTargetSize(
  locator: Locator,
  label: string,
): Promise<void> {
  await expect(
    locator.first(),
    `${label}: at least one visible target`,
  ).toBeVisible();
  const count = await locator.count();
  expect(count, `${label}: at least one target`).toBeGreaterThan(0);
  for (let index = 0; index < count; index++) {
    const target = locator.nth(index);
    if (!(await target.isVisible())) continue;
    const box = await target.boundingBox();
    expect(box, `${label} ${index} has a box`).not.toBeNull();
    expect(box!.width, `${label} ${index} width`).toBeGreaterThanOrEqual(44);
    expect(box!.height, `${label} ${index} height`).toBeGreaterThanOrEqual(44);
  }
}
