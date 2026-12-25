import { pathToFileURL } from "node:url";

import {
  AlertEvaluator,
  DEFAULT_ALERT_RULES,
  createHealthySnapshot,
  type AlertRule,
  type AlertTransition,
  type TelemetrySnapshot,
} from "./alert-rules.ts";

/**
 * Deterministic observability alert drill runner (issue #331).
 *
 * Replays synthetic incident timelines against `AlertEvaluator` to verify:
 *  - Hysteresis prevents single-sample blips from paging on-call.
 *  - Real incidents fire the exact expected alert rules.
 *  - Clean recovery transitions every firing alert to `resolved`.
 */

export type AlertDrillScenario = {
  id: string;
  name: string;
  description: string;
  /** Rule IDs that MUST enter `firing` during the incident window. */
  expectedFiringRules: readonly string[];
  /** Rule IDs that MUST NOT fire during this scenario. */
  forbiddenFiringRules?: readonly string[];
  /** Ordered telemetry samples replayed at 60s intervals. */
  samples: readonly TelemetrySnapshot[];
};

export type AlertDrillScenarioResult = {
  id: string;
  name: string;
  passed: boolean;
  firedRules: string[];
  resolvedRules: string[];
  missingExpectedRules: string[];
  unexpectedForbiddenRules: string[];
  unrecoveredRules: string[];
  transitions: AlertTransition[];
};

export type AlertDrillReport = {
  generatedAtIso: string;
  totalScenarios: number;
  passedScenarios: number;
  allPassed: boolean;
  scenarios: AlertDrillScenarioResult[];
};

function patchSnapshot(
  baseTimeMs: number,
  stepIndex: number,
  mutate: (snap: TelemetrySnapshot) => void,
): TelemetrySnapshot {
  const snap = createHealthySnapshot(baseTimeMs + stepIndex * 60_000);
  mutate(snap);
  return snap;
}

export function buildDefaultAlertDrillScenarios(
  baseTimeMs = 1_750_000_000_000,
): AlertDrillScenario[] {
  return [
    {
      id: "http-5xx-blip-and-burn",
      name: "HTTP 5xx Transient Blip Suppression + Sustained Burn",
      description:
        "Verifies a single-sample 5xx blip stays pending without paging, whereas two consecutive breaches fire `http_5xx_burn_rate` and recover after two healthy samples.",
      expectedFiringRules: ["http_5xx_burn_rate"],
      forbiddenFiringRules: ["db_health_down", "outbox_dead_letters"],
      samples: [
        // Step 0: healthy baseline
        patchSnapshot(baseTimeMs, 0, () => {}),
        // Step 1: transient single-sample blip (must not fire alone)
        patchSnapshot(baseTimeMs, 1, (s) => {
          s.http.totalRequests = 200;
          s.http.status5xxCount = 10; // 5%
        }),
        // Step 2: immediate recovery -> resets breach counter
        patchSnapshot(baseTimeMs, 2, () => {}),
        // Step 3 & 4: sustained 5xx incident (two consecutive samples) -> FIRES
        patchSnapshot(baseTimeMs, 3, (s) => {
          s.http.totalRequests = 300;
          s.http.status5xxCount = 15; // 5%
        }),
        patchSnapshot(baseTimeMs, 4, (s) => {
          s.http.totalRequests = 300;
          s.http.status5xxCount = 18; // 6%
        }),
        // Step 5 & 6: two healthy samples -> RESOLVES
        patchSnapshot(baseTimeMs, 5, () => {}),
        patchSnapshot(baseTimeMs, 6, () => {}),
      ],
    },
    {
      id: "database-outage-and-latency",
      name: "Database Outage & Query Latency Spike",
      description:
        "Simulates a primary database outage with elevated query p95 latency, ensuring immediate page firing and clean recovery.",
      expectedFiringRules: ["db_health_down", "db_latency_p95_high"],
      forbiddenFiringRules: ["mail_failure_rate"],
      samples: [
        patchSnapshot(baseTimeMs, 0, () => {}),
        patchSnapshot(baseTimeMs, 1, (s) => {
          s.database.healthy = false;
          s.database.p95QueryMs = 420;
        }),
        patchSnapshot(baseTimeMs, 2, (s) => {
          s.database.healthy = false;
          s.database.p95QueryMs = 510;
        }),
        patchSnapshot(baseTimeMs, 3, () => {}),
        patchSnapshot(baseTimeMs, 4, () => {}),
      ],
    },
    {
      id: "outbox-dead-letter-surge",
      name: "Transactional Outbox Backlog & Dead-Letter Surge",
      description:
        "Simulates worker stall causing outbox backlog age > 5m and dead-letter accumulation.",
      expectedFiringRules: ["outbox_dead_letters", "outbox_backlog_age"],
      samples: [
        patchSnapshot(baseTimeMs, 0, () => {}),
        patchSnapshot(baseTimeMs, 1, (s) => {
          s.outbox.pendingCount = 45;
          s.outbox.oldestPendingAgeMs = 360_000;
          s.outbox.deadLetterCount = 3;
        }),
        patchSnapshot(baseTimeMs, 2, (s) => {
          s.outbox.pendingCount = 52;
          s.outbox.oldestPendingAgeMs = 420_000;
          s.outbox.deadLetterCount = 4;
        }),
        patchSnapshot(baseTimeMs, 3, () => {}),
        patchSnapshot(baseTimeMs, 4, () => {}),
      ],
    },
    {
      id: "mail-delivery-degradation",
      name: "Transactional Mail Delivery Degradation",
      description:
        "Simulates upstream mail provider returning >10% failures across consecutive windows.",
      expectedFiringRules: ["mail_failure_rate"],
      forbiddenFiringRules: ["http_5xx_burn_rate"],
      samples: [
        patchSnapshot(baseTimeMs, 0, () => {}),
        patchSnapshot(baseTimeMs, 1, (s) => {
          s.mail.attemptedCount = 50;
          s.mail.failedCount = 9; // 18%
        }),
        patchSnapshot(baseTimeMs, 2, (s) => {
          s.mail.attemptedCount = 50;
          s.mail.failedCount = 12; // 24%
        }),
        patchSnapshot(baseTimeMs, 3, () => {}),
        patchSnapshot(baseTimeMs, 4, () => {}),
      ],
    },
    {
      id: "notion-import-worker-stall",
      name: "Durable Notion Import Dead-Letter & Queue Stall",
      description:
        "Simulates Notion import worker dead-lettering jobs and stalling queued work beyond 10 minutes.",
      expectedFiringRules: [
        "notion_import_dead_letter",
        "notion_import_queue_stall",
      ],
      samples: [
        patchSnapshot(baseTimeMs, 0, () => {}),
        patchSnapshot(baseTimeMs, 1, (s) => {
          s.notionImport.queuedCount = 6;
          s.notionImport.oldestQueuedAgeMs = 720_000;
          s.notionImport.deadLetterCount = 2;
        }),
        patchSnapshot(baseTimeMs, 2, (s) => {
          s.notionImport.queuedCount = 8;
          s.notionImport.oldestQueuedAgeMs = 780_000;
          s.notionImport.deadLetterCount = 2;
        }),
        patchSnapshot(baseTimeMs, 3, () => {}),
        patchSnapshot(baseTimeMs, 4, () => {}),
      ],
    },
    {
      id: "notion-worker-runtime-alerts",
      name: "Durable Notion Import Worker Backlog, Stuck Job & Abnormal Exit",
      description:
        "Verifies backlog, stuck/overdue lease, abnormal worker exit, and telemetry unavailable rules fire distinctly and resolve cleanly.",
      expectedFiringRules: [
        "notion_import_queue_backlog",
        "notion_import_job_stuck",
        "notion_import_worker_abnormal_exit",
        "notion_import_telemetry_unavailable",
      ],
      forbiddenFiringRules: ["http_5xx_burn_rate", "db_health_down"],
      samples: [
        patchSnapshot(baseTimeMs, 0, () => {}),
        patchSnapshot(baseTimeMs, 1, (s) => {
          s.notionImport.queuedCount = 30;
          s.notionImport.overdueLeasesCount = 2;
          s.notionImport.workerAbnormalExits = 1;
        }),
        patchSnapshot(baseTimeMs, 2, (s) => {
          s.notionImport.queuedCount = 32;
          s.notionImport.overdueLeasesCount = 2;
          s.notionImport.workerAbnormalExits = 1;
        }),
        patchSnapshot(baseTimeMs, 3, (s) => {
          s.notionImport.telemetryAvailable = false;
        }),
        patchSnapshot(baseTimeMs, 4, (s) => {
          s.notionImport.telemetryAvailable = false;
        }),
        patchSnapshot(baseTimeMs, 5, () => {}),
        patchSnapshot(baseTimeMs, 6, () => {}),
      ],
    },
    {
      id: "social-messaging-and-comment-degradation",
      name: "Social Messaging, Follow Graph & Comment Error Recovery",
      description:
        "Verifies sustained messaging, social graph, and comment mutation failures fire their ticket rules after 2 breached samples and recover cleanly.",
      expectedFiringRules: [
        "social_messaging_error_rate",
        "social_graph_error_spike",
        "social_comment_error_rate",
      ],
      forbiddenFiringRules: ["http_5xx_burn_rate", "db_health_down"],
      samples: [
        patchSnapshot(baseTimeMs, 0, () => {}),
        patchSnapshot(baseTimeMs, 1, (s) => {
          s.social = {
            messagingOperations: 100,
            messagingErrors: 12,
            socialGraphErrors: 8,
            commentMutations: 60,
            commentErrors: 6,
          };
        }),
        patchSnapshot(baseTimeMs, 2, (s) => {
          s.social = {
            messagingOperations: 100,
            messagingErrors: 14,
            socialGraphErrors: 9,
            commentMutations: 60,
            commentErrors: 7,
          };
        }),
        patchSnapshot(baseTimeMs, 3, () => {}),
        patchSnapshot(baseTimeMs, 4, () => {}),
      ],
    },
    {
      id: "publishing-discovery-and-newsletter-degradation",
      name: "Publishing Export, Discovery Search, Submissions SLA & Newsletter Breaker",
      description:
        "Verifies sustained EPUB export errors, discovery zero-result spikes, submissions SLA breaches, and newsletter circuit breaker trips fire and resolve cleanly.",
      expectedFiringRules: [
        "publishing_epub_export_error_rate",
        "discovery_zero_result_spike",
        "submissions_review_sla_breach_ratio",
        "newsletter_circuit_breaker_tripped",
      ],
      forbiddenFiringRules: ["http_5xx_burn_rate", "db_health_down"],
      samples: [
        patchSnapshot(baseTimeMs, 0, () => {}),
        patchSnapshot(baseTimeMs, 1, (s) => {
          s.publishing = {
            epubExportsTotal: 25,
            epubExportErrors: 4,
            searchQueriesTotal: 100,
            searchZeroResultCount: 34,
            activeSubmissionsCount: 20,
            slaBreachedSubmissionsCount: 5,
            newsletterCircuitBreakerTrips: 1,
          };
        }),
        patchSnapshot(baseTimeMs, 2, (s) => {
          s.publishing = {
            epubExportsTotal: 25,
            epubExportErrors: 5,
            searchQueriesTotal: 100,
            searchZeroResultCount: 38,
            activeSubmissionsCount: 20,
            slaBreachedSubmissionsCount: 6,
            newsletterCircuitBreakerTrips: 1,
          };
        }),
        patchSnapshot(baseTimeMs, 3, () => {}),
        patchSnapshot(baseTimeMs, 4, () => {}),
      ],
    },
  ];
}

export function runAlertDrillScenario(
  scenario: AlertDrillScenario,
  rules: readonly AlertRule[] = DEFAULT_ALERT_RULES,
): AlertDrillScenarioResult {
  const evaluator = new AlertEvaluator(rules);
  const firedSet = new Set<string>();
  const resolvedSet = new Set<string>();

  for (const sample of scenario.samples) {
    const transitions = evaluator.ingest(sample);
    for (const tr of transitions) {
      if (tr.currentState === "firing") firedSet.add(tr.ruleId);
      if (tr.currentState === "resolved") resolvedSet.add(tr.ruleId);
    }
  }

  const firedRules = Array.from(firedSet);
  const resolvedRules = Array.from(resolvedSet);
  const missingExpectedRules = scenario.expectedFiringRules.filter(
    (id) => !firedSet.has(id),
  );
  const unexpectedForbiddenRules = (scenario.forbiddenFiringRules ?? []).filter(
    (id) => firedSet.has(id),
  );
  const unrecoveredRules = evaluator.getFiringRuleIds();

  const passed =
    missingExpectedRules.length === 0 &&
    unexpectedForbiddenRules.length === 0 &&
    unrecoveredRules.length === 0;

  return {
    id: scenario.id,
    name: scenario.name,
    passed,
    firedRules,
    resolvedRules,
    missingExpectedRules,
    unexpectedForbiddenRules,
    unrecoveredRules,
    transitions: [...evaluator.getHistory()],
  };
}

export function runAlertDrills(
  scenarios: readonly AlertDrillScenario[] = buildDefaultAlertDrillScenarios(),
  rules: readonly AlertRule[] = DEFAULT_ALERT_RULES,
  nowIso = new Date().toISOString(),
): AlertDrillReport {
  const results = scenarios.map((sc) => runAlertDrillScenario(sc, rules));
  const passedScenarios = results.filter((r) => r.passed).length;
  return {
    generatedAtIso: nowIso,
    totalScenarios: results.length,
    passedScenarios,
    allPassed: passedScenarios === results.length,
    scenarios: results,
  };
}

export function formatAlertDrillMarkdown(report: AlertDrillReport): string {
  const lines: string[] = [
    "# Observability Alert Drill Report",
    "",
    `- Generated: ${report.generatedAtIso}`,
    `- Outcome: ${report.allPassed ? "PASS" : "FAIL"} (${report.passedScenarios}/${report.totalScenarios} scenarios)`,
    "",
    "| Scenario | Status | Fired Rules | Resolved Rules |",
    "| --- | --- | --- | --- |",
  ];
  for (const sc of report.scenarios) {
    lines.push(
      `| ${sc.name} | ${sc.passed ? "PASS" : "FAIL"} | ${sc.firedRules.join(", ") || "none"} | ${sc.resolvedRules.join(", ") || "none"} |`,
    );
  }
  return lines.join("\n") + "\n";
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const report = runAlertDrills();
  process.stdout.write(formatAlertDrillMarkdown(report));
  if (!report.allPassed) {
    process.exitCode = 1;
  }
}
