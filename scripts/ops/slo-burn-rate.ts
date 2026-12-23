/**
 * Multi-Window, Multi-Burn-Rate (MWMBR) SLO Error-Budget Calculator (#331).
 *
 * Implements Google SRE Workbook MWMBR alerting math for No-Wave's core
 * operational SLOs (99.5% API availability & 99.0% outbox delivery):
 *   - Fast burn (`page`): 14.4x burn rate across 1h + 5m windows (2% budget in 1h)
 *   - Medium burn (`page`): 6.0x burn rate across 6h + 30m windows (5% budget in 6h)
 *   - Slow burn (`ticket`): 1.0x burn rate across 72h + 6h windows (10% budget in 3d)
 */

export type SloSeverity = "page" | "ticket" | "ok";

export type SloDefinition = Readonly<{
  id: string;
  name: string;
  /** Target availability fraction in (0, 1), e.g., 0.995 for 99.5% SLO. */
  targetAvailability: number;
  /** Rolling compliance window in days (default 30). */
  windowDays: number;
}>;

export type WindowErrorSample = Readonly<{
  totalEvents: number;
  badEvents: number;
}>;

export type MultiWindowTelemetry = Readonly<{
  short5m: WindowErrorSample;
  long1h: WindowErrorSample;
  short30m: WindowErrorSample;
  long6h: WindowErrorSample;
  long72h: WindowErrorSample;
}>;

export type BurnRuleOutcome = Readonly<{
  ruleId: "fast_burn_page" | "medium_burn_page" | "slow_burn_ticket";
  severity: "page" | "ticket";
  burnRateThreshold: number;
  shortWindowBurnRate: number;
  longWindowBurnRate: number;
  firing: boolean;
}>;

export type SloEvaluationReport = Readonly<{
  slo: SloDefinition;
  errorBudgetFraction: number;
  highestSeverity: SloSeverity;
  rules: readonly BurnRuleOutcome[];
  estimatedBudgetConsumed30dPercent: number;
}>;

export const DEFAULT_SLOS: readonly SloDefinition[] = Object.freeze([
  {
    id: "api-http-availability",
    name: "API HTTP Non-5xx Availability",
    targetAvailability: 0.995,
    windowDays: 30,
  },
  {
    id: "outbox-delivery-reliability",
    name: "Transactional Outbox Delivery Reliability",
    targetAvailability: 0.99,
    windowDays: 30,
  },
]);

export function computeErrorRate(sample: WindowErrorSample): number {
  if (sample.totalEvents <= 0) return 0;
  const clampedBad = Math.max(
    0,
    Math.min(sample.totalEvents, sample.badEvents),
  );
  return clampedBad / sample.totalEvents;
}

export function computeBurnRate(
  sample: WindowErrorSample,
  targetAvailability: number,
): number {
  const errorBudget = 1 - targetAvailability;
  if (errorBudget <= 0) return 0;
  const observedErrorRate = computeErrorRate(sample);
  return Math.round((observedErrorRate / errorBudget) * 100) / 100;
}

export function evaluateSloBurnRate(
  slo: SloDefinition,
  telemetry: MultiWindowTelemetry,
): SloEvaluationReport {
  const errorBudgetFraction = Math.max(
    0.000001,
    Math.round((1 - slo.targetAvailability) * 1_000_000) / 1_000_000,
  );

  const b5m = computeBurnRate(telemetry.short5m, slo.targetAvailability);
  const b1h = computeBurnRate(telemetry.long1h, slo.targetAvailability);
  const b30m = computeBurnRate(telemetry.short30m, slo.targetAvailability);
  const b6h = computeBurnRate(telemetry.long6h, slo.targetAvailability);
  const b72h = computeBurnRate(telemetry.long72h, slo.targetAvailability);

  const rules: BurnRuleOutcome[] = [
    {
      ruleId: "fast_burn_page",
      severity: "page",
      burnRateThreshold: 14.4,
      shortWindowBurnRate: b5m,
      longWindowBurnRate: b1h,
      firing: b5m >= 14.4 && b1h >= 14.4,
    },
    {
      ruleId: "medium_burn_page",
      severity: "page",
      burnRateThreshold: 6.0,
      shortWindowBurnRate: b30m,
      longWindowBurnRate: b6h,
      firing: b30m >= 6.0 && b6h >= 6.0,
    },
    {
      ruleId: "slow_burn_ticket",
      severity: "ticket",
      burnRateThreshold: 1.0,
      shortWindowBurnRate: b6h,
      longWindowBurnRate: b72h,
      firing: b6h >= 1.0 && b72h >= 1.0,
    },
  ];

  let highestSeverity: SloSeverity = "ok";
  if (rules.some((r) => r.firing && r.severity === "page")) {
    highestSeverity = "page";
  } else if (rules.some((r) => r.firing && r.severity === "ticket")) {
    highestSeverity = "ticket";
  }

  // Project 72h window consumption as % of 30-day error budget
  const windowHours = slo.windowDays * 24;
  const estimatedBudgetConsumed30dPercent =
    Math.round(((b72h * 72) / windowHours) * 100 * 100) / 100;

  return Object.freeze({
    slo,
    errorBudgetFraction,
    highestSeverity,
    rules: Object.freeze(rules),
    estimatedBudgetConsumed30dPercent,
  });
}

export function formatSloBurnMarkdown(report: SloEvaluationReport): string {
  const lines = [
    `## SLO Burn Report: ${report.slo.name} (${(report.slo.targetAvailability * 100).toFixed(2)}%)`,
    "",
    `- Highest severity: **${report.highestSeverity.toUpperCase()}**`,
    `- 72h projected 30d budget burn: ${report.estimatedBudgetConsumed30dPercent}%`,
    "",
    "| Rule | Severity | Threshold | Short Burn | Long Burn | Firing |",
    "| :--- | :--- | ---: | ---: | ---: | :--- |",
  ];

  for (const r of report.rules) {
    lines.push(
      `| \`${r.ruleId}\` | ${r.severity} | ${r.burnRateThreshold}x | ${r.shortWindowBurnRate}x | ${r.longWindowBurnRate}x | ${r.firing ? "YES" : "no"} |`,
    );
  }

  return lines.join("\n");
}
