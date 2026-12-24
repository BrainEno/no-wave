import { Link } from "@/lib/framework/link.tsx";
import type { Locale } from "@/lib/content.ts";
import type { InteractionProfile } from "@/lib/interaction-lists.ts";
import { initialsMonogram } from "@/lib/messaging/inbox-model.ts";
import { deriveRelationshipStatus } from "@/lib/social/relationship-state.ts";
import { getSocialChatCommentsCopy } from "@/lib/social/social-chat-comments-copy.ts";
import { RelationshipBadge } from "@/components/social/relationship-badge.tsx";

export function SocialProfileCard({
  profile,
  followsViewer,
  locale,
  busy,
  onToggleFollow,
}: {
  profile: InteractionProfile;
  followsViewer: boolean;
  locale: Locale;
  busy: boolean;
  onToggleFollow: (profile: InteractionProfile, nextFollowing: boolean) => void;
}) {
  const copy = getSocialChatCommentsCopy(locale).socialBadges;
  const prefix = locale === "zh-CN" ? "" : `/${locale}`;
  const authorHref = `${prefix}/authors/${encodeURIComponent(profile.userId)}`;
  const messageHref = `${prefix}/messages?to=${encodeURIComponent(profile.userId)}`;
  const status = deriveRelationshipStatus({
    isFollowing: profile.isFollowing,
    followsViewer,
  });
  const displayName = profile.displayName || profile.userId;

  return (
    <article className="nw-social-card">
      <div className="nw-social-card-identity">
        <span className="nw-chat-avatar" aria-hidden="true">
          {initialsMonogram(displayName)}
        </span>
        <div className="nw-social-card-text">
          <div className="nw-social-card-title">
            <Link className="nw-zh nw-social-card-name" href={authorHref}>
              {displayName}
            </Link>
            {status === "mutual" ? (
              <span className="nw-seal-pill">{copy.mutualShort}</span>
            ) : status === "followed_by" ? (
              <span className="nw-soft-pill">{copy.followsYou}</span>
            ) : null}
          </div>
          {profile.bio ? <p className="nw-social-card-bio">{profile.bio}</p> : null}
          <p className="nw-m nw-social-card-stats">
            {copy.profileStats(profile.followerCount, profile.followingCount)}
          </p>
        </div>
      </div>

      <RelationshipBadge
        status={status}
        locale={locale}
        busy={busy}
        onToggle={(next) => onToggleFollow(profile, next)}
        messageHref={messageHref}
      />
    </article>
  );
}
