import type { SocialObservabilitySnapshot } from "./social-observability.ts";
import { summarizeSocialHealth } from "./social-observability-reporter.ts";

export function formatSocialMetricsMarkdown(snapshot: SocialObservabilitySnapshot): string {
  const health = summarizeSocialHealth(snapshot);
  const lines = [
    "## Social, Messaging & Comments Telemetry",
    "",
    `- Overall Health: **${health.healthy ? "HEALTHY" : "DEGRADED"}**`,
    "",
    "| Subsystem | Operations | Errors | Error Rate |",
    "| --- | ---: | ---: | ---: |",
    `| Messaging | ${health.messagingOperations} | ${snapshot.messaging.errors} | ${health.messagingErrorRatePct.toFixed(2)}% |`,
    `| Social Graph | ${health.socialGraphOperations} | ${snapshot.socialGraph.errors} | ${health.socialGraphErrorRatePct.toFixed(2)}% |`,
    `| Comments | ${health.commentOperations} | ${snapshot.comments.errors} | ${health.commentErrorRatePct.toFixed(2)}% |`,
  ];
  return lines.join("\n") + "\n";
}

export function formatSocialMetricsDiagnosticJson(snapshot: SocialObservabilitySnapshot): string {
  const health = summarizeSocialHealth(snapshot);
  return JSON.stringify({ snapshot, health }, null, 2);
}
