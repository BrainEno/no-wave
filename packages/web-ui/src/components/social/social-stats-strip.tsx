import type { Locale } from "@/lib/content.ts";
import type { MutualGraphMetrics } from "@/lib/social/mutual-graph-analytics.ts";
import { getSocialChatCommentsCopy } from "@/lib/social/social-chat-comments-copy.ts";

export function SocialStatsStrip({
  locale,
  metrics,
  commentCount,
}: {
  locale: Locale;
  metrics: MutualGraphMetrics;
  commentCount: number;
}) {
  const copy = getSocialChatCommentsCopy(locale).socialStats;
  const cells = [
    { label: copy.mutuals, value: String(metrics.mutualCount), accent: true },
    { label: copy.following, value: String(metrics.followingCount), accent: false },
    { label: copy.followers, value: String(metrics.followersCount), accent: false },
    { label: copy.reciprocity, value: `${Math.round(metrics.reciprocityRatio * 100)}%`, accent: false },
    { label: copy.comments, value: String(commentCount), accent: false },
  ];

  return (
    <dl className="nw-social-stats-strip" aria-label={copy.overviewAria}>
      {cells.map((cell) => (
        <div key={cell.label} className={`nw-social-stat-cell${cell.accent ? " is-accent" : ""}`}>
          <dt className="nw-m">{cell.label}</dt>
          <dd className="nw-zh">{cell.value}</dd>
        </div>
      ))}
    </dl>
  );
}
