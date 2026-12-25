import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PublishingPipelineService,
  type CuratedIssueArticleInput,
} from './publishing-pipeline-service.ts';

function buildReadyArticles(): CuratedIssueArticleInput[] {
  return [
    {
      articleId: 'art-1',
      slug: 'harbor-fog-notes',
      title: '港口雾夜手记',
      authorName: '林晚照',
      section: 'essay',
      wordCount: 3400,
      openBlockingNotes: 0,
      glossaryAuditPassed: true,
      stage: 'proofread',
    },
    {
      articleId: 'art-2',
      slug: 'winter-ferry-lines',
      title: '冬日渡轮航线图',
      authorName: '周明远',
      section: 'fiction',
      wordCount: 4800,
      openBlockingNotes: 0,
      glossaryAuditPassed: true,
      stage: 'proofread',
    },
  ];
}

test('assembles, freezes, publishes, exports, and retracts a literary issue end-to-end', () => {
  const service = new PublishingPipelineService();

  const assembled = service.assembleIssue({
    idempotencyKey: 'idem-issue-12',
    slug: 'winter-harbor',
    title: '无浪潮 第十二期 · 冬港',
    volumeNumber: 4,
    issueNumber: 12,
    editorialNote: '冬夜与港口的书信档案专题，收录五篇长文与双语译作。',
    articles: buildReadyArticles(),
    actorId: 'ed-chief',
    actorRole: 'managing_editor',
    nowIso: '2026-12-20T08:00:00Z',
  });

  assert.equal(assembled.ok, true);
  assert.equal(assembled.replayed, false);
  assert.ok(assembled.issue);
  assert.equal(assembled.issue.canonicalKey, 'v4-n12-winter-harbor');
  assert.equal(assembled.issue.status, 'assembling');
  assert.equal(assembled.issue.validationErrors.length, 0);

  // Idempotent replay returns identical issue without duplicating
  const replayed = service.assembleIssue({
    idempotencyKey: 'idem-issue-12',
    slug: 'winter-harbor',
    title: '无浪潮 第十二期 · 冬港',
    volumeNumber: 4,
    issueNumber: 12,
    editorialNote: '冬夜与港口的书信档案专题，收录五篇长文与双语译作。',
    articles: buildReadyArticles(),
    actorId: 'ed-chief',
    actorRole: 'managing_editor',
    nowIso: '2026-12-20T08:01:00Z',
  });
  assert.equal(replayed.ok, true);
  assert.equal(replayed.replayed, true);
  assert.equal(replayed.issue?.issueId, assembled.issue.issueId);

  // Cannot publish before freeze
  const prematurePublish = service.publishIssue({
    issueId: assembled.issue.issueId,
    actorId: 'ed-chief',
    actorRole: 'managing_editor',
    nowIso: '2026-12-20T08:05:00Z',
  });
  assert.equal(prematurePublish.ok, false);
  assert.equal(prematurePublish.errorCode, 'ISSUE_NOT_FROZEN');

  // Freeze succeeds
  const frozen = service.freezeIssue({
    issueId: assembled.issue.issueId,
    actorId: 'ed-chief',
    actorRole: 'managing_editor',
    nowIso: '2026-12-20T08:10:00Z',
  });
  assert.equal(frozen.ok, true);
  assert.equal(frozen.issue?.status, 'frozen');

  // Publish succeeds
  const published = service.publishIssue({
    issueId: assembled.issue.issueId,
    actorId: 'ed-chief',
    actorRole: 'managing_editor',
    nowIso: '2026-12-20T09:00:00Z',
  });
  assert.equal(published.ok, true);
  assert.equal(published.issue?.status, 'published');
  assert.equal(published.issue?.publishedAtIso, '2026-12-20T09:00:00Z');

  // Export telemetry recorded
  const exp = service.recordArtifactExport({
    issueId: assembled.issue.issueId,
    format: 'epub',
    byteLength: 245_760,
    durationMs: 42,
    actorId: 'ed-chief',
    actorRole: 'managing_editor',
    nowIso: '2026-12-20T09:05:00Z',
  });
  assert.equal(exp.ok, true);
  const metrics = service.getMetricsSnapshot();
  assert.equal(metrics.exportsTotal['epub:ok'], 1);
  assert.equal(metrics.totalExportedBytes, 245_760);
  assert.ok(service.renderPrometheusMetrics().includes('nowave_publishing_exports_total'));

  // Retract requires sufficient reason
  const badRetract = service.retractIssue({
    issueId: assembled.issue.issueId,
    reason: 'typo',
    actorId: 'ed-chief',
    actorRole: 'managing_editor',
    nowIso: '2026-12-20T10:00:00Z',
  });
  assert.equal(badRetract.ok, false);
  assert.equal(badRetract.errorCode, 'RETRACTION_REASON_TOO_SHORT');

  const retracted = service.retractIssue({
    issueId: assembled.issue.issueId,
    reason: 'Corrected copyright attribution requested by translator estate.',
    actorId: 'ed-chief',
    actorRole: 'managing_editor',
    nowIso: '2026-12-20T10:05:00Z',
  });
  assert.equal(retracted.ok, true);
  assert.equal(retracted.issue?.status, 'retracted');
  assert.equal(retracted.issue?.auditLog.length, 5);
});

test('blocks freeze when articles have unresolved blocking notes or failed glossary audit', () => {
  const service = new PublishingPipelineService();
  const assembled = service.assembleIssue({
    idempotencyKey: 'idem-issue-blocked',
    slug: 'autumn-archive',
    title: '秋日档案',
    volumeNumber: 4,
    issueNumber: 13,
    editorialNote: '秋日档案专题编者按，完整呈现本季译作与书评。',
    articles: [
      {
        ...buildReadyArticles()[0],
        openBlockingNotes: 2,
        glossaryAuditPassed: false,
      },
    ],
    actorId: 'ed-chief',
    actorRole: 'managing_editor',
    nowIso: '2026-12-21T08:00:00Z',
  });

  assert.equal(assembled.ok, true);
  assert.ok((assembled.issue?.validationErrors.length ?? 0) >= 2);

  const freeze = service.freezeIssue({
    issueId: assembled.issue!.issueId,
    actorId: 'ed-chief',
    actorRole: 'managing_editor',
    nowIso: '2026-12-21T08:10:00Z',
  });
  assert.equal(freeze.ok, false);
  assert.equal(freeze.errorCode, 'RELEASE_GATE_BLOCKED');
  assert.equal(service.getMetricsSnapshot().exportsTotal['epub:rejected'], 1);
});

test('enforces role-based authorization and canonical key uniqueness', () => {
  const service = new PublishingPipelineService();

  const denied = service.assembleIssue({
    idempotencyKey: 'idem-denied',
    slug: 'unauthorized-issue',
    title: 'Unauthorized',
    volumeNumber: 1,
    issueNumber: 1,
    editorialNote: 'Editorial note with sufficient length for validation.',
    articles: buildReadyArticles(),
    actorId: 'author-1',
    actorRole: 'author',
    nowIso: '2026-12-21T08:00:00Z',
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.errorCode, 'FORBIDDEN_ROLE');

  const first = service.assembleIssue({
    idempotencyKey: 'idem-k1',
    slug: 'spring-issue',
    title: 'Spring Issue',
    volumeNumber: 5,
    issueNumber: 1,
    editorialNote: 'Editorial note with sufficient length for validation.',
    articles: buildReadyArticles(),
    actorId: 'ed-chief',
    actorRole: 'managing_editor',
    nowIso: '2026-12-21T08:00:00Z',
  });
  assert.equal(first.ok, true);

  const conflict = service.assembleIssue({
    idempotencyKey: 'idem-k2',
    slug: 'spring-issue',
    title: 'Spring Issue Duplicate',
    volumeNumber: 5,
    issueNumber: 1,
    editorialNote: 'Editorial note with sufficient length for validation.',
    articles: buildReadyArticles(),
    actorId: 'ed-chief',
    actorRole: 'managing_editor',
    nowIso: '2026-12-21T08:05:00Z',
  });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.errorCode, 'CANONICAL_KEY_CONFLICT');
});
