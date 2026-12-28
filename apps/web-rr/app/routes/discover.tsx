import {
  useLoaderData,
  type HeadersFunction,
  type LoaderFunctionArgs,
  type MetaFunction,
} from "react-router";
import { LiteraryDiscoveryWorkbench } from "@/components/public/literary-discovery-workbench.tsx";
import type { ArticleView, Locale, WorkType } from "@/lib/content.ts";
import {
  getDiscoveryCopy,
  type DiscoveryLocale,
} from "@/lib/discovery/discovery-copy.ts";
import type { SearchableWork } from "@/lib/discovery/literary-search-index.ts";
import type { ReadingTrail } from "@/lib/discovery/reading-trail-model.ts";
import { PRIVATE_PAGE_HEADERS } from "../lib/http-policy.ts";
import { localeFor } from "../lib/locale.ts";
import { metaDescriptors, siteUrlFromMatches } from "../lib/meta.ts";
import { publicContentSource } from "../lib/runtime.ts";

const DISCOVERY_LIVE_WORKS_LIMIT = 100;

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

function mapWorkTypeToCategory(workType: WorkType): string {
  switch (workType) {
    case "novel":
      return "fiction";
    case "poetry":
      return "poetry";
    default:
      return "essay";
  }
}

function extractArticleBodyText(article: ArticleView): string {
  const parts: string[] = [];
  for (const block of article.contentBlocks) {
    if ("text" in block && typeof block.text === "string" && block.text.trim()) {
      parts.push(block.text.trim());
    } else if (block.type === "list") {
      parts.push(...block.items.filter((item) => item.trim().length > 0));
    }
  }
  if (parts.length > 0) {
    return parts.join("\n");
  }
  if (article.listPreview?.poemLines?.length) {
    return article.listPreview.poemLines.join("\n");
  }
  return article.description;
}

function articleViewToSearchableWork(article: ArticleView): SearchableWork {
  const body = extractArticleBodyText(article);
  const wordCount =
    article.listPreview?.length ??
    Math.max(1, body.replace(/\s+/g, " ").trim().length);
  const readingMinutes = Math.max(1, Math.ceil(wordCount / 320));
  return {
    id: `pub-${article.slug}`,
    slug: article.slug,
    title: article.title,
    subtitle: article.description,
    authorName: article.author.displayName,
    authorHandle: article.author.username,
    language: article.locale,
    category: mapWorkTypeToCategory(article.workType),
    tags: article.tags,
    excerpt: article.description,
    body,
    wordCount,
    readingMinutes,
    publishedAt: article.publishedAt,
  };
}

export async function loader({ request, url }: LoaderFunctionArgs) {
  const locale: DiscoveryLocale = localeFor(url) === "en" ? "en" : "zh";
  const apiLocale: Locale = locale === "en" ? "en" : "zh-CN";
  const initialQuery = (url.searchParams.get("q") ?? "").slice(0, 100);

  let liveWorks: SearchableWork[] = [];
  let dataSource: "live_api" | "curated_fallback" = "curated_fallback";

  try {
    const source = publicContentSource(request);
    // Only queries the public published-articles endpoint (never drafts or deleted works).
    const articles = await source.listPublicArticles({
      locale: apiLocale,
      query: initialQuery || undefined,
      limit: DISCOVERY_LIVE_WORKS_LIMIT,
    });
    if (articles.length > 0) {
      liveWorks = articles.map(articleViewToSearchableWork);
      dataSource = "live_api";
    }
  } catch {
    // Graceful degradation when upstream API is unavailable in standalone or offline runs.
    dataSource = "curated_fallback";
  }

  const seenSlugs = new Set(liveWorks.map((work) => work.slug));
  const mergedWorks: SearchableWork[] = [
    ...liveWorks,
    ...CURATED_WORKS.filter((work) => !seenSlugs.has(work.slug)),
  ];

  return {
    locale,
    initialQuery,
    works: mergedWorks,
    dataSource,
    liveWorkCount: liveWorks.length,
  };
}

export const headers: HeadersFunction = () => PRIVATE_PAGE_HEADERS;

export const meta: MetaFunction<typeof loader> = ({ loaderData, matches }) => {
  const locale: DiscoveryLocale = loaderData?.locale === "en" ? "en" : "zh";
  const copy = getDiscoveryCopy(locale);
  const origin = siteUrlFromMatches(matches) ?? "https://no-wave.example";
  const zhUrl = new URL("/discover", origin).toString();
  const enUrl = new URL("/en/discover", origin).toString();
  const canonical = locale === "en" ? enUrl : zhUrl;
  return metaDescriptors({
    title: copy.heading,
    description: copy.subtitle,
    alternates: {
      canonical,
      languages: {
        "zh-CN": zhUrl,
        en: enUrl,
      },
    },
    openGraph: {
      type: "website",
      title: copy.heading,
      description: copy.subtitle,
      url: canonical,
      locale: locale === "en" ? "en_US" : "zh_CN",
    },
  });
};

export default function DiscoverRoute() {
  const { locale, initialQuery, works, dataSource, liveWorkCount } =
    useLoaderData<typeof loader>();
  return (
    <main
      id="top"
      tabIndex={-1}
      className="nw-w nw-head"
      data-route="discover"
      data-catalog-source={dataSource}
      data-live-work-count={liveWorkCount}
    >
      <LiteraryDiscoveryWorkbench
        locale={locale}
        works={works}
        trails={CURATED_TRAILS}
        initialQuery={initialQuery}
      />
    </main>
  );
}
