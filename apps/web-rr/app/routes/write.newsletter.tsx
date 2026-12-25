import {
  redirect,
  type HeadersFunction,
  type LoaderFunctionArgs,
  type MetaFunction,
} from "react-router";
import { hasUsableSession, sessionMarkerFrom } from "@no-wave/web-http";
import { NewsletterStudioWorkbench } from "@/components/authoring/newsletter-studio-workbench.tsx";
import { getNewsletterStudioCopy } from "@/lib/newsletter/newsletter-copy.ts";
import type { EditorialCalendarEvent } from "@/lib/newsletter/editorial-calendar.ts";
import type { NewsletterDigestDraft } from "@/lib/newsletter/newsletter-composer.ts";
import type {
  IssueDeliveryStats,
  SubscriberRecord,
} from "@/lib/newsletter/subscriber-analytics.ts";
import { PRIVATE_PAGE_HEADERS } from "../lib/http-policy.ts";

const INITIAL_DRAFT: NewsletterDigestDraft = {
  issueNumber: 12,
  subject: "冬夜港口来信：第十二期无浪潮通讯",
  preheader: "本期精选港口散文、翻译手记与冬季阅读路径。",
  locale: "zh-CN",
  publicationName: "无浪潮 No Wave",
  editorialIntro: "我们将本周新刊与编辑部注记整理进这封信，祝冬夜阅读安宁。",
  editorName: "无浪潮编辑部",
  sendDateIso: "2026-12-25T08:00:00Z",
  webViewUrl: "https://nowave.press/issues/12",
  unsubscribeUrl: "https://nowave.press/unsubscribe",
  unsubscribeMailto: "mailto:unsub@nowave.press?subject=unsubscribe",
  postalAddress: "No Wave Press · Editorial Desk",
  featured: [
    {
      id: "nl-1",
      title: "港口的夜雨与孤灯",
      authorName: "林晚照",
      category: "散文",
      excerpt: "冬夜的港口总有一种金属般的寂静，雨滴敲打集装箱顶。",
      url: "https://nowave.press/articles/rain-on-the-harbor",
      readingMinutes: 8,
    },
  ],
};

const INITIAL_SUBSCRIBERS: SubscriberRecord[] = [
  {
    id: "sub-1",
    subscribedAt: "2026-09-01T00:00:00Z",
    status: "active",
    emailsReceived90d: 10,
    opens90d: 8,
    clicks90d: 3,
    lastEngagedAt: "2026-12-20T00:00:00Z",
    activeMonths: ["2026-09", "2026-10", "2026-11", "2026-12"],
  },
];

const INITIAL_STATS: IssueDeliveryStats[] = [
  {
    issueId: "issue-11",
    issueTitle: "Issue 11",
    sentAt: "2026-12-10T08:00:00Z",
    sent: 1200,
    delivered: 1192,
    opened: 640,
    clicked: 185,
    hardBounced: 4,
    softBounced: 4,
    spamComplaints: 0,
    unsubscribed: 3,
  },
];

const INITIAL_EVENTS: EditorialCalendarEvent[] = [
  {
    uid: "nw-issue-12-embargo@nowave.press",
    title: "第十二期解禁发布",
    kind: "issue_embargo",
    startsAtIso: "2026-12-25T08:00:00.000Z",
    endsAtIso: "2026-12-25T09:00:00.000Z",
    ownerName: "无浪潮编辑部",
    issueSlug: "issue-12",
  },
];

/**
 * Newsletter Digest, Subscriber Analytics & Editorial Calendar Studio (`/write/newsletter`).
 */
export function loader({ request }: LoaderFunctionArgs) {
  if (!hasUsableSession(sessionMarkerFrom(request))) {
    throw redirect("/sign-in?next=%2Fwrite%2Fnewsletter", {
      headers: PRIVATE_PAGE_HEADERS,
    });
  }
  return null;
}

export const headers: HeadersFunction = () => PRIVATE_PAGE_HEADERS;

export const meta: MetaFunction = () => {
  const copy = getNewsletterStudioCopy("zh");
  return [
    { title: `${copy.heading} · 无浪潮` },
    { name: "robots", content: "noindex, nofollow" },
  ];
};

export default function WriteNewsletterRoute() {
  return (
    <main
      id="top"
      tabIndex={-1}
      className="nw-w nw-head nw-private-page"
      data-route="write-newsletter"
    >
      <NewsletterStudioWorkbench
        locale="zh"
        initialDraft={INITIAL_DRAFT}
        subscribers={INITIAL_SUBSCRIBERS}
        issueStats={INITIAL_STATS}
        calendarEvents={INITIAL_EVENTS}
      />
    </main>
  );
}
