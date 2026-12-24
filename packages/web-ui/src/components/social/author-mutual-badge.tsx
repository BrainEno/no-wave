import { Link } from "@/lib/framework/link.tsx";
import type { Locale } from "@/lib/content.ts";
import type { RelationshipStatus } from "@/lib/social/relationship-state.ts";

export function AuthorMutualBadge({
  userId,
  status,
  locale,
}: {
  userId: string;
  status: RelationshipStatus;
  locale: Locale;
}) {
  const isEn = locale === "en";
  const prefix = locale === "zh-CN" ? "" : `/${locale}`;
  if (status !== "mutual" && status !== "followed_by") return null;

  return (
    <span className="nw-author-rel-strip">
      {status === "mutual" ? (
        <span className="nw-seal-pill">{isEn ? "Mutual follow" : "互相关注"}</span>
      ) : (
        <span className="nw-soft-pill">{isEn ? "Follows you" : "关注了你"}</span>
      )}
      {status === "mutual" ? (
        <Link
          className="nw-rel-dm-link"
          href={`${prefix}/messages?to=${encodeURIComponent(userId)}`}
        >
          {isEn ? "Direct message" : "发私信"}
        </Link>
      ) : null}
    </span>
  );
}
