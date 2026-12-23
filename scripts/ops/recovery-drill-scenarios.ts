/**
 * Executable operational recovery drill scenarios (#331).
 *
 * Simulates 6 realistic production degradation and recovery trajectories
 * through the stateful hysteresis AlertEvaluator:
 *   1. HTTP 5xx burn-rate spike & rollback recovery
 *   2. Transactional outbox backlog age + dead-letter surge & drain
 *   3. Primary database health flap & reconnect recovery
 *   4. Mail delivery failure degradation & relay recovery
 *   5. Durable Notion import worker dead-letter & queue stall recovery
 *   6. Multi-fault cascading incident (HTTP 5xx + outbox dead-letter + DB latency)
 *
 * Verifies hysteresis semantics: baseline stays silent, sustained faults
 * transition to `firing`, and sustained healthy samples resolve cleanly.
 */

import {
  AlertEvaluator,
  DEFAULT_ALERT_RULES,
  createHealthySnapshot,
  type AlertTransition,
  type TelemetrySnapshot,
} from "./alert-rules.ts";

export type RecoveryDrillScenarioId =
  | "http-5xx-burn-spike"
  | "outbox-backlog-and-dead-letter"
  | "database-health-flap"
  | "mail-delivery-degradation"
  | "notion-import-stall-and-dead-letter"
  | "cascading-multi-fault";

export type RecoveryDrillStep = Readonly<{
  phase: "baseline" | "fault" | "recovered";
  sampleIndex: number;
  snapshot: TelemetrySnapshot;
  transitions: readonly AlertTransition[];
  firingRuleIds: readonly string[];
}>;

export type RecoveryDrillScenario = Readonly<{
  scenarioId: RecoveryDrillScenarioId;
  title: string;
  runbookRef: string;
  runbookStep: string;
  expectedFaultRuleIds: readonly string[];
  baselineSamples: readonly TelemetrySnapshot[];
  faultSamples: readonly TelemetrySnapshot[];
  recoveredSamples: readonly TelemetrySnapshot[];
}>;

export type RecoveryDrillTranscript = Readonly<{
  scenarioId: RecoveryDrillScenarioId;
  title: string;
  runbookRef: string;
  runbookStep: string;
  expectedFaultRuleIds: readonly string[];
  peakFiringRuleIds: readonly string[];
  finalFiringRuleIds: readonly string[];
  steps: readonly RecoveryDrillStep[];
  passed: boolean;
  failureReason: string | null;
}>;

export type RecoveryDrillSuiteReport = Readonly<{
  executedAt: string;
  totalScenarios: number;
  passedScenarios: number;
  failedScenarios: number;
  allPassed: boolean;
  transcripts: readonly RecoveryDrillTranscript[];
}>;

const BASE_TIMESTAMP_MS = Date.parse("2026-12-23T04:00:00.000Z");
const STEP_INTERVAL_MS = 60_000;

function sampleAt(
  stepOffset: number,
  mutate?: (snapshot: TelemetrySnapshot) => void,
): TelemetrySnapshot {
  const snapshot = createHealthySnapshot(
    BASE_TIMESTAMP_MS + stepOffset * STEP_INTERVAL_MS,
  );
  if (mutate) {
    mutate(snapshot);
  }
  return snapshot;
}

export function buildRecoveryDrillSuite(): readonly RecoveryDrillScenario[] {
  return Object.freeze([
    {
      scenarioId: "http-5xx-burn-spike",
      title: "HTTP 5xx 异常激增与版本回滚恢复演练",
      runbookRef: "docs/operations/observability.md#http-5xx",
      runbookStep:
        "核对 /api/v1/health 版本号、检查上游错误日志并执行镜像回滚，确认连续 2 个采样窗口恢复正常。",
      expectedFaultRuleIds: ["http_5xx_burn_rate"],
      baselineSamples: [sampleAt(0), sampleAt(1)],
      faultSamples: [
        sampleAt(2, (s) => {
          s.http.totalRequests = 200;
          s.http.status5xxCount = 12;
          s.http.p95LatencyMs = 410;
        }),
        sampleAt(3, (s) => {
          s.http.totalRequests = 220;
          s.http.status5xxCount = 15;
          s.http.p95LatencyMs = 460;
        }),
      ],
      recoveredSamples: [sampleAt(4), sampleAt(5)],
    },
    {
      scenarioId: "outbox-backlog-and-dead-letter",
      title: "Outbox 队列积压与死信排空演练",
      runbookRef: "docs/operations/observability.md#outbox",
      runbookStep:
        "重启 notification-drain worker、核查死信失败原因并在确认下游恢复后执行边界重放。",
      expectedFaultRuleIds: ["outbox_dead_letters", "outbox_backlog_age"],
      baselineSamples: [sampleAt(0)],
      faultSamples: [
        sampleAt(1, (s) => {
          s.outbox.pendingCount = 140;
          s.outbox.oldestPendingAgeMs = 420_000;
          s.outbox.deadLetterCount = 3;
        }),
        sampleAt(2, (s) => {
          s.outbox.pendingCount = 185;
          s.outbox.oldestPendingAgeMs = 540_000;
          s.outbox.deadLetterCount = 5;
        }),
      ],
      recoveredSamples: [sampleAt(3), sampleAt(4)],
    },
    {
      scenarioId: "database-health-flap",
      title: "主数据库失活与连接恢复演练",
      runbookRef: "docs/operations/observability.md#database",
      runbookStep:
        "核查 SQLite 磁盘与文件锁或 PostgreSQL 连接池健康度，恢复后观察连续 2 个探针窗口。",
      expectedFaultRuleIds: ["db_health_down"],
      baselineSamples: [sampleAt(0)],
      faultSamples: [
        sampleAt(1, (s) => {
          s.database.healthy = false;
          s.database.p95QueryMs = 180;
        }),
      ],
      recoveredSamples: [sampleAt(2), sampleAt(3)],
    },
    {
      scenarioId: "mail-delivery-degradation",
      title: "事务邮件投递失败率告警与中继恢复演练",
      runbookRef: "docs/operations/observability.md#mail",
      runbookStep:
        "核查 SMTP 中继配额与鉴权状态，必要时切换 MAIL_ENABLED 降级提示并等待恢复。",
      expectedFaultRuleIds: ["mail_failure_rate"],
      baselineSamples: [sampleAt(0)],
      faultSamples: [
        sampleAt(1, (s) => {
          s.mail.attemptedCount = 30;
          s.mail.failedCount = 9;
        }),
        sampleAt(2, (s) => {
          s.mail.attemptedCount = 35;
          s.mail.failedCount = 12;
        }),
      ],
      recoveredSamples: [sampleAt(3), sampleAt(4)],
    },
    {
      scenarioId: "notion-import-stall-and-dead-letter",
      title: "持久化 Notion 导入队列停滞与死信恢复演练",
      runbookRef: "docs/operations/observability.md#notion-import",
      runbookStep:
        "运行 notion-import-reconciler 回收过期租约，核查 dead_letter 错误并按批次限流重排队。",
      expectedFaultRuleIds: [
        "notion_import_dead_letter",
        "notion_import_queue_stall",
      ],
      baselineSamples: [sampleAt(0)],
      faultSamples: [
        sampleAt(1, (s) => {
          s.notionImport.queuedCount = 6;
          s.notionImport.oldestQueuedAgeMs = 720_000;
          s.notionImport.deadLetterCount = 2;
        }),
        sampleAt(2, (s) => {
          s.notionImport.queuedCount = 8;
          s.notionImport.oldestQueuedAgeMs = 840_000;
          s.notionImport.deadLetterCount = 2;
        }),
      ],
      recoveredSamples: [sampleAt(3), sampleAt(4)],
    },
    {
      scenarioId: "cascading-multi-fault",
      title: "多故障并发（HTTP 5xx + DB 慢查询 + Outbox 死信）分级演练",
      runbookRef: "docs/operations/observability.md#http-5xx",
      runbookStep:
        "优先响应 page 级别告警（HTTP 5xx / Outbox 死信），再排查 DB p95 慢查询并验证全局恢复。",
      expectedFaultRuleIds: [
        "http_5xx_burn_rate",
        "db_latency_p95_high",
        "outbox_dead_letters",
      ],
      baselineSamples: [sampleAt(0)],
      faultSamples: [
        sampleAt(1, (s) => {
          s.http.totalRequests = 150;
          s.http.status5xxCount = 14;
          s.database.p95QueryMs = 390;
          s.outbox.deadLetterCount = 2;
        }),
        sampleAt(2, (s) => {
          s.http.totalRequests = 160;
          s.http.status5xxCount = 18;
          s.database.p95QueryMs = 440;
          s.outbox.deadLetterCount = 3;
        }),
      ],
      recoveredSamples: [sampleAt(3), sampleAt(4)],
    },
  ]);
}

export function runRecoveryDrillScenario(
  scenario: RecoveryDrillScenario,
): RecoveryDrillTranscript {
  const evaluator = new AlertEvaluator(DEFAULT_ALERT_RULES);
  const steps: RecoveryDrillStep[] = [];
  let sampleIndex = 0;

  let baselineFired: string[] = [];
  for (const snapshot of scenario.baselineSamples) {
    const transitions = evaluator.ingest(snapshot);
    const firingRuleIds = evaluator.getFiringRuleIds();
    if (firingRuleIds.length > 0 && baselineFired.length === 0) {
      baselineFired = [...firingRuleIds];
    }
    steps.push(
      Object.freeze({
        phase: "baseline",
        sampleIndex: sampleIndex++,
        snapshot,
        transitions: Object.freeze(transitions),
        firingRuleIds: Object.freeze(firingRuleIds),
      }),
    );
  }

  const peakFiringSet = new Set<string>();
  for (const snapshot of scenario.faultSamples) {
    const transitions = evaluator.ingest(snapshot);
    const firingRuleIds = evaluator.getFiringRuleIds();
    for (const id of firingRuleIds) {
      peakFiringSet.add(id);
    }
    steps.push(
      Object.freeze({
        phase: "fault",
        sampleIndex: sampleIndex++,
        snapshot,
        transitions: Object.freeze(transitions),
        firingRuleIds: Object.freeze(firingRuleIds),
      }),
    );
  }

  let finalFiringRuleIds: string[] = [];
  for (const snapshot of scenario.recoveredSamples) {
    const transitions = evaluator.ingest(snapshot);
    finalFiringRuleIds = evaluator.getFiringRuleIds();
    steps.push(
      Object.freeze({
        phase: "recovered",
        sampleIndex: sampleIndex++,
        snapshot,
        transitions: Object.freeze(transitions),
        firingRuleIds: Object.freeze(finalFiringRuleIds),
      }),
    );
  }

  const missingFaultRules = scenario.expectedFaultRuleIds.filter(
    (id) => !peakFiringSet.has(id),
  );

  let failureReason: string | null = null;
  if (baselineFired.length > 0) {
    failureReason = `Baseline unexpectedly fired: ${baselineFired.join(", ")}`;
  } else if (missingFaultRules.length > 0) {
    failureReason = `Fault phase missed expected rules: ${missingFaultRules.join(", ")}`;
  } else if (finalFiringRuleIds.length > 0) {
    failureReason = `Recovered phase still firing: ${finalFiringRuleIds.join(", ")}`;
  }

  return Object.freeze({
    scenarioId: scenario.scenarioId,
    title: scenario.title,
    runbookRef: scenario.runbookRef,
    runbookStep: scenario.runbookStep,
    expectedFaultRuleIds: Object.freeze([...scenario.expectedFaultRuleIds]),
    peakFiringRuleIds: Object.freeze(Array.from(peakFiringSet)),
    finalFiringRuleIds: Object.freeze(finalFiringRuleIds),
    steps: Object.freeze(steps),
    passed: failureReason === null,
    failureReason,
  });
}

export function runRecoveryDrillSuite(
  nowIso: string = new Date().toISOString(),
): RecoveryDrillSuiteReport {
  const suite = buildRecoveryDrillSuite();
  const transcripts = suite.map(runRecoveryDrillScenario);
  const passedScenarios = transcripts.filter((t) => t.passed).length;

  return Object.freeze({
    executedAt: nowIso,
    totalScenarios: transcripts.length,
    passedScenarios,
    failedScenarios: transcripts.length - passedScenarios,
    allPassed: passedScenarios === transcripts.length,
    transcripts: Object.freeze(transcripts),
  });
}

export function formatRecoveryDrillMarkdown(
  report: RecoveryDrillSuiteReport,
): string {
  const lines: string[] = [
    `# Recovery Drill Suite Report (${report.executedAt})`,
    "",
    `- Scenarios: ${report.passedScenarios}/${report.totalScenarios} passed`,
    `- Overall: ${report.allPassed ? "PASS" : "FAIL"}`,
    "",
    "| Scenario | Expected Rules | Peak Firing | Final Firing | Status |",
    "| :--- | :--- | :--- | :--- | :--- |",
  ];

  for (const t of report.transcripts) {
    lines.push(
      `| \`${t.scenarioId}\` | ${t.expectedFaultRuleIds.join(", ")} | ${t.peakFiringRuleIds.join(", ") || "none"} | ${t.finalFiringRuleIds.join(", ") || "none"} | ${t.passed ? "PASS" : `FAIL (${t.failureReason})`} |`,
    );
  }

  return lines.join("\n");
}
