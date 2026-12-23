import assert from "node:assert/strict";
import test from "node:test";
import {
  buildRecoveryDrillSuite,
  formatRecoveryDrillMarkdown,
  runRecoveryDrillScenario,
  runRecoveryDrillSuite,
} from "./recovery-drill-scenarios.ts";

test("all 6 built-in recovery drill scenarios fire expected rules and recover cleanly", () => {
  const report = runRecoveryDrillSuite("2026-12-23T05:00:00.000Z");

  assert.equal(report.totalScenarios, 6);
  assert.equal(report.passedScenarios, 6);
  assert.equal(report.failedScenarios, 0);
  assert.equal(report.allPassed, true);

  for (const transcript of report.transcripts) {
    assert.equal(
      transcript.passed,
      true,
      `${transcript.scenarioId} failed: ${transcript.failureReason}`,
    );
    assert.equal(transcript.finalFiringRuleIds.length, 0);
    for (const expectedId of transcript.expectedFaultRuleIds) {
      assert.ok(
        transcript.peakFiringRuleIds.includes(expectedId),
        `Expected ${expectedId} to fire in ${transcript.scenarioId}`,
      );
    }
  }
});

test("recovery drill catches incomplete recovery when recovered samples remain degraded", () => {
  const [httpScenario] = buildRecoveryDrillSuite();
  assert.ok(httpScenario);

  const broken = {
    ...httpScenario,
    recoveredSamples: httpScenario.faultSamples,
  };

  const transcript = runRecoveryDrillScenario(broken);
  assert.equal(transcript.passed, false);
  assert.match(transcript.failureReason ?? "", /Recovered phase still firing/);
  assert.ok(transcript.finalFiringRuleIds.includes("http_5xx_burn_rate"));
});

test("recovery drill catches fault hysteresis miss when fault duration is too short", () => {
  const [httpScenario] = buildRecoveryDrillSuite();
  assert.ok(httpScenario);

  const singleSampleFault = {
    ...httpScenario,
    faultSamples: httpScenario.faultSamples.slice(0, 1),
  };

  const transcript = runRecoveryDrillScenario(singleSampleFault);
  assert.equal(transcript.passed, false);
  assert.match(
    transcript.failureReason ?? "",
    /Fault phase missed expected rules/,
  );
});

test("formatRecoveryDrillMarkdown renders a concise summary table", () => {
  const report = runRecoveryDrillSuite("2026-12-23T05:00:00.000Z");
  const md = formatRecoveryDrillMarkdown(report);

  assert.match(md, /6\/6 passed/);
  assert.match(md, /Overall: PASS/);
  assert.match(md, /notion-import-stall-and-dead-letter/);
  assert.match(md, /cascading-multi-fault/);
});
