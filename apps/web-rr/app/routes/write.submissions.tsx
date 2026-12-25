import {
  redirect,
  type HeadersFunction,
  type LoaderFunctionArgs,
  type MetaFunction,
} from "react-router";
import { hasUsableSession, sessionMarkerFrom } from "@no-wave/web-http";
import { SubmissionsDeskWorkbench } from "@/components/authoring/submissions-desk-workbench.tsx";
import type {
  BlindReaderBallot,
  BlindRedactionInput,
} from "@/lib/submissions/blind-review-engine.ts";
import type { SerializedWorkPlan } from "@/lib/submissions/serialization-planner.ts";
import { getSubmissionsDeskCopy } from "@/lib/submissions/submissions-copy.ts";
import { PRIVATE_PAGE_HEADERS } from "../lib/http-policy.ts";

const SAMPLE_SUBMISSION: BlindRedactionInput = {
  manuscriptTitle: "港口雾夜手记",
  bodyText:
    "作者：林晚照 (lin@example.com, @linwanzhao)\n\n冬夜的港口总有一种金属般的寂静，雨滴敲打集装箱顶，远处的塔吊在雾中缓慢旋转。",
  authorName: "林晚照",
  authorEmail: "lin@example.com",
  authorHandle: "@linwanzhao",
};

const SAMPLE_BALLOTS: BlindReaderBallot[] = [
  {
    readerId: "reader-1",
    readerRole: "first_reader",
    submittedAtIso: "2026-12-20T09:00:00Z",
    scores: { voice: 5, structure: 4, originality: 5, craft: 5, thematicFit: 4 },
    vote: "strong_yes",
    craftNotes: "意象凝练，听觉与光影层次极为克制。",
  },
  {
    readerId: "reader-2",
    readerRole: "genre_editor",
    submittedAtIso: "2026-12-21T14:00:00Z",
    scores: { voice: 4, structure: 4, originality: 4, craft: 5, thematicFit: 5 },
    vote: "yes",
    craftNotes: "适合编入冬季城市特辑。",
  },
];

const SAMPLE_SERIAL_PLAN: SerializedWorkPlan = {
  seriesId: "ser-harbor",
  seriesSlug: "harbor-chronicles",
  seriesTitle: "港口编年史",
  authorName: "林晚照",
  cadence: "weekly",
  launchDateIso: "2027-01-01",
  chapters: [
    {
      chapterNumber: 1,
      slug: "harbor-ch-1",
      title: "第一章 · 雾夜码头",
      wordCount: 3200,
      language: "zh-CN",
      accessTier: "public",
      summary: "冬夜集装箱码头的开篇独白。",
      readyForRelease: true,
    },
    {
      chapterNumber: 2,
      slug: "harbor-ch-2",
      title: "第二章 · 未寄出的信",
      wordCount: 3400,
      language: "zh-CN",
      accessTier: "subscriber_early",
      summary: "旧邮局地下室的书信档案。",
      readyForRelease: true,
    },
  ],
};

/**
 * Submissions Intake, Blind Peer Review & Serialization Desk (`/write/submissions`).
 */
export function loader({ request }: LoaderFunctionArgs) {
  if (!hasUsableSession(sessionMarkerFrom(request))) {
    throw redirect("/sign-in?next=%2Fwrite%2Fsubmissions", {
      headers: PRIVATE_PAGE_HEADERS,
    });
  }
  return null;
}

export const headers: HeadersFunction = () => PRIVATE_PAGE_HEADERS;

export const meta: MetaFunction = () => {
  const copy = getSubmissionsDeskCopy("zh");
  return [
    { title: `${copy.heading} · 无浪潮` },
    { name: "robots", content: "noindex, nofollow" },
  ];
};

export default function WriteSubmissionsRoute() {
  return (
    <main
      id="top"
      tabIndex={-1}
      className="nw-w nw-head nw-private-page"
      data-route="write-submissions"
    >
      <SubmissionsDeskWorkbench
        locale="zh"
        packetId="NW-2026-ESS-001"
        submission={SAMPLE_SUBMISSION}
        ballots={SAMPLE_BALLOTS}
        serialPlan={SAMPLE_SERIAL_PLAN}
        editorName="无浪潮编辑部"
        issueTitle="第十二期"
      />
    </main>
  );
}
