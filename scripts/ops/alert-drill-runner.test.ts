import assert from "node:assert/strict";
import test from "node:test";

import {
  AlertEvaluator,
  DEFAULT_ALERT_RULES,
  createHealthySnapshot,
} from "./alert-rules.ts";
import {
  buildDefaultAlertDrillScenarios,
  formatAlertDrillMarkdown,
  runAlertDrillScenario,
  runAlertDrills,
} from "./alert-drill-runner.ts";

test("all default observability alert drill scenarios fire, suppress blips, and recover", () => {
  const report = runAlertDrills(
    buildDefaultAlertDrillScenarios(1_750_000_000_000),
    DEFAULT_ALERT_RULES,
    "2026-12-22T00:00:00.000Z",
  );

  assert.equal(report.totalScenarios, 8);
  assert.equal(report.passedScenarios, 8);
  assert.equal(report.allPassed, true);

  for (const sc of report.scenarios) {
    assert.equal(sc.passed, true, `Scenario ${sc.id} should pass`);
    assert.deepEqual(sc.missingExpectedRules, []);
    assert.deepEqual(sc.unexpectedForbiddenRules, []);
    assert.deepEqual(sc.unrecoveredRules, []);
  }

  const md = formatAlertDrillMarkdown(report);
  assert.match(md, /Observability Alert Drill Report/);
  assert.match(md, /PASS \(8\/8 scenarios\)/);
  assert.match(md, /http_5xx_burn_rate/);
  assert.match(md, /notion_import_dead_letter/);
});

test("AlertEvaluator enforces hysteresis on transient 5xx blip without firing", () => {
  const evaluator = new AlertEvaluator(DEFAULT_ALERT_RULES);
  const t0 = 1_750_000_000_000;

  // Baseline healthy
  assert.deepEqual(evaluator.ingest(createHealthySnapshot(t0)), []);

  // Single 5xx spike -> pending only, never firing
  const spike = createHealthySnapshot(t0 + 60_000);
  spike.http.totalRequests = 100;
  spike.http.status5xxCount = 8; // 8%
  const t1 = evaluator.ingest(spike);
  assert.equal(t1.length, 1);
  assert.equal(t1[0].ruleId, "http_5xx_burn_rate");
  assert.equal(t1[0].currentState, "pending");
  assert.deepEqual(evaluator.getFiringRuleIds(), []);

  // Immediate recovery -> back to ok
  const t2 = evaluator.ingest(createHealthySnapshot(t0 + 120_000));
  assert.equal(t2.length, 1);
  assert.equal(t2[0].currentState, "ok");
  assert.deepEqual(evaluator.getFiringRuleIds(), []);
});

test("runAlertDrillScenario flags unrecovered alerts and forbidden firings as failures", () => {
  const t0 = 1_750_000_000_000;
  const unhealthy = createHealthySnapshot(t0 + 60_000);
  unhealthy.database.healthy = false;

  const result = runAlertDrillScenario({
    id: "never-recovers",
    name: "Unrecovered DB Outage",
    description: "DB stays down through end of timeline",
    expectedFiringRules: ["db_health_down"],
    forbiddenFiringRules: ["db_health_down"],
    samples: [createHealthySnapshot(t0), unhealthy],
  });

  assert.equal(result.passed, false);
  assert.deepEqual(result.unexpectedForbiddenRules, ["db_health_down"]);
  assert.deepEqual(result.unrecoveredRules, ["db_health_down"]);
});

test("low-volume HTTP and mail windows do not false-positive on small denominators", () => {
  const evaluator = new AlertEvaluator(DEFAULT_ALERT_RULES);
  const snap = createHealthySnapshot(1_750_000_000_000);
  snap.http.totalRequests = 5;
  snap.http.status5xxCount = 1; // 20%, but below 20-request floor
  snap.mail.attemptedCount = 3;
  snap.mail.failedCount = 1; // 33%, but below 10-attempt floor

  assert.deepEqual(evaluator.ingest(snap), []);
  assert.deepEqual(evaluator.getFiringRuleIds(), []);
});
