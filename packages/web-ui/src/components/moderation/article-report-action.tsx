"use client";

import { useState } from "react";
import { getModerationCopy, type ModerationLocale } from "@/lib/moderation-copy.ts";
import { ReportDialog } from "./report-dialog.tsx";

export type ArticleReportActionProps = {
  enabled?: boolean;
  articleSlug: string;
  articleTitle: string;
  locale: ModerationLocale;
};

/**
 * Strictly gated entry point to the real `ReportDialog` on public article pages
 * (ADR 0026 / issue #415). Renders nothing when `enabled` is not `true` so
 * default-off deployments (`MODERATION_ENABLED=false`) expose zero moderation UI.
 */
export function ArticleReportAction({
  enabled = false,
  articleSlug,
  articleTitle,
  locale,
}: ArticleReportActionProps) {
  const [open, setOpen] = useState(false);

  if (!enabled) return null;

  const copy = getModerationCopy(locale);

  return (
    <div className="nw-moderation-entry" data-testid="article-moderation-entry">
      <button
        type="button"
        className="nw-btn nw-moderation-trigger"
        onClick={() => setOpen(true)}
      >
        {copy.reportTriggerLabel}
      </button>
      <ReportDialog
        open={open}
        targetType="article"
        targetId={articleSlug}
        targetTitle={articleTitle}
        locale={locale}
        endpoint="/api/authoring/moderation/reports"
        onClose={() => setOpen(false)}
      />
    </div>
  );
}
