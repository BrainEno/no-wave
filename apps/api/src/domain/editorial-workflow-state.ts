/**
 * Editorial Manuscript Workflow Finite-State Machine (FSM).
 *
 * Enforces publication lifecycle invariants:
 *   draft -> in_review -> copyedit -> proofread -> scheduled -> published -> archived
 * with role-based authorization (author, copy_editor, managing_editor, admin),
 * blocking quality gates (unresolved proofreading notes, missing glossary sign-off),
 * SLA aging alerts, and an immutable transition audit log.
 */

export type EditorialStage =
  | 'draft'
  | 'in_review'
  | 'copyedit'
  | 'proofread'
  | 'scheduled'
  | 'published'
  | 'archived';

export type EditorialRole = 'author' | 'copy_editor' | 'managing_editor' | 'admin';

export interface EditorialTransitionAuditEntry {
  from: EditorialStage;
  to: EditorialStage;
  actorId: string;
  actorRole: EditorialRole;
  timestampIso: string;
  note?: string;
}

export interface ManuscriptWorkflowRecord {
  manuscriptId: string;
  stage: EditorialStage;
  stageEnteredAtIso: string;
  openBlockingNotes: number;
  glossaryAuditPassed: boolean;
  scheduledPublishAtIso?: string;
  auditLog: EditorialTransitionAuditEntry[];
}

export interface TransitionRequest {
  targetStage: EditorialStage;
  actorId: string;
  actorRole: EditorialRole;
  timestampIso: string;
  note?: string;
  scheduledPublishAtIso?: string;
}

export interface TransitionResult {
  ok: boolean;
  reasonCode?: string;
  record: ManuscriptWorkflowRecord;
}

interface TransitionRule {
  allowedRoles: EditorialRole[];
  requiresZeroBlockingNotes?: boolean;
  requiresGlossaryPass?: boolean;
  requiresScheduleTimestamp?: boolean;
}

const TRANSITION_MATRIX: Record<EditorialStage, Partial<Record<EditorialStage, TransitionRule>>> = {
  draft: {
    in_review: { allowedRoles: ['author', 'copy_editor', 'managing_editor', 'admin'] },
    archived: { allowedRoles: ['author', 'managing_editor', 'admin'] },
  },
  in_review: {
    draft: { allowedRoles: ['author', 'copy_editor', 'managing_editor', 'admin'] },
    copyedit: { allowedRoles: ['copy_editor', 'managing_editor', 'admin'] },
    archived: { allowedRoles: ['managing_editor', 'admin'] },
  },
  copyedit: {
    in_review: { allowedRoles: ['copy_editor', 'managing_editor', 'admin'] },
    proofread: {
      allowedRoles: ['copy_editor', 'managing_editor', 'admin'],
      requiresGlossaryPass: true,
    },
  },
  proofread: {
    copyedit: { allowedRoles: ['copy_editor', 'managing_editor', 'admin'] },
    scheduled: {
      allowedRoles: ['managing_editor', 'admin'],
      requiresZeroBlockingNotes: true,
      requiresGlossaryPass: true,
      requiresScheduleTimestamp: true,
    },
    published: {
      allowedRoles: ['managing_editor', 'admin'],
      requiresZeroBlockingNotes: true,
      requiresGlossaryPass: true,
    },
  },
  scheduled: {
    proofread: { allowedRoles: ['managing_editor', 'admin'] },
    published: {
      allowedRoles: ['managing_editor', 'admin'],
      requiresZeroBlockingNotes: true,
      requiresGlossaryPass: true,
    },
  },
  published: {
    archived: { allowedRoles: ['managing_editor', 'admin'] },
  },
  archived: {
    draft: { allowedRoles: ['managing_editor', 'admin'] },
  },
};

export const STAGE_SLA_HOURS: Record<EditorialStage, number | null> = {
  draft: null,
  in_review: 72,
  copyedit: 96,
  proofread: 48,
  scheduled: null,
  published: null,
  archived: null,
};

export function createManuscriptWorkflow(
  manuscriptId: string,
  createdAtIso: string,
): ManuscriptWorkflowRecord {
  return {
    manuscriptId,
    stage: 'draft',
    stageEnteredAtIso: createdAtIso,
    openBlockingNotes: 0,
    glossaryAuditPassed: true,
    auditLog: [],
  };
}

export function transitionManuscriptStage(
  record: ManuscriptWorkflowRecord,
  req: TransitionRequest,
): TransitionResult {
  const allowedTargets = TRANSITION_MATRIX[record.stage];
  const rule = allowedTargets[req.targetStage];

  if (!rule) {
    return {
      ok: false,
      reasonCode: `ILLEGAL_TRANSITION:${record.stage}->${req.targetStage}`,
      record,
    };
  }

  if (!rule.allowedRoles.includes(req.actorRole)) {
    return {
      ok: false,
      reasonCode: `FORBIDDEN_ROLE:${req.actorRole}`,
      record,
    };
  }

  if (rule.requiresZeroBlockingNotes && record.openBlockingNotes > 0) {
    return {
      ok: false,
      reasonCode: `OPEN_BLOCKING_NOTES:${record.openBlockingNotes}`,
      record,
    };
  }

  if (rule.requiresGlossaryPass && !record.glossaryAuditPassed) {
    return {
      ok: false,
      reasonCode: 'GLOSSARY_AUDIT_FAILED',
      record,
    };
  }

  if (rule.requiresScheduleTimestamp) {
    const schedMs = req.scheduledPublishAtIso ? Date.parse(req.scheduledPublishAtIso) : NaN;
    const nowMs = Date.parse(req.timestampIso);
    if (!Number.isFinite(schedMs) || (Number.isFinite(nowMs) && schedMs <= nowMs)) {
      return {
        ok: false,
        reasonCode: 'INVALID_SCHEDULE_TIMESTAMP',
        record,
      };
    }
  }

  const nextEntry: EditorialTransitionAuditEntry = {
    from: record.stage,
    to: req.targetStage,
    actorId: req.actorId,
    actorRole: req.actorRole,
    timestampIso: req.timestampIso,
    note: req.note,
  };

  const updated: ManuscriptWorkflowRecord = {
    ...record,
    stage: req.targetStage,
    stageEnteredAtIso: req.timestampIso,
    scheduledPublishAtIso:
      req.targetStage === 'scheduled' ? req.scheduledPublishAtIso : record.scheduledPublishAtIso,
    auditLog: [...record.auditLog, nextEntry],
  };

  return { ok: true, record: updated };
}

export function evaluateEditorialStageSla(
  record: ManuscriptWorkflowRecord,
  referenceNowIso: string,
): { breached: boolean; elapsedHours: number; limitHours: number | null } {
  const limitHours = STAGE_SLA_HOURS[record.stage];
  const enteredMs = Date.parse(record.stageEnteredAtIso);
  const nowMs = Date.parse(referenceNowIso);
  const elapsedHours =
    Number.isFinite(enteredMs) && Number.isFinite(nowMs)
      ? Math.max(0, Number(((nowMs - enteredMs) / 3_600_000).toFixed(2)))
      : 0;

  return {
    breached: limitHours !== null && elapsedHours > limitHours,
    elapsedHours,
    limitHours,
  };
}
