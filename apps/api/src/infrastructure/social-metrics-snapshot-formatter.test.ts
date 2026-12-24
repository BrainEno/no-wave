import assert from "node:assert/strict";
import test from "node:test";
import { createSocialObservability } from "./social-observability.ts";
import {
  formatSocialMetricsDiagnosticJson,
  formatSocialMetricsMarkdown,
} from "./social-metrics-snapshot-formatter.ts";

test("social metrics formatters output clean Markdown tables and diagnostic JSON", () => {
  const obs = createSocialObservability();
  obs.observeConversationCreated("ok");
  obs.observeMessageSent({ outcome: "ok", hasReply: true });
  obs.observeFollowMutation({ action: "follow", outcome: "ok" });
  obs.observeCommentMutation({ action: "reply", outcome: "ok" });

  const md = formatSocialMetricsMarkdown(obs.snapshot());
  assert.match(md, /HEALTHY/);
  assert.match(md, /\| Messaging \| 2 \| 0 \| 0\.00% \|/);

  const json = JSON.parse(formatSocialMetricsDiagnosticJson(obs.snapshot())) as {
    health: { healthy: boolean; commentOperations: number };
  };
  assert.equal(json.health.healthy, true);
  assert.equal(json.health.commentOperations, 1);
});
