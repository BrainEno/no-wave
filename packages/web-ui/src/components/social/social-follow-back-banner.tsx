import { Link } from "@/lib/framework/link.tsx";
import type { Locale } from "@/lib/content.ts";
import type { InteractionProfile } from "@/lib/interaction-lists.ts";
import type { FollowBackSuggestion, MutualGraphMetrics } from "@/lib/social/mutual-graph-analytics.ts";
import { getSocialChatCommentsCopy } from "@/lib/social/social-chat-comments-copy.ts";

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
  const copy = getSocialChatCommentsCopy(locale).followBackBanner;
  const base = locale === "zh-CN" ? "" : `/${locale}`;
  if (suggestions.length === 0) return null;

  return (
    <aside
      className="nw-social-followback-banner"
      aria-label={copy.regionAria}
    >
      <div className="nw-social-followback-head">
        <div>
          <p className="nw-m nw-social-followback-kicker">
            {copy.pendingHeadline(metrics.pendingFollowBackCount)}
          </p>
          <p className="nw-social-followback-sub">{copy.subtitle}</p>
        </div>
        <span className="nw-m nw-social-reciprocity">
          {copy.reciprocityBadge(Math.round(metrics.reciprocityRatio * 100))}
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
              {copy.followBackAction}
            </button>
          </li>
        ))}
      </ul>
    </aside>
  );
}
