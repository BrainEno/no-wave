/**
 * Executable ADR 0026 Moderation Operations Drill (#415).
 *
 * Simulates the complete moderation lifecycle in-memory without touching live
 * databases or enabling MODERATION_ENABLED in production:
 *   1. Default-off gate refuses all moderation endpoints (404/403 behavior).
 *   2. Reviewer conflict separation rejects self-reported / self-authored cases.
 *   3. Optimistic concurrency (`expectedVersion`) rejects stale concurrent decisions.
 *   4. Idempotency-Key replays identical decisions and rejects conflicting bodies.
 *   5. Appeal resolution requires a second distinct reviewer and atomically
 *      demotes a released work to `draft` only when the last active hold clears.
 */

export type DrillArticleStatus = "published" | "draft" | "deleted";

export type DrillDecisionAction = "no_action" | "visibility_hold";

export type DrillCase = {
  id: string;
  targetArticleId: string;
  targetAuthorId: string;
  reporterId: string;
  version: number;
  status: "open" | "decided" | "appealed" | "closed";
  decisionAction: DrillDecisionAction | null;
  decidedBy: string | null;
  appealResolvedBy: string | null;
  appealOutcome: "upheld" | "reversed" | null;
};

export type DrillCheckResult = Readonly<{
  id: string;
  title: string;
  passed: boolean;
  detail: string;
}>;

export type ModerationDrillReport = Readonly<{
  executedAt: string;
  totalChecks: number;
  passedChecks: number;
  allPassed: boolean;
  checks: readonly DrillCheckResult[];
}>;

class InMemoryModerationDrillHarness {
  moderationEnabled: boolean;
  readonly admins: Set<string>;
  readonly articles = new Map<
    string,
    {
      id: string;
      authorId: string;
      status: DrillArticleStatus;
      activeHoldCaseIds: Set<string>;
    }
  >();
  readonly cases = new Map<string, DrillCase>();
  readonly idempotencyStore = new Map<
    string,
    { fingerprint: string; action: DrillDecisionAction }
  >();

  constructor(moderationEnabled: boolean, adminIds: readonly string[]) {
    this.moderationEnabled = moderationEnabled;
    this.admins = new Set(adminIds);
  }

  seedArticle(
    id: string,
    authorId: string,
    status: DrillArticleStatus = "published",
  ) {
    this.articles.set(id, {
      id,
      authorId,
      status,
      activeHoldCaseIds: new Set(),
    });
  }

  fileReport(
    caseId: string,
    articleId: string,
    reporterId: string,
  ): { ok: boolean; code: string } {
    if (!this.moderationEnabled) {
      return { ok: false, code: "MODERATION_DISABLED" };
    }
    const article = this.articles.get(articleId);
    if (!article) return { ok: false, code: "NOT_FOUND" };
    if (article.authorId === reporterId) {
      return { ok: false, code: "SELF_REPORT_FORBIDDEN" };
    }
    this.cases.set(caseId, {
      id: caseId,
      targetArticleId: articleId,
      targetAuthorId: article.authorId,
      reporterId,
      version: 1,
      status: "open",
      decisionAction: null,
      decidedBy: null,
      appealResolvedBy: null,
      appealOutcome: null,
    });
    return { ok: true, code: "REPORT_CREATED" };
  }

  decideCase(params: {
    caseId: string;
    actorId: string;
    action: DrillDecisionAction;
    expectedVersion: number;
    idempotencyKey: string;
  }): { ok: boolean; code: string } {
    if (!this.moderationEnabled)
      return { ok: false, code: "MODERATION_DISABLED" };
    if (!this.admins.has(params.actorId))
      return { ok: false, code: "FORBIDDEN" };

    const record = this.cases.get(params.caseId);
    if (!record) return { ok: false, code: "NOT_FOUND" };

    if (
      record.reporterId === params.actorId ||
      record.targetAuthorId === params.actorId
    ) {
      return { ok: false, code: "REVIEWER_CONFLICT" };
    }

    const fingerprint = `${params.caseId}:${params.action}:${params.expectedVersion}`;
    const prior = this.idempotencyStore.get(params.idempotencyKey);
    if (prior) {
      if (prior.fingerprint === fingerprint) {
        return { ok: true, code: "IDEMPOTENT_REPLAY" };
      }
      return { ok: false, code: "IDEMPOTENCY_CONFLICT" };
    }

    if (record.version !== params.expectedVersion) {
      return { ok: false, code: "VERSION_CONFLICT" };
    }

    record.decisionAction = params.action;
    record.decidedBy = params.actorId;
    record.status = "decided";
    record.version += 1;

    if (params.action === "visibility_hold") {
      const article = this.articles.get(record.targetArticleId);
      article?.activeHoldCaseIds.add(record.id);
    }

    this.idempotencyStore.set(params.idempotencyKey, {
      fingerprint,
      action: params.action,
    });

    return { ok: true, code: "DECISION_RECORDED" };
  }

  publishArticle(articleId: string): { ok: boolean; code: string } {
    const article = this.articles.get(articleId);
    if (!article) return { ok: false, code: "NOT_FOUND" };
    if (article.activeHoldCaseIds.size > 0) {
      return { ok: false, code: "ACTIVE_HOLD_CONFLICT" };
    }
    article.status = "published";
    return { ok: true, code: "PUBLISHED" };
  }

  resolveAppeal(params: {
    caseId: string;
    actorId: string;
    outcome: "upheld" | "reversed";
  }): { ok: boolean; code: string } {
    if (!this.moderationEnabled)
      return { ok: false, code: "MODERATION_DISABLED" };
    if (!this.admins.has(params.actorId))
      return { ok: false, code: "FORBIDDEN" };

    const record = this.cases.get(params.caseId);
    if (!record) return { ok: false, code: "NOT_FOUND" };

    if (
      record.decidedBy === params.actorId ||
      record.targetAuthorId === params.actorId ||
      record.reporterId === params.actorId
    ) {
      return { ok: false, code: "APPEAL_REVIEWER_CONFLICT" };
    }

    record.appealResolvedBy = params.actorId;
    record.appealOutcome = params.outcome;
    record.status = "closed";
    record.version += 1;

    if (params.outcome === "reversed") {
      const article = this.articles.get(record.targetArticleId);
      if (article) {
        article.activeHoldCaseIds.delete(record.id);
        if (
          article.activeHoldCaseIds.size === 0 &&
          article.status === "published"
        ) {
          article.status = "draft";
        }
      }
    }

    return { ok: true, code: "APPEAL_RESOLVED" };
  }
}

export function runModerationOpsDrill(
  nowIso: string = new Date().toISOString(),
): ModerationDrillReport {
  const checks: DrillCheckResult[] = [];

  // 1. Default-off gate check
  const disabledHarness = new InMemoryModerationDrillHarness(false, [
    "admin-1",
    "admin-2",
  ]);
  disabledHarness.seedArticle("art-1", "author-1");
  const disabledRes = disabledHarness.fileReport("case-0", "art-1", "reader-1");
  checks.push({
    id: "default-off-gate",
    title: "MODERATION_ENABLED=false rejects report ingress",
    passed: !disabledRes.ok && disabledRes.code === "MODERATION_DISABLED",
    detail: `code=${disabledRes.code}`,
  });

  // 2. Active harness setup
  const harness = new InMemoryModerationDrillHarness(true, [
    "admin-1",
    "admin-2",
  ]);
  harness.seedArticle("art-1", "author-1", "published");
  harness.fileReport("case-1", "art-1", "admin-1");

  // 3. Conflict separation: admin-1 reported case-1, so admin-1 cannot decide it
  const conflictDecide = harness.decideCase({
    caseId: "case-1",
    actorId: "admin-1",
    action: "visibility_hold",
    expectedVersion: 1,
    idempotencyKey: "k-conflict",
  });
  checks.push({
    id: "reviewer-conflict-separation",
    title: "Reporter admin cannot decide their own reported case",
    passed: !conflictDecide.ok && conflictDecide.code === "REVIEWER_CONFLICT",
    detail: `code=${conflictDecide.code}`,
  });

  // 4. Stale version check + valid decision by admin-2
  const staleRes = harness.decideCase({
    caseId: "case-1",
    actorId: "admin-2",
    action: "visibility_hold",
    expectedVersion: 99,
    idempotencyKey: "k-stale",
  });
  const validDecide = harness.decideCase({
    caseId: "case-1",
    actorId: "admin-2",
    action: "visibility_hold",
    expectedVersion: 1,
    idempotencyKey: "k-decide-1",
  });
  checks.push({
    id: "optimistic-version-guard",
    title: "Stale expectedVersion rejected while fresh version succeeds",
    passed:
      !staleRes.ok &&
      staleRes.code === "VERSION_CONFLICT" &&
      validDecide.ok &&
      validDecide.code === "DECISION_RECORDED",
    detail: `stale=${staleRes.code}, valid=${validDecide.code}`,
  });

  // 5. Idempotency replay & mismatch conflict
  const replay = harness.decideCase({
    caseId: "case-1",
    actorId: "admin-2",
    action: "visibility_hold",
    expectedVersion: 1,
    idempotencyKey: "k-decide-1",
  });
  const mismatch = harness.decideCase({
    caseId: "case-1",
    actorId: "admin-2",
    action: "no_action",
    expectedVersion: 1,
    idempotencyKey: "k-decide-1",
  });
  checks.push({
    id: "idempotency-replay-and-conflict",
    title:
      "Idempotency-Key replays identical payload and rejects conflicting body",
    passed:
      replay.ok &&
      replay.code === "IDEMPOTENT_REPLAY" &&
      !mismatch.ok &&
      mismatch.code === "IDEMPOTENCY_CONFLICT",
    detail: `replay=${replay.code}, mismatch=${mismatch.code}`,
  });

  // 6. Publish blocked during active hold
  const publishBlocked = harness.publishArticle("art-1");
  checks.push({
    id: "active-hold-blocks-publish",
    title: "Author cannot publish around an active visibility hold",
    passed:
      !publishBlocked.ok && publishBlocked.code === "ACTIVE_HOLD_CONFLICT",
    detail: `code=${publishBlocked.code}`,
  });

  // 7. Appeal separation + atomic last-hold release demotes work to draft
  harness.seedArticle("art-2", "author-2", "published");
  harness.fileReport("case-2", "art-2", "reader-9");
  harness.decideCase({
    caseId: "case-2",
    actorId: "admin-1",
    action: "visibility_hold",
    expectedVersion: 1,
    idempotencyKey: "k-decide-2",
  });
  const sameDeciderAppeal = harness.resolveAppeal({
    caseId: "case-2",
    actorId: "admin-1",
    outcome: "reversed",
  });
  const secondReviewerAppeal = harness.resolveAppeal({
    caseId: "case-2",
    actorId: "admin-2",
    outcome: "reversed",
  });
  const finalArticleStatus = harness.articles.get("art-2")?.status;
  checks.push({
    id: "appeal-separation-and-draft-demotion",
    title:
      "Second reviewer reverses hold and atomically demotes article to draft",
    passed:
      !sameDeciderAppeal.ok &&
      sameDeciderAppeal.code === "APPEAL_REVIEWER_CONFLICT" &&
      secondReviewerAppeal.ok &&
      finalArticleStatus === "draft",
    detail: `sameDecider=${sameDeciderAppeal.code}, second=${secondReviewerAppeal.code}, status=${finalArticleStatus}`,
  });

  const passedChecks = checks.filter((c) => c.passed).length;
  return Object.freeze({
    executedAt: nowIso,
    totalChecks: checks.length,
    passedChecks,
    allPassed: passedChecks === checks.length,
    checks: Object.freeze(checks),
  });
}
