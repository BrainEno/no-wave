/**
 * Component State Matrix & Design-System Audit Catalog (#361 & #284).
 *
 * Enumerates canonical UI states (default, loading, empty, error, disabled)
 * across No-Wave's core editorial, authoring, and moderation components so
 * `/dev/components` and automated visual audits can verify visual consistency
 * without duplicating copy or scattering inline Chinese strings in TSX files.
 */

export type MatrixLocale = "zh-CN" | "en";

export type ComponentStateId =
  | "default"
  | "loading"
  | "empty"
  | "error"
  | "disabled";

export type MatrixComponentGroup = "editorial" | "authoring" | "moderation";

export type LocalizedText = Readonly<Record<MatrixLocale, string>>;

export type ComponentStateSpecimen = Readonly<{
  stateId: ComponentStateId;
  badge: LocalizedText;
  summary: LocalizedText;
  expectedAriaRole: "region" | "status" | "alert" | "dialog" | "article";
  minTouchTargetPx: number;
  requiredTokens: readonly string[];
}>;

export type ComponentMatrixEntry = Readonly<{
  id: string;
  group: MatrixComponentGroup;
  title: LocalizedText;
  routeExamples: readonly string[];
  description: LocalizedText;
  specimens: readonly ComponentStateSpecimen[];
}>;

export type MatrixAuditSummary = Readonly<{
  totalComponents: number;
  totalSpecimens: number;
  coveredStates: readonly ComponentStateId[];
  minTouchTargetViolations: readonly string[];
  undeclaredTokenReferences: readonly string[];
  passed: boolean;
}>;

export const DECLARED_V3_TOKENS: readonly string[] = Object.freeze([
  "--paper",
  "--paper-2",
  "--ink",
  "--or",
  "--red",
  "--t2",
  "--ti",
  "--on-image",
  "--rail",
  "--accent-text",
  "--line",
  "--line-2",
  "--field",
  "--wash",
  "--ok",
  "--f-sf",
  "--f-zh",
  "--f-ss",
  "--f-body",
  "--f-mono",
  "--space-1",
  "--space-2",
  "--space-3",
  "--space-4",
  "--space-5",
  "--space-6",
  "--space-8",
  "--radius-xs",
  "--radius-sm",
  "--radius-md",
  "--radius-lg",
  "--radius-panel",
  "--radius-pill",
]);

export const STATE_MATRIX_COPY: Record<
  MatrixLocale,
  Readonly<{
    heading: string;
    subtitle: string;
    allGroupsLabel: string;
    allStatesLabel: string;
    routesLabel: string;
    tokensLabel: string;
    touchTargetLabel: string;
    emptyFilterMessage: string;
    groupLabels: Record<MatrixComponentGroup, string>;
    stateLabels: Record<ComponentStateId, string>;
  }>
> = Object.freeze({
  "zh-CN": {
    heading: "组件状态矩阵",
    subtitle:
      "按状态（默认 / 加载 / 空态 / 错误 / 禁用）核对核心组件在铅字与朱印 v3 视觉体系下的一致性。",
    allGroupsLabel: "全部模块",
    allStatesLabel: "全部状态",
    routesLabel: "使用路由",
    tokensLabel: "依赖令牌",
    touchTargetLabel: "触控最小高度",
    emptyFilterMessage: "当前筛选条件下没有匹配的组件状态样本。",
    groupLabels: {
      editorial: "阅读与版面",
      authoring: "写作台",
      moderation: "审核与治理",
    },
    stateLabels: {
      default: "默认态",
      loading: "加载态",
      empty: "空态",
      error: "错误态",
      disabled: "禁用态",
    },
  },
  en: {
    heading: "Component State Matrix",
    subtitle:
      "Verify core components across default, loading, empty, error, and disabled states under the v3 visual token system.",
    allGroupsLabel: "All groups",
    allStatesLabel: "All states",
    routesLabel: "Routes",
    tokensLabel: "Required tokens",
    touchTargetLabel: "Min touch target",
    emptyFilterMessage: "No component state specimens match the active filter.",
    groupLabels: {
      editorial: "Editorial",
      authoring: "Authoring",
      moderation: "Moderation",
    },
    stateLabels: {
      default: "Default",
      loading: "Loading",
      empty: "Empty",
      error: "Error",
      disabled: "Disabled",
    },
  },
});

export const COMPONENT_STATE_MATRIX: readonly ComponentMatrixEntry[] =
  Object.freeze([
    {
      id: "article-archive-list",
      group: "editorial",
      title: {
        "zh-CN": "作品目录列表",
        en: "Article Archive List",
      },
      routeExamples: ["/", "/articles", "/en", "/tags/:slug"],
      description: {
        "zh-CN": "首页与归档页的核心作品列表，遵循单列节奏与朱印编号。",
        en: "Primary literary archive list on home, archive, and tag pages.",
      },
      specimens: [
        {
          stateId: "default",
          badge: { "zh-CN": "已加载", en: "Populated" },
          summary: {
            "zh-CN": "展示标题、作者、文体标签与发布日期，无横向溢出。",
            en: "Displays title, author, work-type tag, and date without horizontal overflow.",
          },
          expectedAriaRole: "article",
          minTouchTargetPx: 44,
          requiredTokens: ["--paper", "--ink", "--t2", "--line", "--f-zh"],
        },
        {
          stateId: "loading",
          badge: { "zh-CN": "加载中", en: "Loading" },
          summary: {
            "zh-CN": "保留版心骨架高度，避免首屏 CLS 抖动。",
            en: "Preserves column height to prevent above-the-fold layout shift.",
          },
          expectedAriaRole: "status",
          minTouchTargetPx: 44,
          requiredTokens: ["--paper-2", "--line"],
        },
        {
          stateId: "empty",
          badge: { "zh-CN": "暂无作品", en: "Empty" },
          summary: {
            "zh-CN": "清晰说明当前筛选无作品，并提供返回目录入口。",
            en: "Explains empty filter cleanly with a link back to the archive.",
          },
          expectedAriaRole: "region",
          minTouchTargetPx: 44,
          requiredTokens: ["--paper", "--t2", "--line"],
        },
      ],
    },
    {
      id: "writing-recovery-banner",
      group: "authoring",
      title: {
        "zh-CN": "本机草稿恢复横幅",
        en: "Writing Recovery Banner",
      },
      routeExamples: ["/write"],
      description: {
        "zh-CN": "检测到本机未保存快照或保存结果未知时提示作者显式恢复或导出。",
        en: "Prompts authors to explicitly restore or export local unsaved draft snapshots.",
      },
      specimens: [
        {
          stateId: "default",
          badge: { "zh-CN": "发现本机快照", en: "Snapshot Ready" },
          summary: {
            "zh-CN": "列出快照时间、字数与摘要预览，并提供恢复/导出/忽略按钮。",
            en: "Shows timestamp, word count, excerpt preview, and restore/export/dismiss actions.",
          },
          expectedAriaRole: "region",
          minTouchTargetPx: 44,
          requiredTokens: ["--paper-2", "--ink", "--t2", "--line", "--f-ss"],
        },
        {
          stateId: "error",
          badge: { "zh-CN": "上次保存结果未知", en: "Uncertain Save" },
          summary: {
            "zh-CN": "以朱色边框强调需先核对服务器目录，再解除保存拦截。",
            en: "Highlights with vermilion border requiring server verification before save.",
          },
          expectedAriaRole: "alert",
          minTouchTargetPx: 44,
          requiredTokens: ["--paper-2", "--or", "--ink", "--f-zh"],
        },
        {
          stateId: "disabled",
          badge: { "zh-CN": "默认关闭", en: "Off by Default" },
          summary: {
            "zh-CN": "未显式启用本机恢复时不渲染恢复条，不写入浏览器存储。",
            en: "Renders nothing and writes zero browser storage until explicitly enabled.",
          },
          expectedAriaRole: "status",
          minTouchTargetPx: 44,
          requiredTokens: ["--paper", "--t2"],
        },
      ],
    },
    {
      id: "moderation-report-trigger",
      group: "moderation",
      title: {
        "zh-CN": "内容举报入口与弹窗",
        en: "Moderation Report Trigger",
      },
      routeExamples: ["/articles/:slug", "/authors/:handle"],
      description: {
        "zh-CN": "遵循 ADR 0026 默认关闭约束，仅在服务端开启且非本人内容时显示。",
        en: "Strictly hidden when MODERATION_ENABLED=false; accessible modal when enabled.",
      },
      specimens: [
        {
          stateId: "disabled",
          badge: { "zh-CN": "默认隐藏", en: "Hidden (Default)" },
          summary: {
            "zh-CN": "MODERATION_ENABLED=false 时组件返回 null，零 DOM 残留。",
            en: "Returns null with zero DOM footprint when MODERATION_ENABLED=false.",
          },
          expectedAriaRole: "status",
          minTouchTargetPx: 44,
          requiredTokens: ["--paper", "--ink"],
        },
        {
          stateId: "default",
          badge: { "zh-CN": "可举报", en: "Eligible" },
          summary: {
            "zh-CN": "胶囊按钮触发模态框，带原因分类、500 字上限与幂等键。",
            en: "Pill trigger opens dialog with reason category, 500-char limit, and idempotency key.",
          },
          expectedAriaRole: "dialog",
          minTouchTargetPx: 44,
          requiredTokens: [
            "--paper",
            "--ink",
            "--t2",
            "--line-2",
            "--field",
            "--radius-pill",
            "--radius-panel",
          ],
        },
        {
          stateId: "error",
          badge: { "zh-CN": "提交失败", en: "Submit Error" },
          summary: {
            "zh-CN": "保留用户输入并在 role=alert 区域提示错误，允许重试。",
            en: "Preserves user input and displays error in role=alert region for retry.",
          },
          expectedAriaRole: "alert",
          minTouchTargetPx: 44,
          requiredTokens: ["--accent-text", "--paper", "--ink"],
        },
      ],
    },
  ]);

export function filterComponentStateMatrix(
  entries: readonly ComponentMatrixEntry[],
  group: MatrixComponentGroup | "all",
  stateId: ComponentStateId | "all",
): readonly ComponentMatrixEntry[] {
  return entries
    .filter((entry) => group === "all" || entry.group === group)
    .map((entry) => ({
      ...entry,
      specimens:
        stateId === "all"
          ? entry.specimens
          : entry.specimens.filter((s) => s.stateId === stateId),
    }))
    .filter((entry) => entry.specimens.length > 0);
}

export function auditComponentStateMatrix(
  entries: readonly ComponentMatrixEntry[] = COMPONENT_STATE_MATRIX,
  declaredTokens: readonly string[] = DECLARED_V3_TOKENS,
): MatrixAuditSummary {
  const tokenSet = new Set(declaredTokens);
  const coveredStateSet = new Set<ComponentStateId>();
  const minTouchTargetViolations: string[] = [];
  const undeclaredTokenReferences: string[] = [];
  let totalSpecimens = 0;

  for (const entry of entries) {
    for (const specimen of entry.specimens) {
      totalSpecimens += 1;
      coveredStateSet.add(specimen.stateId);

      if (specimen.minTouchTargetPx < 44) {
        minTouchTargetViolations.push(
          `${entry.id}:${specimen.stateId} (${specimen.minTouchTargetPx}px < 44px)`,
        );
      }

      for (const token of specimen.requiredTokens) {
        if (!tokenSet.has(token)) {
          undeclaredTokenReferences.push(`${entry.id}:${specimen.stateId}:${token}`);
        }
      }
    }
  }

  return Object.freeze({
    totalComponents: entries.length,
    totalSpecimens,
    coveredStates: Object.freeze(Array.from(coveredStateSet)),
    minTouchTargetViolations: Object.freeze(minTouchTargetViolations),
    undeclaredTokenReferences: Object.freeze(undeclaredTokenReferences),
    passed:
      minTouchTargetViolations.length === 0 &&
      undeclaredTokenReferences.length === 0 &&
      totalSpecimens > 0,
  });
}
