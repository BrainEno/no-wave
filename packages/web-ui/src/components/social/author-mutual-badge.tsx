import { Link } from "@/lib/framework/link.tsx";
import type { Locale } from "@/lib/content.ts";
import type { RelationshipStatus } from "@/lib/social/relationship-state.ts";
import { getSocialChatCommentsCopy } from "@/lib/social/social-chat-comments-copy.ts";

export function AuthorMutualBadge({
  userId,
  status,
  locale,
}: {
  userId: string;
  status: RelationshipStatus;
  locale: Locale;
}) {
  const copy = getSocialChatCommentsCopy(locale).socialBadges;
  const prefix = locale === "zh-CN" ? "" : `/${locale}`;
  if (status !== "mutual" && status !== "followed_by") return null;

  return (
    <span className="nw-author-rel-strip">
      {status === "mutual" ? (
        <span className="nw-seal-pill">{copy.mutualFollow}</span>
      ) : (
        <span className="nw-soft-pill">{copy.followsYou}</span>
      )}
      {status === "mutual" ? (
        <Link
          className="nw-rel-dm-link"
          href={`${prefix}/messages?to=${encodeURIComponent(userId)}`}
        >
          {copy.directMessage}
        </Link>
      ) : null}
    </span>
  );
}
