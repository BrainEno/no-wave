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

test("social alert rules fire after 2 breached samples and resolve after 2 healthy samples", () => {
  const evaluator = new AlertEvaluator(DEFAULT_ALERT_RULES);
  const base = 1_750_000_000_000;

  const s0 = createHealthySnapshot(base);
  assert.equal(evaluator.ingest(s0).length, 0);

  const degraded1 = createHealthySnapshot(base + 60_000);
  degraded1.social = {
    messagingOperations: 50,
    messagingErrors: 5,
    socialGraphErrors: 6,
    commentMutations: 40,
    commentErrors: 4,
  };
  evaluator.ingest(degraded1);
  assert.deepEqual(evaluator.getFiringRuleIds(), []);

  const degraded2 = createHealthySnapshot(base + 120_000);
  degraded2.social = {
    messagingOperations: 50,
    messagingErrors: 6,
    socialGraphErrors: 7,
    commentMutations: 40,
    commentErrors: 5,
  };
  evaluator.ingest(degraded2);
  const firing = new Set(evaluator.getFiringRuleIds());
  assert.ok(firing.has("social_messaging_error_rate"));
  assert.ok(firing.has("social_graph_error_spike"));
  assert.ok(firing.has("social_comment_error_rate"));

  evaluator.ingest(createHealthySnapshot(base + 180_000));
  evaluator.ingest(createHealthySnapshot(base + 240_000));
  assert.deepEqual(evaluator.getFiringRuleIds(), []);
});

test("default alert drill suite includes social degradation scenario and passes 100%", () => {
  const scenarios = buildDefaultAlertDrillScenarios();
  assert.ok(
    scenarios.some((s) => s.id === "social-messaging-and-comment-degradation"),
  );
  const report = runAlertDrills(scenarios, DEFAULT_ALERT_RULES);
  assert.equal(report.allPassed, true);
  assert.equal(report.passedScenarios, report.totalScenarios);
});
