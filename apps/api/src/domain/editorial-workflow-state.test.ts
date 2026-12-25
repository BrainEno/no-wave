import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createManuscriptWorkflow,
  evaluateEditorialStageSla,
  transitionManuscriptStage,
} from './editorial-workflow-state.ts';

test('editorial workflow enforces role guards, quality gates, and immutable audit log', () => {
  let rec = createManuscriptWorkflow('ms-101', '2026-12-20T00:00:00Z');
  rec.openBlockingNotes = 2;
  rec.glossaryAuditPassed = false;

  let res = transitionManuscriptStage(rec, {
    targetStage: 'in_review',
    actorId: 'u-author',
    actorRole: 'author',
    timestampIso: '2026-12-20T02:00:00Z',
  });
  assert.equal(res.ok, true);
  rec = res.record;

  res = transitionManuscriptStage(rec, {
    targetStage: 'copyedit',
    actorId: 'u-author',
    actorRole: 'author',
    timestampIso: '2026-12-20T03:00:00Z',
  });
  assert.equal(res.ok, false);
  assert.equal(res.reasonCode, 'FORBIDDEN_ROLE:author');

  res = transitionManuscriptStage(rec, {
    targetStage: 'copyedit',
    actorId: 'u-ce',
    actorRole: 'copy_editor',
    timestampIso: '2026-12-20T04:00:00Z',
  });
  assert.equal(res.ok, true);
  rec = res.record;

  res = transitionManuscriptStage(rec, {
    targetStage: 'proofread',
    actorId: 'u-ce',
    actorRole: 'copy_editor',
    timestampIso: '2026-12-20T05:00:00Z',
  });
  assert.equal(res.ok, false);
  assert.equal(res.reasonCode, 'GLOSSARY_AUDIT_FAILED');

  rec = { ...rec, glossaryAuditPassed: true };
  res = transitionManuscriptStage(rec, {
    targetStage: 'proofread',
    actorId: 'u-ce',
    actorRole: 'copy_editor',
    timestampIso: '2026-12-20T06:00:00Z',
  });
  assert.equal(res.ok, true);
  rec = res.record;

  res = transitionManuscriptStage(rec, {
    targetStage: 'published',
    actorId: 'u-me',
    actorRole: 'managing_editor',
    timestampIso: '2026-12-20T07:00:00Z',
  });
  assert.equal(res.ok, false);
  assert.equal(res.reasonCode, 'OPEN_BLOCKING_NOTES:2');

  rec = { ...rec, openBlockingNotes: 0 };
  res = transitionManuscriptStage(rec, {
    targetStage: 'scheduled',
    actorId: 'u-me',
    actorRole: 'managing_editor',
    timestampIso: '2026-12-20T08:00:00Z',
    scheduledPublishAtIso: '2026-12-25T08:00:00Z',
  });
  assert.equal(res.ok, true);
  rec = res.record;
  assert.equal(rec.auditLog.length, 4);

  const sla = evaluateEditorialStageSla(
    { ...rec, stage: 'proofread', stageEnteredAtIso: '2026-12-20T00:00:00Z' },
    '2026-12-23T00:00:00Z',
  );
  assert.equal(sla.breached, true);
  assert.equal(sla.elapsedHours, 72);
});
