import type { SocialObservabilitySnapshot } from "./social-observability.ts";

export type SocialHealthSummary = Readonly<{
  messagingOperations: number;
  messagingErrorRatePct: number;
  socialGraphOperations: number;
  socialGraphErrorRatePct: number;
  commentOperations: number;
  commentErrorRatePct: number;
  healthy: boolean;
}>;

export type PrometheusCardinalityAudit = Readonly<{
  valid: boolean;
  seriesCount: number;
  violations: readonly string[];
}>;

const FORBIDDEN_LABEL_KEYS = new Set([
  "user_id",
  "actor_id",
  "conversation_id",
  "message_id",
  "comment_id",
  "slug",
  "email",
  "ip",
]);

function ratioPct(errors: number, total: number): number {
  if (total <= 0) return 0;
  return Math.round((errors / total) * 10_000) / 100;
}

export function summarizeSocialHealth(
  snapshot: SocialObservabilitySnapshot,
  thresholds?: { maxErrorRatePct?: number; minSampleFloor?: number },
): SocialHealthSummary {
  const maxErrorRatePct = thresholds?.maxErrorRatePct ?? 5;
  const minSampleFloor = thresholds?.minSampleFloor ?? 10;

  const messagingOk =
    snapshot.messaging.conversationsCreated +
    snapshot.messaging.messagesSent +
    snapshot.messaging.messagesRevoked +
    snapshot.messaging.readMarks;
  const messagingOperations = messagingOk + snapshot.messaging.errors;
  const messagingErrorRatePct = ratioPct(snapshot.messaging.errors, messagingOperations);

  const graphOk =
    snapshot.socialGraph.follows +
    snapshot.socialGraph.unfollows +
    snapshot.socialGraph.graphQueries;
  const socialGraphOperations = graphOk + snapshot.socialGraph.errors;
  const socialGraphErrorRatePct = ratioPct(snapshot.socialGraph.errors, socialGraphOperations);

  const commentsOk =
    snapshot.comments.created +
    snapshot.comments.replied +
    snapshot.comments.edited +
    snapshot.comments.deleted;
  const commentOperations = commentsOk + snapshot.comments.errors;
  const commentErrorRatePct = ratioPct(snapshot.comments.errors, commentOperations);

  const healthy =
    (messagingOperations < minSampleFloor || messagingErrorRatePct < maxErrorRatePct) &&
    (socialGraphOperations < minSampleFloor || socialGraphErrorRatePct < maxErrorRatePct) &&
    (commentOperations < minSampleFloor || commentErrorRatePct < maxErrorRatePct);

  return Object.freeze({
    messagingOperations,
    messagingErrorRatePct,
    socialGraphOperations,
    socialGraphErrorRatePct,
    commentOperations,
    commentErrorRatePct,
    healthy,
  });
}

export function auditPrometheusCardinality(metricsText: string): PrometheusCardinalityAudit {
  const violations: string[] = [];
  let seriesCount = 0;

  for (const rawLine of metricsText.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    seriesCount += 1;
    const labelStart = line.indexOf("{");
    const labelEnd = line.indexOf("}");
    if (labelStart !== -1 && labelEnd > labelStart) {
      const labelSection = line.slice(labelStart + 1, labelEnd);
      for (const pair of labelSection.split(",")) {
        const key = pair.split("=")[0]?.trim();
        if (key && FORBIDDEN_LABEL_KEYS.has(key)) {
          violations.push(`Forbidden high-cardinality/PII label "${key}" in series: ${line}`);
        }
      }
    }
  }

  return Object.freeze({
    valid: violations.length === 0,
    seriesCount,
    violations: Object.freeze(violations),
  });
}
