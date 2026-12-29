import type { Locale } from "../content.ts";
import type {
  CraftSuggestion,
  RhythmBucketId,
} from "./live-craft-diagnostics.ts";
import type { QuoteStyle, TypographyRuleId } from "./typography-polisher.ts";

export interface CraftStudioCopy {
  readonly panelAriaLabel: string;
  readonly title: string;
  readonly subtitle: string;
  readonly closeLabel: string;
  readonly whisperButton: string;
  readonly typewriterButton: string;
  readonly typewriterTitle: string;
  readonly tabs: {
    readonly diagnostics: string;
    readonly typography: string;
    readonly sprint: string;
  };
  readonly diagnostics: {
    readonly empty: string;
    readonly overallScore: string;
    readonly rhythmScore: string;
    readonly concisenessScore: string;
    readonly structureScore: string;
    readonly typographyScore: string;
    readonly rhythmHeading: string;
    readonly buckets: Readonly<Record<RhythmBucketId, string>>;
    readonly fillersHeading: string;
    readonly fillersNone: string;
    readonly fillerDensity: (count: number, perK: number) => string;
    readonly suggestionsHeading: string;
    readonly suggestionsNone: string;
    readonly openPolisherCta: string;
    readonly formatSuggestion: (item: CraftSuggestion) => string;
  };
  readonly typography: {
    readonly heading: string;
    readonly subtitle: string;
    readonly quoteStyleLabel: string;
    readonly quoteStyles: Readonly<Record<QuoteStyle, string>>;
    readonly rules: Readonly<Record<TypographyRuleId, string>>;
    readonly summaryFound: (count: number, protectedCount: number) => string;
    readonly summaryClean: string;
    readonly applyAllLabel: (count: number) => string;
    readonly appliedStatus: (count: number) => string;
    readonly undoHint: string;
    readonly previewHeading: string;
    readonly paragraphBadge: (index: number) => string;
  };
}

const ZH_COPY: CraftStudioCopy = {
  panelAriaLabel: "写作工坊：实时文风、排版规范与写作冲刺",
  title: "写作工坊",
  subtitle:
    "本地实时运行，所有排版修改均进入编辑器撤销栈，可随时 Cmd/Ctrl+Z 还原。",
  closeLabel: "收起",
  whisperButton: "写作工坊",
  typewriterButton: "打字机居中",
  typewriterTitle: "打字时自动将当前行保持在视口黄金视野位置",
  tabs: {
    diagnostics: "文风与节奏",
    typography: "排版规范化",
    sprint: "冲刺与热力图",
  },
  diagnostics: {
    empty: "写下几句话后，这里会实时呈现句长分布、高频虚词与段落呼吸感。",
    overallScore: "综合文气指数",
    rhythmScore: "节奏",
    concisenessScore: "凝练",
    structureScore: "段落",
    typographyScore: "排版",
    rhythmHeading: "句长分布（短 / 中 / 长 / 超长）",
    buckets: {
      short: "短句 (≤12)",
      medium: "中句 (13–30)",
      long: "长句 (31–55)",
      marathon: "超长句 (>55)",
    },
    fillersHeading: "高频虚词 / 惯用缓冲词",
    fillersNone: "当前文稿未检出明显的高频虚词堆叠。",
    fillerDensity: (count, perK) => `${count} 次（每千字 ${perK}）`,
    suggestionsHeading: "润色建议",
    suggestionsNone: "目前节奏、段落与标点都很稳健，继续保持创作心流。",
    openPolisherCta: "前往排版规范化预览 →",
    formatSuggestion: (item) => {
      switch (item.kind) {
        case "typography-polish":
          return `发现 ${item.metricValue} 处可规范化的中英文间距或标点，可在「排版规范化」页逐条预览。`;
        case "dense-paragraph":
          return `第 ${(item.paragraphIndex ?? 0) + 1} 段较长（约 ${item.metricValue} 字），可考虑在语义转折处拆段透气。`;
        case "marathon-sentences":
          return `全稿有 ${item.metricValue} 句超过 55 字的超长句，可检查是否需要切分以增强呼吸感。`;
        case "monotone-rhythm":
          return `句长变化幅度偏低（起伏度 ${item.metricValue}%），适当穿插短句可增强节奏层次。`;
        case "filler-overuse":
          return `「${item.detailTerm ?? ""}」出现 ${item.metricValue} 次，可酌情删减以让句意更笃定。`;
        case "dialogue-imbalance":
          return `对话与叙述比例偏高或偏低（${item.metricValue}%），可按文体需要平衡。`;
      }
    },
  },
  typography: {
    heading: "中英文文学排版规范化",
    subtitle: "自动跳过 URL、邮箱、行内代码、日期与小数，仅规范正文文本节点。",
    quoteStyleLabel: "中文引号样式",
    quoteStyles: {
      curly: "弯引号 “ ”",
      corner: "直角引号 「 」",
    },
    rules: {
      panguSpacing: "中英文与数字盘古间距",
      cjkPunctuation: "中文邻接半角标点转全角",
      cjkEllipsis: "省略号统一为 ……",
      cjkEmDash: "破折号统一为 ——",
      smartQuotes: "中文直引号转配对引号",
      collapseSpaces: "清除标点旁多余空格",
      trimParagraphEdges: "清理段落首尾多余空白",
      fullwidthAlnum: "全角字母数字转半角",
    },
    summaryFound: (count, protectedCount) =>
      `检出 ${count} 处可规范项（已自动保护 ${protectedCount} 处链接/代码/日期）。`,
    summaryClean: "当前正文排版干净整洁，无需修改。",
    applyAllLabel: (count) => `一键应用已勾选规则（${count} 处）`,
    appliedStatus: (count) =>
      `已应用 ${count} 处排版规范（可按 Ctrl/Cmd+Z 撤销）。`,
    undoHint:
      "所有改动均通过安全事务写回编辑器，不会破坏加粗、斜体或链接格式。",
    previewHeading: "变更预览（前 24 处）",
    paragraphBadge: (index) => `第 ${index + 1} 段`,
  },
};

const EN_COPY: CraftStudioCopy = {
  panelAriaLabel:
    "Craft Studio: Live Stylometry, Typography Polisher, and Writing Sprints",
  title: "Craft Studio",
  subtitle:
    "Runs locally in real time. Typography edits push cleanly onto the editor undo stack.",
  closeLabel: "Close",
  whisperButton: "Craft Studio",
  typewriterButton: "Typewriter",
  typewriterTitle:
    "Keep the active writing line comfortably centered as you type",
  tabs: {
    diagnostics: "Stylometry",
    typography: "Typography",
    sprint: "Sprint & Journal",
  },
  diagnostics: {
    empty:
      "Write a few sentences to inspect rhythm distribution, filler words, and paragraph pacing.",
    overallScore: "Craft Index",
    rhythmScore: "Rhythm",
    concisenessScore: "Conciseness",
    structureScore: "Pacing",
    typographyScore: "Typography",
    rhythmHeading: "Sentence Length Distribution",
    buckets: {
      short: "Short (≤12)",
      medium: "Medium (13–30)",
      long: "Long (31–55)",
      marathon: "Marathon (>55)",
    },
    fillersHeading: "Frequent Filler / Hedge Words",
    fillersNone: "No notable filler-word clusters detected.",
    fillerDensity: (count, perK) => `${count}× (${perK} / 1k units)`,
    suggestionsHeading: "Editorial Suggestions",
    suggestionsNone:
      "Rhythm, paragraph density, and punctuation look well balanced.",
    openPolisherCta: "Preview typography fixes →",
    formatSuggestion: (item) => {
      switch (item.kind) {
        case "typography-polish":
          return `${item.metricValue} spacing or punctuation polish items available in the Typography tab.`;
        case "dense-paragraph":
          return `Paragraph ${(item.paragraphIndex ?? 0) + 1} is dense (~${item.metricValue} units); consider a natural breath break.`;
        case "marathon-sentences":
          return `${item.metricValue} sentences exceed 55 units; check if splitting improves cadence.`;
        case "monotone-rhythm":
          return `Sentence-length variation is narrow (${item.metricValue}%); mixing shorter beats can lift rhythm.`;
        case "filler-overuse":
          return `"${item.detailTerm ?? ""}" appears ${item.metricValue} times; trimming a few may sharpen voice.`;
        case "dialogue-imbalance":
          return `Dialogue ratio is ${item.metricValue}%; balance as fits the genre.`;
      }
    },
  },
  typography: {
    heading: "Bilingual Literary Typography Polisher",
    subtitle:
      "Protects URLs, emails, inline code, dates, and decimals; updates text nodes safely.",
    quoteStyleLabel: "CJK Quote Style",
    quoteStyles: {
      curly: "Curly “ ”",
      corner: "Corner 「 」",
    },
    rules: {
      panguSpacing: "CJK–Latin / Digit Pangu Spacing",
      cjkPunctuation: "Full-width CJK Punctuation",
      cjkEllipsis: "Canonical Ellipsis (……)",
      cjkEmDash: "Canonical Em-Dash (——)",
      smartQuotes: "Paired CJK Smart Quotes",
      collapseSpaces: "Collapse Stray Spaces",
      trimParagraphEdges: "Trim Paragraph Edge Spaces",
      fullwidthAlnum: "Half-width Alphanumerics",
    },
    summaryFound: (count, protectedCount) =>
      `${count} polish items found (${protectedCount} URL/code/date spans protected).`,
    summaryClean: "Manuscript typography is already clean.",
    applyAllLabel: (count) => `Apply Selected Rules (${count} edits)`,
    appliedStatus: (count) =>
      `Applied ${count} typography fixes (press Ctrl/Cmd+Z to undo).`,
    undoHint:
      "Edits preserve inline bold, italic, and link formatting via Lexical text updates.",
    previewHeading: "Change Preview (up to 24)",
    paragraphBadge: (index) => `P${index + 1}`,
  },
};

export function getCraftStudioCopy(locale: Locale): CraftStudioCopy {
  return locale === "en" ? EN_COPY : ZH_COPY;
}
