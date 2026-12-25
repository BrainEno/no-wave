/**
 * Executable observability alert rules and stateful hysteresis evaluator (issue #331).
 *
 * Encodes the alert thresholds and burn-rate semantics for No-Wave API,
 * persistence, mail delivery, and durable Notion import workers so alert
 * drills can run deterministically in CI and during pre-release checks.
 */

export type AlertSeverity = "page" | "ticket" | "info";
export type AlertState = "ok" | "pending" | "firing" | "resolved";

export type TelemetrySnapshot = {
  timestampMs: number;
  http: {
    totalRequests: number;
    status5xxCount: number;
    p95LatencyMs: number;
  };
  database: {
    healthy: boolean;
    p95QueryMs: number;
  };
  outbox: {
    pendingCount: number;
    oldestPendingAgeMs: number;
    deadLetterCount: number;
  };
  mail: {
    attemptedCount: number;
    failedCount: number;
  };
  notionImport: {
    queuedCount: number;
    oldestQueuedAgeMs: number;
    deadLetterCount: number;
    longestRunningAgeMs?: number;
    overdueLeasesCount?: number;
    workerAbnormalExits?: number;
    telemetryAvailable?: boolean;
  };
  social?: {
    messagingOperations: number;
    messagingErrors: number;
    socialGraphErrors: number;
    commentMutations: number;
    commentErrors: number;
  };
  publishing?: {
    epubExportsTotal: number;
    epubExportErrors: number;
    searchQueriesTotal: number;
    searchZeroResultCount: number;
    activeSubmissionsCount: number;
    slaBreachedSubmissionsCount: number;
    newsletterCircuitBreakerTrips: number;
  };
};

export type AlertRuleEvaluation = {
  breached: boolean;
  observedValue: number;
  threshold: number;
  unit: string;
  summary: string;
};

export type AlertRule = {
  id: string;
  title: string;
  severity: AlertSeverity;
  /** Number of consecutive breached samples required to transition pending -> firing. */
  forSamples: number;
  /** Number of consecutive healthy samples required to clear a firing alert. */
  resolveSamples: number;
  runbookRef: string;
  evaluate: (snapshot: TelemetrySnapshot) => AlertRuleEvaluation;
};

export type AlertTransition = {
  ruleId: string;
  title: string;
  severity: AlertSeverity;
  previousState: AlertState;
  currentState: AlertState;
  timestampMs: number;
  observedValue: number;
  threshold: number;
  unit: string;
  summary: string;
  runbookRef: string;
};

export type AlertRuleStatus = {
  ruleId: string;
  title: string;
  severity: AlertSeverity;
  state: AlertState;
  consecutiveBreaches: number;
  consecutiveHealthy: number;
  lastEvaluation: AlertRuleEvaluation | null;
  lastTransitionAtMs: number | null;
};

export function createHealthySnapshot(timestampMs: number): TelemetrySnapshot {
  return {
    timestampMs,
    http: { totalRequests: 250, status5xxCount: 0, p95LatencyMs: 85 },
    database: { healthy: true, p95QueryMs: 12 },
    outbox: { pendingCount: 2, oldestPendingAgeMs: 5_000, deadLetterCount: 0 },
    mail: { attemptedCount: 40, failedCount: 0 },
    notionImport: {
      queuedCount: 0,
      oldestQueuedAgeMs: 0,
      deadLetterCount: 0,
      longestRunningAgeMs: 0,
      overdueLeasesCount: 0,
      workerAbnormalExits: 0,
      telemetryAvailable: true,
    },
    social: {
      messagingOperations: 120,
      messagingErrors: 0,
      socialGraphErrors: 0,
      commentMutations: 80,
      commentErrors: 0,
    },
    publishing: {
      epubExportsTotal: 25,
      epubExportErrors: 0,
      searchQueriesTotal: 400,
      searchZeroResultCount: 18,
      activeSubmissionsCount: 30,
      slaBreachedSubmissionsCount: 0,
      newsletterCircuitBreakerTrips: 0,
    },
  };
}

export const DEFAULT_ALERT_RULES: readonly AlertRule[] = [
  {
    id: "http_5xx_burn_rate",
    title: "API 5xx Error Rate Exceeds SLO Burn Threshold",
    severity: "page",
    forSamples: 2,
    resolveSamples: 2,
    runbookRef: "docs/operations/observability.md#http-5xx",
    evaluate(snapshot) {
      const rate =
        snapshot.http.totalRequests >= 20
          ? snapshot.http.status5xxCount / snapshot.http.totalRequests
          : 0;
      const threshold = 0.02;
      return {
        breached: rate > threshold,
        observedValue: Number((rate * 100).toFixed(2)),
        threshold: threshold * 100,
        unit: "%",
        summary: `5xx rate ${(rate * 100).toFixed(2)}% (${snapshot.http.status5xxCount}/${snapshot.http.totalRequests})`,
      };
    },
  },
  {
    id: "db_health_down",
    title: "Primary Database Unreachable",
    severity: "page",
    forSamples: 1,
    resolveSamples: 2,
    runbookRef: "docs/operations/observability.md#database",
    evaluate(snapshot) {
      return {
        breached: !snapshot.database.healthy,
        observedValue: snapshot.database.healthy ? 1 : 0,
        threshold: 1,
        unit: "bool",
        summary: snapshot.database.healthy
          ? "Database healthy"
          : "Database health check failed",
      };
    },
  },
  {
    id: "db_latency_p95_high",
    title: "Database Query p95 Latency Elevated",
    severity: "ticket",
    forSamples: 2,
    resolveSamples: 2,
    runbookRef: "docs/operations/observability.md#database-latency",
    evaluate(snapshot) {
      const threshold = 250;
      return {
        breached: snapshot.database.p95QueryMs > threshold,
        observedValue: snapshot.database.p95QueryMs,
        threshold,
        unit: "ms",
        summary: `DB p95 query latency ${snapshot.database.p95QueryMs}ms`,
      };
    },
  },
  {
    id: "outbox_dead_letters",
    title: "Transactional Outbox Dead-Letter Accumulation",
    severity: "page",
    forSamples: 1,
    resolveSamples: 1,
    runbookRef: "docs/operations/observability.md#outbox",
    evaluate(snapshot) {
      const threshold = 1;
      return {
        breached: snapshot.outbox.deadLetterCount >= threshold,
        observedValue: snapshot.outbox.deadLetterCount,
        threshold,
        unit: "jobs",
        summary: `${snapshot.outbox.deadLetterCount} outbox dead-letter items`,
      };
    },
  },
  {
    id: "outbox_backlog_age",
    title: "Transactional Outbox Backlog Age Exceeded",
    severity: "ticket",
    forSamples: 2,
    resolveSamples: 1,
    runbookRef: "docs/operations/observability.md#outbox",
    evaluate(snapshot) {
      const threshold = 300_000; // 5 minutes
      return {
        breached: snapshot.outbox.oldestPendingAgeMs > threshold,
        observedValue: snapshot.outbox.oldestPendingAgeMs,
        threshold,
        unit: "ms",
        summary: `Oldest pending outbox item ${Math.round(snapshot.outbox.oldestPendingAgeMs / 1000)}s old`,
      };
    },
  },
  {
    id: "mail_failure_rate",
    title: "Transactional Mail Delivery Failure Rate High",
    severity: "ticket",
    forSamples: 2,
    resolveSamples: 2,
    runbookRef: "docs/operations/observability.md#mail",
    evaluate(snapshot) {
      const rate =
        snapshot.mail.attemptedCount >= 10
          ? snapshot.mail.failedCount / snapshot.mail.attemptedCount
          : 0;
      const threshold = 0.1;
      return {
        breached: rate > threshold,
        observedValue: Number((rate * 100).toFixed(2)),
        threshold: threshold * 100,
        unit: "%",
        summary: `Mail failure rate ${(rate * 100).toFixed(2)}% (${snapshot.mail.failedCount}/${snapshot.mail.attemptedCount})`,
      };
    },
  },
  {
    id: "notion_import_dead_letter",
    title: "Durable Notion Import Dead-Letter Jobs Present",
    severity: "ticket",
    forSamples: 1,
    resolveSamples: 1,
    runbookRef: "docs/operations/observability.md#notion-import",
    evaluate(snapshot) {
      const threshold = 1;
      return {
        breached: snapshot.notionImport.deadLetterCount >= threshold,
        observedValue: snapshot.notionImport.deadLetterCount,
        threshold,
        unit: "jobs",
        summary: `${snapshot.notionImport.deadLetterCount} Notion import jobs in dead_letter`,
      };
    },
  },
  {
    id: "notion_import_queue_stall",
    title: "Durable Notion Import Queue Stalled",
    severity: "ticket",
    forSamples: 2,
    resolveSamples: 1,
    runbookRef: "docs/operations/observability.md#notion-import",
    evaluate(snapshot) {
      const threshold = 600_000; // 10 minutes
      return {
        breached:
          snapshot.notionImport.queuedCount > 0 &&
          snapshot.notionImport.oldestQueuedAgeMs > threshold,
        observedValue: snapshot.notionImport.oldestQueuedAgeMs,
        threshold,
        unit: "ms",
        summary: `Oldest queued Notion import job ${Math.round(snapshot.notionImport.oldestQueuedAgeMs / 1000)}s old`,
      };
    },
  },
  {
    id: "notion_import_queue_backlog",
    title: "Durable Notion Import Queue Backlog High",
    severity: "ticket",
    forSamples: 2,
    resolveSamples: 1,
    runbookRef: "docs/operations/notion-import-jobs.md#monitoring-and-alerts",
    evaluate(snapshot) {
      const threshold = 25;
      return {
        breached:
          snapshot.notionImport.telemetryAvailable !== false &&
          snapshot.notionImport.queuedCount >= threshold,
        observedValue: snapshot.notionImport.queuedCount,
        threshold,
        unit: "jobs",
        summary: `${snapshot.notionImport.queuedCount} Notion import jobs queued`,
      };
    },
  },
  {
    id: "notion_import_job_stuck",
    title: "Durable Notion Import Job Stuck or Lease Overdue",
    severity: "page",
    forSamples: 2,
    resolveSamples: 1,
    runbookRef: "docs/operations/notion-import-jobs.md#monitoring-and-alerts",
    evaluate(snapshot) {
      const longestRunning = snapshot.notionImport.longestRunningAgeMs ?? 0;
      const overdueLeases = snapshot.notionImport.overdueLeasesCount ?? 0;
      const threshold = 180_000; // 3 minutes
      const breached =
        snapshot.notionImport.telemetryAvailable !== false &&
        (overdueLeases >= 1 || longestRunning > threshold);
      return {
        breached,
        observedValue: overdueLeases >= 1 ? overdueLeases : longestRunning,
        threshold: overdueLeases >= 1 ? 1 : threshold,
        unit: overdueLeases >= 1 ? "leases" : "ms",
        summary:
          overdueLeases >= 1
            ? `${overdueLeases} overdue Notion import lease(s)`
            : `Longest running Notion import job ${Math.round(longestRunning / 1000)}s`,
      };
    },
  },
  {
    id: "notion_import_worker_abnormal_exit",
    title: "Durable Notion Import Worker Abnormal Exit",
    severity: "page",
    forSamples: 1,
    resolveSamples: 1,
    runbookRef: "docs/operations/notion-import-jobs.md#monitoring-and-alerts",
    evaluate(snapshot) {
      const exits = snapshot.notionImport.workerAbnormalExits ?? 0;
      return {
        breached: exits >= 1,
        observedValue: exits,
        threshold: 1,
        unit: "exits",
        summary: `${exits} abnormal Notion import worker exit(s)`,
      };
    },
  },
  {
    id: "notion_import_telemetry_unavailable",
    title: "Durable Notion Import Telemetry Unavailable",
    severity: "ticket",
    forSamples: 2,
    resolveSamples: 1,
    runbookRef: "docs/operations/notion-import-jobs.md#monitoring-and-alerts",
    evaluate(snapshot) {
      const unavailable = snapshot.notionImport.telemetryAvailable === false;
      return {
        breached: unavailable,
        observedValue: unavailable ? 0 : 1,
        threshold: 1,
        unit: "bool",
        summary: unavailable
          ? "Notion import telemetry collection failed (unavailable, not zero)"
          : "Notion import telemetry available",
      };
    },
  },
  {
    id: "social_messaging_error_rate",
    title: "Messaging API Error Rate Elevated",
    severity: "ticket",
    forSamples: 2,
    resolveSamples: 2,
    runbookRef:
      "docs/operations/api-observability.md#social-and-messaging-metrics",
    evaluate: (snapshot) => {
      const social = snapshot.social;
      if (!social || social.messagingOperations < 10) {
        return {
          breached: false,
          observedValue: 0,
          threshold: 5,
          unit: "%",
          summary:
            "Messaging traffic below minimum error-rate evaluation floor.",
        };
      }
      const ratePct =
        (social.messagingErrors / social.messagingOperations) * 100;
      return {
        breached: ratePct >= 5,
        observedValue: Math.round(ratePct * 100) / 100,
        threshold: 5,
        unit: "%",
        summary: `Messaging error rate ${ratePct.toFixed(2)}% (${social.messagingErrors}/${social.messagingOperations}).`,
      };
    },
  },
  {
    id: "social_graph_error_spike",
    title: "Social Follow Graph Error Spike",
    severity: "ticket",
    forSamples: 2,
    resolveSamples: 2,
    runbookRef:
      "docs/operations/api-observability.md#social-and-messaging-metrics",
    evaluate: (snapshot) => {
      const errors = snapshot.social?.socialGraphErrors ?? 0;
      return {
        breached: errors >= 5,
        observedValue: errors,
        threshold: 5,
        unit: "errors",
        summary: `Social graph errors in window: ${errors}.`,
      };
    },
  },
  {
    id: "social_comment_error_rate",
    title: "Article Comment Mutation Error Rate Elevated",
    severity: "ticket",
    forSamples: 2,
    resolveSamples: 2,
    runbookRef:
      "docs/operations/api-observability.md#social-and-messaging-metrics",
    evaluate: (snapshot) => {
      const social = snapshot.social;
      if (!social || social.commentMutations < 10) {
        return {
          breached: false,
          observedValue: 0,
          threshold: 5,
          unit: "%",
          summary: "Comment mutation traffic below minimum evaluation floor.",
        };
      }
      const ratePct = (social.commentErrors / social.commentMutations) * 100;
      return {
        breached: ratePct >= 5,
        observedValue: Math.round(ratePct * 100) / 100,
        threshold: 5,
        unit: "%",
        summary: `Comment error rate ${ratePct.toFixed(2)}% (${social.commentErrors}/${social.commentMutations}).`,
      };
    },
  },
  {
    id: "publishing_epub_export_error_rate",
    title: "EPUB & Monograph Export Failure Rate Elevated",
    severity: "ticket",
    forSamples: 2,
    resolveSamples: 2,
    runbookRef:
      "docs/operations/publishing-and-discovery-runbook.md#epub-export-failures",
    evaluate: (snapshot) => {
      const pub = snapshot.publishing;
      if (!pub || pub.epubExportsTotal < 10) {
        return {
          breached: false,
          observedValue: 0,
          threshold: 5,
          unit: "%",
          summary: "EPUB export volume below minimum evaluation floor.",
        };
      }
      const ratePct = (pub.epubExportErrors / pub.epubExportsTotal) * 100;
      return {
        breached: ratePct >= 5,
        observedValue: Math.round(ratePct * 100) / 100,
        threshold: 5,
        unit: "%",
        summary: `EPUB export error rate ${ratePct.toFixed(2)}% (${pub.epubExportErrors}/${pub.epubExportsTotal}).`,
      };
    },
  },
  {
    id: "discovery_zero_result_spike",
    title: "Literary Discovery Search Zero-Result Ratio Spike",
    severity: "ticket",
    forSamples: 2,
    resolveSamples: 2,
    runbookRef:
      "docs/operations/publishing-and-discovery-runbook.md#search-zero-result-spike",
    evaluate: (snapshot) => {
      const pub = snapshot.publishing;
      if (!pub || pub.searchQueriesTotal < 25) {
        return {
          breached: false,
          observedValue: 0,
          threshold: 25,
          unit: "%",
          summary: "Discovery query volume below minimum evaluation floor.",
        };
      }
      const ratePct =
        (pub.searchZeroResultCount / pub.searchQueriesTotal) * 100;
      return {
        breached: ratePct >= 25,
        observedValue: Math.round(ratePct * 100) / 100,
        threshold: 25,
        unit: "%",
        summary: `Discovery zero-result ratio ${ratePct.toFixed(2)}% (${pub.searchZeroResultCount}/${pub.searchQueriesTotal}).`,
      };
    },
  },
  {
    id: "submissions_review_sla_breach_ratio",
    title: "Editorial Submissions 60-Day Review SLA Breach Ratio High",
    severity: "ticket",
    forSamples: 2,
    resolveSamples: 2,
    runbookRef:
      "docs/operations/publishing-and-discovery-runbook.md#submissions-sla-breach",
    evaluate: (snapshot) => {
      const pub = snapshot.publishing;
      if (!pub || pub.activeSubmissionsCount < 5) {
        return {
          breached: false,
          observedValue: 0,
          threshold: 15,
          unit: "%",
          summary: "Active submissions below minimum SLA evaluation floor.",
        };
      }
      const ratePct =
        (pub.slaBreachedSubmissionsCount / pub.activeSubmissionsCount) * 100;
      return {
        breached: ratePct >= 15,
        observedValue: Math.round(ratePct * 100) / 100,
        threshold: 15,
        unit: "%",
        summary: `Submissions SLA breach ratio ${ratePct.toFixed(2)}% (${pub.slaBreachedSubmissionsCount}/${pub.activeSubmissionsCount}).`,
      };
    },
  },
  {
    id: "newsletter_circuit_breaker_tripped",
    title: "Newsletter Deliverability Circuit Breaker Tripped",
    severity: "page",
    forSamples: 1,
    resolveSamples: 2,
    runbookRef:
      "docs/operations/publishing-and-discovery-runbook.md#newsletter-circuit-breaker",
    evaluate: (snapshot) => {
      const trips = snapshot.publishing?.newsletterCircuitBreakerTrips ?? 0;
      return {
        breached: trips >= 1,
        observedValue: trips,
        threshold: 1,
        unit: "trips",
        summary: `Newsletter deliverability circuit breaker tripped ${trips} time(s).`,
      };
    },
  },
];

export class AlertEvaluator {
  private readonly rules: readonly AlertRule[];
  private readonly states = new Map<string, AlertRuleStatus>();
  private readonly history: AlertTransition[] = [];

  constructor(rules: readonly AlertRule[] = DEFAULT_ALERT_RULES) {
    this.rules = rules;
    for (const rule of rules) {
      this.states.set(rule.id, {
        ruleId: rule.id,
        title: rule.title,
        severity: rule.severity,
        state: "ok",
        consecutiveBreaches: 0,
        consecutiveHealthy: 0,
        lastEvaluation: null,
        lastTransitionAtMs: null,
      });
    }
  }

  ingest(snapshot: TelemetrySnapshot): AlertTransition[] {
    const transitions: AlertTransition[] = [];

    for (const rule of this.rules) {
      const status = this.states.get(rule.id);
      if (!status) continue;

      const evalResult = rule.evaluate(snapshot);
      const prev = status.state;
      let next: AlertState = prev;

      if (evalResult.breached) {
        status.consecutiveBreaches += 1;
        status.consecutiveHealthy = 0;

        if (status.consecutiveBreaches >= rule.forSamples) {
          next = "firing";
        } else if (prev === "ok" || prev === "resolved") {
          next = "pending";
        }
      } else {
        status.consecutiveBreaches = 0;
        status.consecutiveHealthy += 1;

        if (prev === "firing") {
          if (status.consecutiveHealthy >= rule.resolveSamples) {
            next = "resolved";
          }
        } else if (prev === "pending" || prev === "resolved") {
          next = "ok";
        }
      }

      status.lastEvaluation = evalResult;
      if (next !== prev) {
        status.state = next;
        status.lastTransitionAtMs = snapshot.timestampMs;
        const transition: AlertTransition = {
          ruleId: rule.id,
          title: rule.title,
          severity: rule.severity,
          previousState: prev,
          currentState: next,
          timestampMs: snapshot.timestampMs,
          observedValue: evalResult.observedValue,
          threshold: evalResult.threshold,
          unit: evalResult.unit,
          summary: evalResult.summary,
          runbookRef: rule.runbookRef,
        };
        transitions.push(transition);
        this.history.push(transition);
      }
    }

    return transitions;
  }

  getStatuses(): AlertRuleStatus[] {
    return Array.from(this.states.values()).map((s) => ({ ...s }));
  }

  getFiringRuleIds(): string[] {
    return this.getStatuses()
      .filter((s) => s.state === "firing")
      .map((s) => s.ruleId);
  }

  getHistory(): readonly AlertTransition[] {
    return [...this.history];
  }
}
