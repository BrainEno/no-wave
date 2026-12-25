import assert from "node:assert/strict";
import test from "node:test";
import {
  AlertEvaluator,
  DEFAULT_ALERT_RULES,
  createHealthySnapshot,
} from "./alert-rules.ts";
import {
  buildDefaultAlertDrillScenarios,
  runAlertDrills,
} from "./alert-drill-runner.ts";

test("publishing, discovery, submissions SLA, and newsletter alert rules fire and resolve cleanly", () => {
  const evaluator = new AlertEvaluator(DEFAULT_ALERT_RULES);
  const base = 1_760_000_000_000;

  assert.equal(evaluator.ingest(createHealthySnapshot(base)).length, 0);

  const degraded1 = createHealthySnapshot(base + 60_000);
  degraded1.publishing = {
    epubExportsTotal: 20,
    epubExportErrors: 3,
    searchQueriesTotal: 100,
    searchZeroResultCount: 35,
    activeSubmissionsCount: 20,
    slaBreachedSubmissionsCount: 5,
    newsletterCircuitBreakerTrips: 1,
  };
  evaluator.ingest(degraded1);

  // Circuit breaker fires immediately on 1 sample; rate rules wait for 2 samples
  assert.ok(
    evaluator.getFiringRuleIds().includes("newsletter_circuit_breaker_tripped"),
  );

  const degraded2 = createHealthySnapshot(base + 120_000);
  degraded2.publishing = {
    epubExportsTotal: 20,
    epubExportErrors: 4,
    searchQueriesTotal: 100,
    searchZeroResultCount: 40,
    activeSubmissionsCount: 20,
    slaBreachedSubmissionsCount: 6,
    newsletterCircuitBreakerTrips: 2,
  };
  evaluator.ingest(degraded2);

  const firing = new Set(evaluator.getFiringRuleIds());
  assert.ok(firing.has("publishing_epub_export_error_rate"));
  assert.ok(firing.has("discovery_zero_result_spike"));
  assert.ok(firing.has("submissions_review_sla_breach_ratio"));
  assert.ok(firing.has("newsletter_circuit_breaker_tripped"));

  evaluator.ingest(createHealthySnapshot(base + 180_000));
  evaluator.ingest(createHealthySnapshot(base + 240_000));
  assert.deepEqual(evaluator.getFiringRuleIds(), []);
});

test("default alert drill suite includes publishing & discovery scenario and passes 100%", () => {
  const scenarios = buildDefaultAlertDrillScenarios();
  assert.ok(
    scenarios.some(
      (s) => s.id === "publishing-discovery-and-newsletter-degradation",
    ),
  );
  const report = runAlertDrills(scenarios, DEFAULT_ALERT_RULES);
  assert.equal(report.allPassed, true);
  assert.equal(report.passedScenarios, report.totalScenarios);
});
