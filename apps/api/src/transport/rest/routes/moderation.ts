/**
 * The moderation routes (ADR 0026).
 *
 * Three audiences, three sets of answers.
 *
 * A reader files a report and gets a receipt that says nothing about anybody
 * else. A subject reads the decision that was made about their own content
 * and may appeal it. An administrator works a queue of cases, decides them,
 * and resolves the appeals that follow — and only an administrator who is not
 * the reporter, the subject or the original decision-maker may resolve an
 * appeal.
 *
 * Every route here answers `no-store`: a report, a decision and an appeal are
 * private, and a cached copy of any of them would be a disclosure (ADR 0026
 * §7).
 */
import type { RestRouteContext, RestRouteHandler } from "./context.ts";
import {
  authenticatedActorId,
  decodeUserId,
  parseInteger,
  readJsonObject,
  sendBadInput,
  sendJson,
  sendJsonBodyError,
  sendServiceError,
  sendUnauthenticated,
  sendUnavailable,
} from "../http.ts";
import { isRecord } from "../../../domain/validation.ts";
import {
  MODERATION_CASE_STATUSES,
  MODERATION_DECISION_ACTIONS,
  MODERATION_QUEUE_OFFSET_MAX,
  MODERATION_QUEUE_PAGE_MAX,
  MODERATION_REASON_CATEGORIES,
  MODERATION_REASON_CODES,
  isModerationCaseStatus,
} from "../../../domain/moderation.ts";

const REASON_CODES = new Set<string>(MODERATION_REASON_CODES);
const REASON_CATEGORIES = new Set<string>(MODERATION_REASON_CATEGORIES);
const DECISION_ACTIONS = new Set<string>(MODERATION_DECISION_ACTIONS);
const CASE_STATUSES = new Set<string>(MODERATION_CASE_STATUSES);

const MODERATION_ROUTE_HANDLERS: Readonly<Record<string, RestRouteHandler>> = Object.freeze({
  /**
   * File a report.
   *
   * The body names the target and the reason. It cannot name a reviewer, a
   * decision or a hold: those are the platform's to make.
   */
  "reports": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, services, env } = ctx;
    if (!services) { sendUnavailable(response); return; }
    // The credential comes before the document (ADR 0058): an anonymous caller
    // is refused before the API says anything about the shape of a report.
    const actorId = await authenticatedActorId(request, services, env);
    if (!actorId) { sendUnauthenticated(response); return; }
    const idempotencyKey = request.headers["idempotency-key"];
    if (typeof idempotencyKey !== "string" || idempotencyKey.trim().length === 0) {
      sendBadInput(response, "A report needs an Idempotency-Key.");
      return;
    }
    const bodyResult = await readJsonObject(request);
    if (bodyResult.ok === false) { sendJsonBodyError(response, request, bodyResult); return; }
    const body = bodyResult.value;
    const targetType = body.targetType;
    const reason = body.reason;
    if (typeof targetType !== "string" || typeof reason !== "string" || !REASON_CODES.has(reason)) {
      sendBadInput(response, "A report needs a target type and one of the reason codes.");
      return;
    }
    try {
      const receipt = await services.submitModerationReport({
        actorId,
        targetType,
        targetId: body.targetId,
        reason,
        note: body.note,
        idempotencyKey,
      });
      sendJson(response, 201, {
        data: {
          id: receipt.reportId,
          caseId: receipt.caseId,
          targetType: receipt.targetType,
          reason: receipt.reason,
          reasonLabel: receipt.reasonLabel,
          status: receipt.status,
          createdAt: receipt.createdAt,
        },
      });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },

  /** The reporter's own report. */
  "me.reports.item": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, services, env, routeParams } = ctx;
    if (!services) { sendUnavailable(response); return; }
    const reportId = decodeUserId(routeParams.reportId);
    if (!reportId) { sendBadInput(response, "Invalid report ID."); return; }
    try {
      const actorId = await authenticatedActorId(request, services, env);
      if (!actorId) { sendUnauthenticated(response); return; }
      const report = await services.readOwnModerationReport({ actorId, reportId });
      if (!report) {
        sendJson(response, 404, { error: { code: "NOT_FOUND", message: "The report was not found." } });
        return;
      }
      sendJson(response, 200, {
        data: {
          id: report.id,
          caseId: report.caseId,
          targetType: report.targetType,
          targetId: report.targetId,
          reason: report.reason,
          note: report.note,
          createdAt: report.createdAt,
        },
      });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },

  /** The subject's own decision, with the appeal instructions. */
  "me.moderation-decisions.item": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, services, env, routeParams } = ctx;
    if (!services) { sendUnavailable(response); return; }
    const decisionId = decodeUserId(routeParams.decisionId);
    if (!decisionId) { sendBadInput(response, "Invalid decision ID."); return; }
    try {
      const actorId = await authenticatedActorId(request, services, env);
      if (!actorId) { sendUnauthenticated(response); return; }
      const notice = await services.readOwnModerationDecision({ actorId, decisionId });
      if (!notice) {
        sendJson(response, 404, { error: { code: "NOT_FOUND", message: "The moderation decision was not found." } });
        return;
      }
      sendJson(response, 200, {
        data: {
          id: notice.decisionId,
          caseId: notice.caseId,
          action: notice.action,
          reasonCategory: notice.reasonCategory,
          reasonLabel: notice.reasonLabel,
          createdAt: notice.createdAt,
          noticeSentAt: notice.noticeSentAt,
          appealDeadline: notice.appealDeadline,
          appealable: notice.appealable,
        },
      });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },

  /** The subject appeals a decision they were told about. */
  "me.moderation-decisions.item.appeals": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, services, env, routeParams } = ctx;
    if (!services) { sendUnavailable(response); return; }
    const decisionId = decodeUserId(routeParams.decisionId);
    if (!decisionId) { sendBadInput(response, "Invalid decision ID."); return; }
    // The credential comes before the document (ADR 0058).
    const actorId = await authenticatedActorId(request, services, env);
    if (!actorId) { sendUnauthenticated(response); return; }
    const idempotencyKey = request.headers["idempotency-key"];
    if (typeof idempotencyKey !== "string" || idempotencyKey.trim().length === 0) {
      sendBadInput(response, "An appeal needs an Idempotency-Key.");
      return;
    }
    const bodyResult = await readJsonObject(request);
    if (bodyResult.ok === false) { sendJsonBodyError(response, request, bodyResult); return; }
    try {
      const appeal = await services.appealModerationDecision({
        actorId,
        decisionId,
        note: isRecord(bodyResult.value) ? bodyResult.value.note : undefined,
        idempotencyKey,
      });
      sendJson(response, 201, {
        data: { id: appeal.id, status: appeal.status, createdAt: appeal.createdAt },
      });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },

  /** The queue. Administrators only. */
  "admin.moderation.cases": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, url, services, env } = ctx;
    if (!services) { sendUnavailable(response); return; }
    const limit = parseInteger(url.searchParams, "limit", 50, 1, MODERATION_QUEUE_PAGE_MAX);
    const offset = parseInteger(url.searchParams, "offset", 0, 0, MODERATION_QUEUE_OFFSET_MAX);
    if (limit === null || offset === null) {
      sendBadInput(response, "Invalid limit or offset query parameter.");
      return;
    }
    const statusParam = url.searchParams.get("status");
    if (statusParam !== null && !CASE_STATUSES.has(statusParam)) {
      sendBadInput(response, "Invalid status query parameter.");
      return;
    }
    try {
      const actorId = await authenticatedActorId(request, services, env);
      if (!actorId) { sendUnauthenticated(response); return; }
      const cases = await services.listModerationQueue({
        actorId,
        limit,
        offset,
        status: statusParam !== null && isModerationCaseStatus(statusParam) ? statusParam : null,
      });
      sendJson(response, 200, {
        data: cases.map((entry) => ({
          id: entry.id,
          status: entry.status,
          version: entry.version,
          targetType: entry.targetType,
          targetId: entry.targetId,
          createdAt: entry.createdAt,
          updatedAt: entry.updatedAt,
          closedAt: entry.closedAt,
        })),
      });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },

  /** One case. Reading it is recorded in the audit trail. */
  "admin.moderation.cases.item": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, services, env, routeParams } = ctx;
    if (!services) { sendUnavailable(response); return; }
    const caseId = decodeUserId(routeParams.caseId);
    if (!caseId) { sendBadInput(response, "Invalid case ID."); return; }
    try {
      const actorId = await authenticatedActorId(request, services, env);
      if (!actorId) { sendUnauthenticated(response); return; }
      const detail = await services.readModerationCase({ actorId, caseId });
      if (!detail) {
        sendJson(response, 404, { error: { code: "NOT_FOUND", message: "The moderation case was not found." } });
        return;
      }
      sendJson(response, 200, {
        data: {
          id: detail.case.id,
          status: detail.case.status,
          version: detail.case.version,
          targetType: detail.case.targetType,
          targetId: detail.case.targetId,
          createdAt: detail.case.createdAt,
          updatedAt: detail.case.updatedAt,
          closedAt: detail.case.closedAt,
          reports: detail.reports.map((report) => ({
            id: report.id,
            reason: report.reason,
            note: report.note,
            evidence: report.evidence,
            createdAt: report.createdAt,
          })),
          decision: detail.decision === null ? null : {
            id: detail.decision.id,
            action: detail.decision.action,
            reasonCategory: detail.decision.reasonCategory,
            createdAt: detail.decision.createdAt,
            noticeSentAt: detail.decision.noticeSentAt,
            appealDeadline: detail.decision.appealDeadline,
          },
          appeals: detail.appeals.map((appeal) => ({
            id: appeal.id,
            status: appeal.status,
            createdAt: appeal.createdAt,
            resolvedAt: appeal.resolvedAt,
          })),
        },
      });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },

  /** Record a decision on a case. */
  "admin.moderation.cases.item.decisions": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, services, env, routeParams } = ctx;
    if (!services) { sendUnavailable(response); return; }
    const caseId = decodeUserId(routeParams.caseId);
    if (!caseId) { sendBadInput(response, "Invalid case ID."); return; }
    // The credential comes before the document (ADR 0058).
    const actorId = await authenticatedActorId(request, services, env);
    if (!actorId) { sendUnauthenticated(response); return; }
    const idempotencyKey = request.headers["idempotency-key"];
    if (typeof idempotencyKey !== "string" || idempotencyKey.trim().length === 0) {
      sendBadInput(response, "A decision needs an Idempotency-Key.");
      return;
    }
    const bodyResult = await readJsonObject(request);
    if (bodyResult.ok === false) { sendJsonBodyError(response, request, bodyResult); return; }
    const body = bodyResult.value;
    const action = body.action;
    const reasonCategory = body.reasonCategory;
    const expectedVersion = body.expectedVersion;
    if (typeof action !== "string" || !DECISION_ACTIONS.has(action)) {
      sendBadInput(response, "A decision needs an action this platform accepts.");
      return;
    }
    if (typeof reasonCategory !== "string" || !REASON_CATEGORIES.has(reasonCategory)) {
      sendBadInput(response, "A decision needs a reason category this platform accepts.");
      return;
    }
    if (!Number.isSafeInteger(expectedVersion) || (expectedVersion as number) < 1) {
      sendBadInput(response, "A decision needs the case version it was read at.");
      return;
    }
    try {
      const created = await services.decideModerationCase({
        actorId,
        caseId,
        action,
        reasonCategory,
        expectedVersion: expectedVersion as number,
        idempotencyKey,
      });
      sendJson(response, 201, {
        data: {
          id: created.decision.id,
          caseId: created.decision.caseId,
          action: created.decision.action,
          reasonCategory: created.decision.reasonCategory,
          createdAt: created.decision.createdAt,
          hold: created.hold === null ? null : {
            id: created.hold.id,
            targetType: created.hold.targetType,
            targetId: created.hold.targetId,
          },
        },
      });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },

  /** An independent administrator resolves an appeal. */
  "admin.moderation.appeals.item.resolutions": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, services, env, routeParams } = ctx;
    if (!services) { sendUnavailable(response); return; }
    const appealId = decodeUserId(routeParams.appealId);
    if (!appealId) { sendBadInput(response, "Invalid appeal ID."); return; }
    // The credential comes before the document (ADR 0058).
    const actorId = await authenticatedActorId(request, services, env);
    if (!actorId) { sendUnauthenticated(response); return; }
    const idempotencyKey = request.headers["idempotency-key"];
    if (typeof idempotencyKey !== "string" || idempotencyKey.trim().length === 0) {
      sendBadInput(response, "A resolution needs an Idempotency-Key.");
      return;
    }
    const bodyResult = await readJsonObject(request);
    if (bodyResult.ok === false) { sendJsonBodyError(response, request, bodyResult); return; }
    const outcome = bodyResult.value.outcome;
    if (typeof outcome !== "string" || (outcome !== "upheld" && outcome !== "reversed")) {
      sendBadInput(response, "A resolution needs an outcome this platform accepts.");
      return;
    }
    try {
      const appeal = await services.resolveModerationAppeal({ actorId, appealId, outcome, idempotencyKey });
      sendJson(response, 200, {
        data: { id: appeal.id, status: appeal.status, resolvedAt: appeal.resolvedAt },
      });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },
});

export const MODERATION_ROUTE_IDS: readonly string[] = Object.freeze(Object.keys(MODERATION_ROUTE_HANDLERS));

export async function handleModerationRoutes(ctx: RestRouteContext): Promise<boolean> {
  const handler = MODERATION_ROUTE_HANDLERS[ctx.routeId ?? ""];
  if (!handler) return false;
  await handler(ctx);
  return true;
}
