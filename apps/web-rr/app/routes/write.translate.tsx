import {
  redirect,
  type HeadersFunction,
  type LoaderFunctionArgs,
  type MetaFunction,
} from "react-router";
import { hasUsableSession, sessionMarkerFrom } from "@no-wave/web-http";
import { ParallelCitationWorkbench } from "@/components/authoring/parallel-citation-workbench.tsx";
import type { GlossaryEntry } from "@/lib/editorial/bilingual-glossary.ts";
import type { CitableWork } from "@/lib/publishing/citation-engine.ts";
import { getSalonStudioCopy } from "@/lib/reader-salon/salon-copy.ts";
import { PRIVATE_PAGE_HEADERS } from "../lib/http-policy.ts";

const SAMPLE_ZH_SOURCE = `冬夜的港口总有一种金属般的寂静，雨滴敲打集装箱顶，远处的塔吊在雾中缓慢旋转。

我们在旧邮局的地下室整理了一整箱未寄出的信件，每一张信纸边缘都留有潮湿的盐渍。`;

const SAMPLE_EN_TARGET = `The winter harbor always carries a metallic stillness; rain taps against the container roofs while distant gantry cranes turn slowly in the fog.

In the basement of the old post office we sorted an entire crate of unsent letters, each sheet edged with damp salt stains.`;

const SAMPLE_GLOSSARY: GlossaryEntry[] = [
  {
    id: "term-nowave",
    zhTerm: "无浪潮",
    enTerm: "No Wave",
    forbiddenTranslations: ["No-Wave Magazine", "Waveless"],
    category: "proper_noun",
  },
  {
    id: "term-harbor",
    zhTerm: "旧邮局",
    enTerm: "old post office",
    forbiddenTranslations: ["ancient mail house"],
    category: "place",
  },
];

const SAMPLE_FOOTNOTE_DRAFT = `冬夜的港口总有一种金属般的寂静[^b]，我们在旧邮局地下室整理未寄出的信件[^a]。

[^a]: 档案编号 NW-1994-08，收藏于海港文献室。
[^b]: 初稿写于 2026 年冬至夜。`;

const SAMPLE_CITABLE_WORK: CitableWork = {
  id: "harbor-fog-notes",
  title: "港口雾夜手记",
  subtitle: "冬夜码头与书信档案",
  containerTitle: "无浪潮",
  contributors: [
    { familyName: "林", givenName: "晚照", displayName: "林晚照", role: "author" },
    { familyName: "Lin", givenName: "Claire", displayName: "Claire Lin", role: "translator" },
  ],
  publishedDate: "2026-12-20",
  volume: "4",
  issue: "12",
  pages: "14–32",
  publisher: "No Wave Press",
  url: "https://no-wave.example/issues/12/harbor-fog-notes",
  language: "zh-CN",
};

/**
 * Parallel Translation, Glossary, Stylometry & Citation Studio (`/write/translate`).
 */
export function loader({ request }: LoaderFunctionArgs) {
  if (!hasUsableSession(sessionMarkerFrom(request))) {
    throw redirect("/sign-in?next=%2Fwrite%2Ftranslate", {
      headers: PRIVATE_PAGE_HEADERS,
    });
  }
  return null;
}

export const headers: HeadersFunction = () => PRIVATE_PAGE_HEADERS;

export const meta: MetaFunction = () => {
  const copy = getSalonStudioCopy("zh");
  return [
    { title: `${copy.title} · 无浪潮` },
    { name: "robots", content: "noindex, nofollow" },
  ];
};

export default function WriteTranslateRoute() {
  return (
    <main
      id="top"
      tabIndex={-1}
      className="nw-w nw-head nw-private-page"
      data-route="write-translate"
    >
      <ParallelCitationWorkbench
        locale="zh"
        initialSourceText={SAMPLE_ZH_SOURCE}
        initialTargetText={SAMPLE_EN_TARGET}
        initialGlossary={SAMPLE_GLOSSARY}
        initialFootnoteDraft={SAMPLE_FOOTNOTE_DRAFT}
        initialWork={SAMPLE_CITABLE_WORK}
      />
    </main>
  );
}
