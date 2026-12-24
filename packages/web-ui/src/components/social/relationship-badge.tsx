import { useState } from "react";
import { Link } from "@/lib/framework/link.tsx";
import type { Locale } from "@/lib/content.ts";
import {
  relationshipActionCopy,
  type RelationshipStatus,
} from "@/lib/social/relationship-state.ts";
import { getSocialChatCommentsCopy } from "@/lib/social/social-chat-comments-copy.ts";

export function RelationshipBadge({
  status,
  locale,
  busy,
  onToggle,
  messageHref,
}: {
  status: RelationshipStatus;
  locale: Locale;
  busy: boolean;
  onToggle: (nextFollowing: boolean) => void;
  messageHref?: string;
}) {
  const [hovered, setHovered] = useState(false);
  const copy = relationshipActionCopy(status, locale);
  const badgeCopy = getSocialChatCommentsCopy(locale).socialBadges;
  const isFollowing = status === "following" || status === "mutual";
  const displayLabel = hovered && isFollowing ? copy.hoverLabel : copy.label;

  return (
    <span className="nw-rel-controls">
      <button
        type="button"
        className={`nw-rel-btn is-${status}`}
        aria-pressed={isFollowing}
        aria-label={copy.ariaLabel}
        disabled={busy}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onClick={() => onToggle(copy.nextVerb === "POST")}
      >
        {displayLabel}
      </button>
      {messageHref ? (
        <Link className="nw-rel-dm-link" href={messageHref}>
          {badgeCopy.messageShort}
        </Link>
      ) : null}
    </span>
  );
}
