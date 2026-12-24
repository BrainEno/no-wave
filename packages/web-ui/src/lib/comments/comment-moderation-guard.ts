export const COMMENT_MAX_CHARS = 5_000;
export const COMMENT_MAX_PARAGRAPHS = 20;

export type CommentValidationResult =
  | Readonly<{ ok: true; normalized: string; paragraphCount: number }>
  | Readonly<{ ok: false; code: "empty" | "too-long" | "too-many-paragraphs" | "duplicate-rapid-submit" }>;

export function validateCommentSubmission(input: {
  text: string;
  lastSubmittedText?: string | null;
  lastSubmittedAtMs?: number | null;
  nowMs?: number;
  cooldownMs?: number;
}): CommentValidationResult {
  const normalized = input.text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
  if (normalized.length === 0) {
    return Object.freeze({ ok: false, code: "empty" });
  }
  if (normalized.length > COMMENT_MAX_CHARS) {
    return Object.freeze({ ok: false, code: "too-long" });
  }
  const paragraphs = normalized.split(/\n+/).filter((line) => line.trim().length > 0);
  if (paragraphs.length > COMMENT_MAX_PARAGRAPHS) {
    return Object.freeze({ ok: false, code: "too-many-paragraphs" });
  }
  const cooldownMs = input.cooldownMs ?? 10_000;
  const nowMs = input.nowMs ?? Date.now();
  if (
    input.lastSubmittedText &&
    input.lastSubmittedAtMs !== null &&
    input.lastSubmittedAtMs !== undefined &&
    input.lastSubmittedText.trim() === normalized &&
    nowMs - input.lastSubmittedAtMs < cooldownMs
  ) {
    return Object.freeze({ ok: false, code: "duplicate-rapid-submit" });
  }
  return Object.freeze({
    ok: true,
    normalized,
    paragraphCount: paragraphs.length,
  });
}

export function isSafeCommentLinkHref(rawHref: string): boolean {
  const trimmed = rawHref.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}
