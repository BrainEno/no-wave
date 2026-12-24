import type { Locale } from "@/lib/content.ts";
import type { MutualGraphMetrics } from "@/lib/social/mutual-graph-analytics.ts";

export function SocialStatsStrip({
  locale,
  metrics,
  commentCount,
}: {
  locale: Locale;
  metrics: MutualGraphMetrics;
  commentCount: number;
}) {
  const isEn = locale === "en";
  const cells = [
    { label: isEn ? "Mutuals" : "互相关注", value: String(metrics.mutualCount), accent: true },
    { label: isEn ? "Following" : "正在关注", value: String(metrics.followingCount), accent: false },
    { label: isEn ? "Followers" : "关注者", value: String(metrics.followersCount), accent: false },
    { label: isEn ? "Reciprocity" : "互关率", value: `${Math.round(metrics.reciprocityRatio * 100)}%`, accent: false },
    { label: isEn ? "Comments" : "我的评论", value: String(commentCount), accent: false },
  ];

  return (
    <dl className="nw-social-stats-strip" aria-label={isEn ? "Social overview" : "互动数据概览"}>
      {cells.map((cell) => (
        <div key={cell.label} className={`nw-social-stat-cell${cell.accent ? " is-accent" : ""}`}>
          <dt className="nw-m">{cell.label}</dt>
          <dd className="nw-zh">{cell.value}</dd>
        </div>
      ))}
    </dl>
  );
}
