import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_SLOS,
  computeBurnRate,
  evaluateSloBurnRate,
  formatSloBurnMarkdown,
  type MultiWindowTelemetry,
} from "./slo-burn-rate.ts";

const API_SLO = DEFAULT_SLOS[0]!; // 99.5% => 0.5% error budget

test("healthy telemetry yields zero firing SLO burn alerts", () => {
  const healthy: MultiWindowTelemetry = {
    short5m: { totalEvents: 500, badEvents: 0 },
    long1h: { totalEvents: 6_000, badEvents: 2 },
    short30m: { totalEvents: 3_000, badEvents: 1 },
    long6h: { totalEvents: 36_000, badEvents: 10 },
    long72h: { totalEvents: 400_000, badEvents: 100 },
  };

  const report = evaluateSloBurnRate(API_SLO, healthy);
  assert.equal(report.highestSeverity, "ok");
  assert.ok(report.rules.every((r) => !r.firing));
});

test("fast-burn 5m + 1h spike triggers page alert and markdown report", () => {
  // 0.5% budget * 14.4 = 7.2% error rate threshold; inject 10% (20x burn)
  const fastBurn: MultiWindowTelemetry = {
    short5m: { totalEvents: 200, badEvents: 20 },
    long1h: { totalEvents: 2_000, badEvents: 200 },
    short30m: { totalEvents: 1_000, badEvents: 10 },
    long6h: { totalEvents: 12_000, badEvents: 20 },
    long72h: { totalEvents: 100_000, badEvents: 200 },
  };

  const report = evaluateSloBurnRate(API_SLO, fastBurn);
  assert.equal(report.highestSeverity, "page");
  assert.equal(report.rules[0]?.firing, true);
  assert.equal(report.rules[0]?.shortWindowBurnRate, 20);

  const md = formatSloBurnMarkdown(report);
  assert.match(md, /\*\*PAGE\*\*/);
  assert.match(md, /fast_burn_page/);
});

test("multi-window gate suppresses transient 5m blip when 1h window stays healthy", () => {
  const blip: MultiWindowTelemetry = {
    short5m: { totalEvents: 100, badEvents: 25 }, // 50x burn in 5m
    long1h: { totalEvents: 5_000, badEvents: 25 }, // 1x burn in 1h
    short30m: { totalEvents: 2_500, badEvents: 25 },
    long6h: { totalEvents: 30_000, badEvents: 30 },
    long72h: { totalEvents: 300_000, badEvents: 100 },
  };

  const report = evaluateSloBurnRate(API_SLO, blip);
  assert.equal(report.highestSeverity, "ok");
  assert.equal(computeBurnRate({ totalEvents: 0, badEvents: 0 }, 0.995), 0);
});

test("sustained 6h + 72h slow burn triggers ticket severity", () => {
  const slowBurn: MultiWindowTelemetry = {
    short5m: { totalEvents: 200, badEvents: 1 },
    long1h: { totalEvents: 2_000, badEvents: 12 },
    short30m: { totalEvents: 1_000, badEvents: 6 },
    long6h: { totalEvents: 12_000, badEvents: 80 }, // > 1.0x burn
    long72h: { totalEvents: 100_000, badEvents: 650 }, // 1.3x burn
  };

  const report = evaluateSloBurnRate(API_SLO, slowBurn);
  assert.equal(report.highestSeverity, "ticket");
  assert.equal(report.rules[2]?.firing, true);
});
