/**
 * The administrator allowlist (ADR 0026 P4, ADR 0071 §5).
 *
 * One reader for one setting. The moderation queue and the account lifecycle
 * audit both ask the same question — "is this account allowed to operate the
 * instance?" — and two parsers of the same environment variable would be two
 * chances to disagree about the answer.
 *
 * The allowlist is the whole authority: there is no role to look up and no
 * grant to revoke, so removing an id takes effect on the next request rather
 * than when its token expires.
 */
export function administratorAllowlist(env: NodeJS.ProcessEnv | undefined): ReadonlySet<string> {
  return new Set(
    String(env?.ADMIN_USER_IDS ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter((value) => value.length > 0),
  );
}
