import { Link } from "@/lib/framework/link.tsx";
import type { Locale } from "@/lib/content.ts";
import type { InteractionProfile } from "@/lib/interaction-lists.ts";
import type { FollowBackSuggestion, MutualGraphMetrics } from "@/lib/social/mutual-graph-analytics.ts";

export function SocialFollowBackBanner({
  locale,
  metrics,
  suggestions,
  busyUserId,
  onFollowBack,
}: {
  locale: Locale;
  metrics: MutualGraphMetrics;
  suggestions: readonly FollowBackSuggestion[];
  busyUserId: string | null;
  onFollowBack: (profile: InteractionProfile) => void;
}) {
  const isEn = locale === "en";
  const base = locale === "zh-CN" ? "" : `/${locale}`;
  if (suggestions.length === 0) return null;

  return (
    <aside
      className="nw-social-followback-banner"
      aria-label={isEn ? "Readers waiting for a follow back" : "等待回关的读者"}
    >
      <div className="nw-social-followback-head">
        <div>
          <p className="nw-m nw-social-followback-kicker">
            {isEn
              ? `${metrics.pendingFollowBackCount} follower${metrics.pendingFollowBackCount === 1 ? "" : "s"} not followed back yet`
              : `有 ${metrics.pendingFollowBackCount} 位关注了你的读者尚未回关`}
          </p>
          <p className="nw-social-followback-sub">
            {isEn
              ? "Follow back to unlock mutual status and direct-message shortcuts."
              : "回关即可建立互关关系，方便在收件箱与主页快速发私信。"}
          </p>
        </div>
        <span className="nw-m nw-social-reciprocity">
          {isEn
            ? `Reciprocity ${Math.round(metrics.reciprocityRatio * 100)}%`
            : `互关率 ${Math.round(metrics.reciprocityRatio * 100)}%`}
        </span>
      </div>

      <ul className="nw-social-followback-list">
        {suggestions.map(({ profile }) => (
          <li key={profile.userId} className="nw-social-followback-item">
            <Link className="nw-zh" href={`${base}/authors/${encodeURIComponent(profile.userId)}`}>
              {profile.displayName || profile.userId}
            </Link>
            <button
              type="button"
              className="nw-rel-btn is-followed_by"
              disabled={busyUserId === profile.userId}
              onClick={() => onFollowBack(profile)}
            >
              {isEn ? "Follow back" : "回关"}
            </button>
          </li>
        ))}
      </ul>
    </aside>
  );
}
