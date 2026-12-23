/**
 * Reports, cases, visibility holds and appeals (ADR 0026).
 *
 * The vocabulary is deliberately small. A *report* is an allegation from a
 * reader; a *case* is the queue entry that collects reports about one target;
 * a *decision* is what an eligible reviewer concluded; a *hold* is the one
 * reversible action the first release can take; an *appeal* is the subject's
 * answer to a decision.
 *
 * Two rules shape everything below.
 *
 * A report is not a verdict. Nothing here counts reports and acts on the
 * count: a hold exists only because an eligible reviewer read the evidence and
 * chose it, and a report that nobody has reviewed stays open without touching
 * the target.
 *
 * A moderator is not the owner. An administrator is named by an environment
 * allowlist and checked on every request; it is never a role in the database,
 * so the existing editorial role endpoint cannot hand it out.
 */

/** What a report can be about. A message report names exactly one message. */
export const MODERATION_TARGET_TYPES = ["article", "comment", "profile", "message"] as const;
export type ModerationTargetType = (typeof MODERATION_TARGET_TYPES)[number];

/**
 * The reason taxonomy (ADR 0026 P1).
 *
 * A report carries one of these codes and, at most, a short note. The code is
 * what the reviewer sorts by and what the subject is told; the note is never
 * shown to the subject and never leaves the case.
 */
export const MODERATION_REASON_CODES = [
  "spam",
  "harassment",
  "hate",
  "sexual_content",
  "violence",
  "self_harm",
  "misinformation",
  "copyright_or_privacy",
  "personal_data",
  "other",
] as const;
export type ModerationReasonCode = (typeof MODERATION_REASON_CODES)[number];

/** The states a case moves through. */
export const MODERATION_CASE_STATUSES = ["open", "decided", "appealed", "closed"] as const;
export type ModerationCaseStatus = (typeof MODERATION_CASE_STATUSES)[number];

/**
 * The only two actions the first release can take.
 *
 * `no_action` is a real decision, not an absence: it closes the case with a
 * recorded reason and starts the audit clock. There is no warning, no
 * suspension and no permanent deletion here (ADR 0026 §2).
 */
export const MODERATION_DECISION_ACTIONS = ["no_action", "visibility_hold"] as const;
export type ModerationDecisionAction = (typeof MODERATION_DECISION_ACTIONS)[number];

/** How an independent reviewer resolved an appeal. */
export const MODERATION_APPEAL_OUTCOMES = ["upheld", "reversed"] as const;
export type ModerationAppealOutcome = (typeof MODERATION_APPEAL_OUTCOMES)[number];

export const MODERATION_APPEAL_STATUSES = ["pending", "upheld", "reversed"] as const;
export type ModerationAppealStatus = (typeof MODERATION_APPEAL_STATUSES)[number];

/** The decisions a reviewer records, with the categories the subject is told. */
export const MODERATION_REASON_CATEGORIES = [
  "no_action",
  "harmful_content",
  "harassment",
  "hate",
  "sexual_content",
  "violence",
  "self_harm",
  "misinformation",
  "privacy_or_copyright",
  "spam",
] as const;
export type ModerationReasonCategory = (typeof MODERATION_REASON_CATEGORIES)[number];

/**
 * The appeal window (ADR 0026 P2, decided 2026-11-07): 30 days from the
 * durable in-app notice to the subject. The clock starts when the notice is
 * written, not when the decision is taken, so a decision that cannot be
 * notified never silently burns the subject's window.
 */
export const MODERATION_APPEAL_WINDOW_DAYS = 30;

/**
 * Retention after final closure (ADR 0026 §1, decided 2026-11-07): the report
 * evidence for 90 days, and a separately minimized audit record for a year.
 */
export const MODERATION_EVIDENCE_RETENTION_DAYS = 90;
export const MODERATION_AUDIT_RETENTION_DAYS = 365;

/** The longest note a reporter may attach, and the longest an appeal may carry. */
export const MODERATION_MAX_NOTE_LENGTH = 2_000;

/**
 * The neutral text a masked target shows instead of its content.
 *
 * The placeholders say that the content is under review and nothing more.
 * They name no reason, no reporter and no reviewer, because a reader who sees
 * the placeholder must not learn who decided to hide it (ADR 0026 T04).
 */
export const MODERATION_HIDDEN_COMMENT_TEXT = "This comment is under review.";
export const MODERATION_HIDDEN_MESSAGE_TEXT = "This message is under review.";
export const MODERATION_HIDDEN_PROFILE_TEXT = "Under review";

/**
 * The profile fields a hold masks.
 *
 * The account keeps its identity — its id and its display name — so that it
 * can still take part in a conversation and so that a reader does not have to
 * wonder whether the person was deleted. Everything the account published
 * about itself is masked.
 */
export const MODERATION_HIDDEN_PROFILE_FIELDS = ["bio", "avatarUrl", "websiteUrl"] as const;

/** How many cases one queue page may hold. */
export const MODERATION_QUEUE_PAGE_MAX = 100;

/** How deep into the queue one request may page. */
export const MODERATION_QUEUE_OFFSET_MAX = 1_000_000;

/** One day in milliseconds, for the clocks above. */
export const MODERATION_DAY_MS = 24 * 60 * 60 * 1_000;

export function isModerationTargetType(value: unknown): value is ModerationTargetType {
  return typeof value === "string" && (MODERATION_TARGET_TYPES as readonly string[]).includes(value);
}

export function isModerationCaseStatus(value: unknown): value is ModerationCaseStatus {
  return typeof value === "string" && (MODERATION_CASE_STATUSES as readonly string[]).includes(value);
}

export function isModerationReasonCode(value: unknown): value is ModerationReasonCode {
  return typeof value === "string" && (MODERATION_REASON_CODES as readonly string[]).includes(value);
}

export function isModerationReasonCategory(value: unknown): value is ModerationReasonCategory {
  return typeof value === "string" && (MODERATION_REASON_CATEGORIES as readonly string[]).includes(value);
}

/**
 * A note is free text a reporter writes. It is bounded, and it is stored as
 * evidence — never rendered as markup and never echoed to the subject.
 */
export function normalizeModerationNote(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new TypeError("A moderation note must be text.");
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > MODERATION_MAX_NOTE_LENGTH) {
    throw new RangeError(`A moderation note must be at most ${MODERATION_MAX_NOTE_LENGTH} characters.`);
  }
  return trimmed;
}

/**
 * The reason a subject is shown.
 *
 * The subject is told the category and nothing else: not who reported, not the
 * note, not the evidence. A subject can appeal a category they disagree with;
 * they cannot argue with a name.
 */
export function subjectReasonLabel(category: ModerationReasonCategory): string {
  switch (category) {
    case "no_action": return "未采取任何措施";
    case "harmful_content": return "有害内容";
    case "harassment": return "骚扰或人身攻击";
    case "hate": return "仇恨或歧视";
    case "sexual_content": return "色情或性剥削内容";
    case "violence": return "暴力威胁或血腥内容";
    case "self_harm": return "自伤或自杀内容";
    case "misinformation": return "虚假或误导信息";
    case "privacy_or_copyright": return "剽窃、侵犯著作权或隐私";
    case "spam": return "垃圾广告";
  }
}

/** The reason labels an eligible reviewer sorts the queue by. */
export const MODERATION_QUEUE_REASON_LABELS: Readonly<Record<ModerationReasonCode, string>> = Object.freeze({
  spam: "垃圾广告",
  harassment: "骚扰或人身攻击",
  hate: "仇恨或歧视",
  sexual_content: "色情或性剥削内容",
  violence: "暴力威胁或血腥内容",
  self_harm: "自伤或自杀内容",
  misinformation: "虚假或误导信息",
  copyright_or_privacy: "原创作品剽窃或侵犯著作权",
  personal_data: "泄露他人个人信息",
  other: "其他",
});
