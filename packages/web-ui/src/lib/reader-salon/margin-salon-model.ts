/**
 * Literary Reading Club & Spoiler-Shielded Margin Salon Model.
 *
 * Enables slow, thoughtful passage-anchored literary seminars:
 * - Spoiler shielding: hides salon annotations anchored past the reader's
 *   current progress percentage (unless explicitly revealed)
 * - Slow-mode pacing check (enforces minimum cooldown between posts per reader)
 * - Seminar Markdown transcript exporter ordered by passage position
 */

export interface SalonContribution {
  id: string;
  authorId: string;
  authorName: string;
  createdAtIso: string;
  passagePercent: number; // 0..100 anchor within the work
  quotedPassage: string;
  commentBody: string;
  parentId?: string;
  pinnedByHost?: boolean;
  hiddenByModerator?: boolean;
}

export interface SalonViewOptions {
  readerProgressPercent: number;
  revealSpoilers?: boolean;
  includeHiddenForModerator?: boolean;
}

export interface FilteredSalonView {
  visible: SalonContribution[];
  spoilerShieldedCount: number;
  hiddenCount: number;
}

export function filterSalonContributions(
  contributions: SalonContribution[],
  options: SalonViewOptions,
): FilteredSalonView {
  const progress = Math.max(0, Math.min(100, options.readerProgressPercent));
  const visible: SalonContribution[] = [];
  let spoilerShieldedCount = 0;
  let hiddenCount = 0;

  const sorted = [...contributions].sort(
    (a, b) => a.passagePercent - b.passagePercent || a.createdAtIso.localeCompare(b.createdAtIso),
  );

  for (const item of sorted) {
    if (item.hiddenByModerator && !options.includeHiddenForModerator) {
      hiddenCount += 1;
      continue;
    }
    if (!options.revealSpoilers && item.passagePercent > progress) {
      spoilerShieldedCount += 1;
      continue;
    }
    visible.push(item);
  }

  return { visible, spoilerShieldedCount, hiddenCount };
}

export function checkSalonSlowMode(
  contributions: SalonContribution[],
  authorId: string,
  nowIso: string,
  cooldownSeconds = 60,
): { allowed: boolean; waitSeconds: number } {
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(nowMs) || cooldownSeconds <= 0) {
    return { allowed: true, waitSeconds: 0 };
  }

  let latestMs = -Infinity;
  for (const item of contributions) {
    if (item.authorId !== authorId) continue;
    const ms = Date.parse(item.createdAtIso);
    if (Number.isFinite(ms) && ms > latestMs) {
      latestMs = ms;
    }
  }

  if (latestMs === -Infinity) {
    return { allowed: true, waitSeconds: 0 };
  }

  const elapsedSeconds = (nowMs - latestMs) / 1000;
  if (elapsedSeconds >= cooldownSeconds) {
    return { allowed: true, waitSeconds: 0 };
  }

  return {
    allowed: false,
    waitSeconds: Math.ceil(cooldownSeconds - elapsedSeconds),
  };
}

export function exportSalonTranscriptMarkdown(
  salonTitle: string,
  workTitle: string,
  contributions: SalonContribution[],
): string {
  const visible = contributions
    .filter((c) => !c.hiddenByModerator)
    .sort((a, b) => a.passagePercent - b.passagePercent || a.createdAtIso.localeCompare(b.createdAtIso));

  const lines: string[] = [
    `# ${salonTitle}`,
    '',
    `- **Work**: ${workTitle}`,
    `- **Contributions**: ${visible.length}`,
    '',
  ];

  for (const c of visible) {
    const pin = c.pinnedByHost ? ' [Pinned]' : '';
    lines.push(`## ${c.authorName}${pin} — ${c.passagePercent}% (${c.createdAtIso.slice(0, 10)})`);
    if (c.quotedPassage.trim()) {
      lines.push(`> ${c.quotedPassage.trim()}`);
      lines.push('');
    }
    lines.push(c.commentBody.trim());
    lines.push('');
  }

  return `${lines.join('\n')}\n`;
}
