import {
  useLoaderData,
  type HeadersFunction,
  type LoaderFunctionArgs,
  type MetaFunction,
} from "react-router";
import { LiteraryDiscoveryWorkbench } from "@/components/public/literary-discovery-workbench.tsx";
import {
  getDiscoveryCopy,
  type DiscoveryLocale,
} from "@/lib/discovery/discovery-copy.ts";
import type { SearchableWork } from "@/lib/discovery/literary-search-index.ts";
import type { ReadingTrail } from "@/lib/discovery/reading-trail-model.ts";
import { PRIVATE_PAGE_HEADERS } from "../lib/http-policy.ts";

const CURATED_WORKS: SearchableWork[] = [
  {
    id: "nw-work-1",
    slug: "rain-on-the-harbor",
    title: "港口的夜雨与孤灯",
    subtitle: "冬日码头散文记",
    authorName: "林晚照",
    authorHandle: "linwanzhao",
    language: "zh-CN",
    category: "essay",
    tags: ["城市", "夜雨", "港口"],
    excerpt: "冬夜的港口总有一种金属般的寂静，雨滴敲打集装箱顶。",
    body: "冬夜的港口总有一种金属般的寂静，雨滴敲打集装箱顶。远处的塔吊在雾中缓慢旋转，像是一座失眠的钟楼。",
    wordCount: 2800,
    readingMinutes: 8,
    publishedAt: "2026-11-15T10:00:00Z",
    issueSlug: "issue-12",
    workGroupId: "grp-harbor",
  },
  {
    id: "nw-work-2",
    slug: "rain-on-the-harbor-en",
    title: "Night Rain Over the Harbor",
    subtitle: "A Winter Pier Essay",
    authorName: "Lin Wanzhao",
    authorHandle: "linwanzhao",
    language: "en",
    category: "essay",
    tags: ["city", "rain", "harbor"],
    excerpt: "Winter harbors carry a metallic hush as rain drums on shipping containers.",
    body: "Winter harbors carry a metallic hush as rain drums on shipping containers. Distant cranes pivot through the fog like insomniac bell towers.",
    wordCount: 2400,
    readingMinutes: 9,
    publishedAt: "2026-11-16T10:00:00Z",
    issueSlug: "issue-12",
    workGroupId: "grp-harbor",
  },
];

const CURATED_TRAILS: ReadingTrail[] = [
  {
    id: "trail-coastal",
    slug: "coastal-nocturnes",
    title: "海岸夜曲阅读路径",
    subtitle: "从港口散文与双语译本进入当代城市书写",
    curatorName: "无浪潮编辑部",
    difficulty: "intermediate",
    tags: ["港口", "双语", "散文"],
    updatedAt: "2026-12-20T00:00:00Z",
    stops: [
      {
        stopId: "stop-1",
        workId: "nw-work-1",
        order: 1,
        curatorNote: "先读中文原作，体会冷峻的工业听觉意象。",
        prerequisiteStopIds: [],
      },
      {
        stopId: "stop-2",
        workId: "nw-work-2",
        order: 2,
        curatorNote: "对照英文译本，观察句式节律与隐喻转换。",
        prerequisiteStopIds: ["stop-1"],
      },
    ],
  },
];

export function loader({ request }: LoaderFunctionArgs) {
  const url = new URL(request.url);
  const locale: DiscoveryLocale = url.pathname.startsWith("/en/") ? "en" : "zh";
  const initialQuery = url.searchParams.get("q") ?? "";
  return { locale, initialQuery };
}

export const headers: HeadersFunction = () => PRIVATE_PAGE_HEADERS;

export const meta: MetaFunction<typeof loader> = ({ loaderData }) => {
  const locale: DiscoveryLocale = loaderData?.locale === "en" ? "en" : "zh";
  const copy = getDiscoveryCopy(locale);
  return [
    { title: `${copy.heading} · No Wave` },
    { name: "description", content: copy.subtitle },
  ];
};

export default function DiscoverRoute() {
  const { locale, initialQuery } = useLoaderData<typeof loader>();
  return (
    <main id="top" tabIndex={-1} className="nw-w nw-head" data-route="discover">
      <LiteraryDiscoveryWorkbench
        locale={locale}
        works={CURATED_WORKS}
        trails={CURATED_TRAILS}
        initialQuery={initialQuery}
      />
    </main>
  );
}
