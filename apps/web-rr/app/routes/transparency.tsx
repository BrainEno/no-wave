import {
  useLoaderData,
  type HeadersFunction,
  type LinksFunction,
  type LoaderFunctionArgs,
  type MetaFunction,
} from "react-router";
import { TransparencyReportView } from "@/components/governance/transparency-report-view.tsx";
import governanceStyles from "../../../../packages/web-ui/src/components/governance/governance.css?url";
import type { GovernanceLocale } from "@/lib/governance/governance-types.ts";
import { loadPublicTransparencyReport } from "../lib/governance-loader.ts";
import { PUBLIC_PAGE_HEADERS } from "../lib/http-policy.ts";

export const links: LinksFunction = () => [
  { rel: "stylesheet", href: governanceStyles },
];

export async function loader({ request }: LoaderFunctionArgs) {
  const url = new URL(request.url);
  const locale: GovernanceLocale =
    url.pathname === "/en/transparency" || url.pathname.startsWith("/en/")
      ? "en"
      : "zh-CN";
  const result = await loadPublicTransparencyReport();
  return {
    locale,
    report: result.report,
    unavailableReason: result.unavailableReason,
  };
}

export const headers: HeadersFunction = () => PUBLIC_PAGE_HEADERS;

export const meta: MetaFunction<typeof loader> = ({ loaderData }) =>
  loaderData?.locale === "en"
    ? [
        { title: "Platform Governance & Transparency Report | No Wave" },
        {
          name: "description",
          content:
            "Zero-PII platform governance metrics, active policy rubric, and immutable transparency snapshots.",
        },
      ]
    : [
        { title: "平台治理与透明度报告 | 无浪潮" },
        {
          name: "description",
          content:
            "无浪潮 ADR 0026 零隐私治理透明度报告、现行准则红线与历史季度快照。",
        },
      ];

export default function TransparencyRoute() {
  const { locale, report, unavailableReason } = useLoaderData<typeof loader>();
  return (
    <main id="top" tabIndex={-1} className="nw-w nw-head" data-route="transparency">
      <TransparencyReportView
        locale={locale}
        report={report}
        unavailableMessage={unavailableReason ?? undefined}
      />
    </main>
  );
}
