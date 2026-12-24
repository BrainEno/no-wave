import type { ArticleContentBlock, WorkType } from "../content.ts";

/**
 * Pure literary pre-publish editorial readiness & readability analyzer.
 *
 * Inspects an author's draft or published edition across 10 concrete dimensions:
 * title quality, standfirst/summary completeness, slug hygiene, body substance,
 * empty/orphan block hygiene, heading hierarchy, paragraph rhythm, sentence
 * cadence, image alt-text accessibility, and duplicate-paragraph detection.
 */
export type AuthoringWorkSnapshot = {
  id: string;
  slug: string;
  title: string;
  description?: string;
  summary?: string;
  locale: "zh-CN" | "zh-TW" | "en";
  status: "draft" | "published";
  workType?: WorkType;
  contentBlocks: readonly ArticleContentBlock[];
  createdAt?: string;
  updatedAt?: string;
  publishedAt?: string;
  tags?: readonly string[];
  categories?: readonly string[];
};

export type PreflightSeverity = "pass" | "warn" | "fail";

export type PreflightCheckId =
  | "title"
  | "standfirst"
  | "slug"
  | "substance"
  | "empty-blocks"
  | "heading-hierarchy"
  | "paragraph-rhythm"
  | "sentence-cadence"
  | "image-alt"
  | "duplicate-paragraphs";

export type PreflightCheckResult = {
  id: PreflightCheckId;
  label: string;
  severity: PreflightSeverity;
  detail: string;
  recommendation?: string;
  weight: number;
  earned: number;
};

export type TextCompositionMetrics = {
  totalChars: number;
  cjkChars: number;
  latinWords: number;
  cjkRatio: number;
  paragraphCount: number;
  headingCount: number;
  quoteCount: number;
  imageCount: number;
  codeBlockCount: number;
  listBlockCount: number;
  emptyBlockCount: number;
  sentenceCount: number;
  avgSentenceLength: number;
  longestParagraphChars: number;
  estimatedReadingMinutes: number;
};

export type EditorialReadinessReport = {
  articleId: string;
  locale: AuthoringWorkSnapshot["locale"];
  title: string;
  score: number;
  grade: "ready" | "review" | "draft";
  passedCount: number;
  warnCount: number;
  failCount: number;
  totalChecks: number;
  metrics: TextCompositionMetrics;
  checks: PreflightCheckResult[];
};

const CJK_CHAR_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
const LATIN_WORD_RE = /[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g;
const SLUG_HYGIENE_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SENTENCE_SPLIT_RE = /[。！？!?]+|\.(?:\s+|$)/;
const NON_SPACE_RE = /\S/g;

export function extractBlockPlainText(block: ArticleContentBlock): string {
  switch (block.type) {
    case "paragraph":
    case "heading":
      return block.text.trim();
    case "quote":
      return [block.text.trim(), block.attribution?.trim() ?? ""]
        .filter(Boolean)
        .join(" ");
    case "list":
      return block.items
        .map((item) => item.trim())
        .filter(Boolean)
        .join("\n");
    case "image":
      return [block.alt.trim(), block.caption?.trim() ?? ""]
        .filter(Boolean)
        .join(" ");
    case "code":
      return block.code.trim();
  }
}

export function countCjkCharacters(text: string): number {
  return text.match(CJK_CHAR_RE)?.length ?? 0;
}

export function countLatinWords(text: string): number {
  return text.match(LATIN_WORD_RE)?.length ?? 0;
}

export function countNonSpaceChars(text: string): number {
  return text.match(NON_SPACE_RE)?.length ?? 0;
}

/**
 * Estimates reading time using dual-script speeds:
 * ~320 CJK chars/min and ~210 Latin words/min, floored at 1 minute for non-empty works.
 */
export function estimateReadingMinutes(
  cjkChars: number,
  latinWords: number,
): number {
  if (cjkChars <= 0 && latinWords <= 0) return 0;
  const minutes = cjkChars / 320 + latinWords / 210;
  return Math.max(1, Math.round(minutes));
}

export function analyzeTextComposition(
  blocks: readonly ArticleContentBlock[],
): TextCompositionMetrics {
  let cjkChars = 0;
  let latinWords = 0;
  let totalChars = 0;
  let paragraphCount = 0;
  let headingCount = 0;
  let quoteCount = 0;
  let imageCount = 0;
  let codeBlockCount = 0;
  let listBlockCount = 0;
  let emptyBlockCount = 0;
  let longestParagraphChars = 0;
  const sentences: string[] = [];

  for (const block of blocks) {
    const plain = extractBlockPlainText(block);
    if (block.type === "paragraph") {
      if (!plain) {
        emptyBlockCount += 1;
        continue;
      }
      paragraphCount += 1;
      const nonSpace = countNonSpaceChars(plain);
      if (nonSpace > longestParagraphChars) longestParagraphChars = nonSpace;
    } else if (block.type === "heading") {
      if (!plain) {
        emptyBlockCount += 1;
        continue;
      }
      headingCount += 1;
    } else if (block.type === "quote") {
      if (!block.text.trim()) {
        emptyBlockCount += 1;
        continue;
      }
      quoteCount += 1;
    } else if (block.type === "list") {
      const nonEmptyItems = block.items
        .map((item) => item.trim())
        .filter(Boolean);
      if (nonEmptyItems.length === 0) {
        emptyBlockCount += 1;
        continue;
      }
      listBlockCount += 1;
    } else if (block.type === "image") {
      if (!block.src.trim()) {
        emptyBlockCount += 1;
        continue;
      }
      imageCount += 1;
    } else if (block.type === "code") {
      if (!plain) {
        emptyBlockCount += 1;
        continue;
      }
      codeBlockCount += 1;
    }

    if (block.type !== "image") {
      cjkChars += countCjkCharacters(plain);
      latinWords += countLatinWords(plain);
      totalChars += countNonSpaceChars(plain);
      if (block.type === "paragraph" || block.type === "quote") {
        const parts = plain
          .split(SENTENCE_SPLIT_RE)
          .map((part) => part.trim())
          .filter((part) => part.length > 0);
        sentences.push(...parts);
      }
    }
  }

  const sentenceCount = sentences.length;
  const totalSentenceUnits = sentences.reduce((sum, sentence) => {
    const cjk = countCjkCharacters(sentence);
    const latin = countLatinWords(sentence);
    return sum + cjk + latin;
  }, 0);
  const avgSentenceLength =
    sentenceCount > 0
      ? Math.round((totalSentenceUnits / sentenceCount) * 10) / 10
      : 0;
  const totalUnits = cjkChars + latinWords;
  const cjkRatio =
    totalUnits > 0 ? Math.round((cjkChars / totalUnits) * 100) : 0;

  return {
    totalChars,
    cjkChars,
    latinWords,
    cjkRatio,
    paragraphCount,
    headingCount,
    quoteCount,
    imageCount,
    codeBlockCount,
    listBlockCount,
    emptyBlockCount,
    sentenceCount,
    avgSentenceLength,
    longestParagraphChars,
    estimatedReadingMinutes: estimateReadingMinutes(cjkChars, latinWords),
  };
}

function checkHeadingHierarchy(blocks: readonly ArticleContentBlock[]): {
  ok: boolean;
  skippedJump: boolean;
  emptyHeading: boolean;
} {
  let previousLevel: number | null = null;
  let skippedJump = false;
  let emptyHeading = false;

  for (const block of blocks) {
    if (block.type !== "heading") continue;
    if (!block.text.trim()) {
      emptyHeading = true;
      continue;
    }
    if (previousLevel !== null && block.level > previousLevel + 1) {
      skippedJump = true;
    }
    previousLevel = block.level;
  }

  return { ok: !skippedJump && !emptyHeading, skippedJump, emptyHeading };
}

function findDuplicateParagraphs(
  blocks: readonly ArticleContentBlock[],
): number {
  const seen = new Set<string>();
  let duplicates = 0;
  for (const block of blocks) {
    if (block.type !== "paragraph") continue;
    const normalized = block.text.replace(/\s+/g, " ").trim().toLowerCase();
    if (normalized.length < 24) continue;
    if (seen.has(normalized)) {
      duplicates += 1;
    } else {
      seen.add(normalized);
    }
  }
  return duplicates;
}

function countMissingImageAlts(blocks: readonly ArticleContentBlock[]): number {
  let missing = 0;
  for (const block of blocks) {
    if (block.type === "image" && block.src.trim() && !block.alt.trim()) {
      missing += 1;
    }
  }
  return missing;
}

export function evaluateEditorialReadiness(
  work: AuthoringWorkSnapshot,
): EditorialReadinessReport {
  const metrics = analyzeTextComposition(work.contentBlocks);
  const title = work.title.trim();
  const standfirst = (work.description ?? work.summary ?? "").trim();
  const slug = work.slug.trim();
  const isPoetry = work.workType === "poetry";

  const checks: PreflightCheckResult[] = [];

  // 1. Title check (12 pts)
  if (!title || title.length < 2) {
    checks.push({
      id: "title",
      label: "标题完整度",
      severity: "fail",
      detail: "作品标题为空或过短（不足 2 个字符）。",
      recommendation: "补充清晰且具辨识度的文学标题。",
      weight: 12,
      earned: 0,
    });
  } else if (title.length > 80) {
    checks.push({
      id: "title",
      label: "标题完整度",
      severity: "warn",
      detail: `标题共 ${title.length} 字，在归档列表与订阅阅读器中可能被截断。`,
      recommendation: "建议将标题收束在 80 字以内，将副题或说明放入导语。",
      weight: 12,
      earned: 7,
    });
  } else {
    checks.push({
      id: "title",
      label: "标题完整度",
      severity: "pass",
      detail: `标题长度适中（${title.length} 字符）。`,
      weight: 12,
      earned: 12,
    });
  }

  // 2. Standfirst / summary check (12 pts)
  if (!standfirst) {
    checks.push({
      id: "standfirst",
      label: "导语与摘要",
      severity: "warn",
      detail: "尚未填写导语或作品摘要，归档页与 RSS 订阅卡片将缺少引导文本。",
      recommendation: "补充 20 至 160 字的导语，提升首页与订阅源的阅读转化。",
      weight: 12,
      earned: 4,
    });
  } else if (standfirst.length < 15 || standfirst.length > 260) {
    checks.push({
      id: "standfirst",
      label: "导语与摘要",
      severity: "warn",
      detail: `当前导语长度 ${standfirst.length} 字符，偏短或偏长。`,
      recommendation: "推荐将导语控制在 20 至 200 字符之间。",
      weight: 12,
      earned: 8,
    });
  } else {
    checks.push({
      id: "standfirst",
      label: "导语与摘要",
      severity: "pass",
      detail: `导语完整（${standfirst.length} 字符）。`,
      weight: 12,
      earned: 12,
    });
  }

  // 3. Slug hygiene check (10 pts)
  if (!slug) {
    checks.push({
      id: "slug",
      label: "永久链接规范",
      severity: "fail",
      detail: "缺少 URL Slug，无法生成稳定永久链接。",
      recommendation: "使用小写字母、数字与连字符设置简明 Slug。",
      weight: 10,
      earned: 0,
    });
  } else if (!SLUG_HYGIENE_RE.test(slug) || slug.length > 96) {
    checks.push({
      id: "slug",
      label: "永久链接规范",
      severity: "warn",
      detail: `Slug「${slug}」包含非常规字符或过长（${slug.length} 字符）。`,
      recommendation: "建议改用短小写连字符格式（例如 autumn-letters-01）。",
      weight: 10,
      earned: 5,
    });
  } else {
    checks.push({
      id: "slug",
      label: "永久链接规范",
      severity: "pass",
      detail: `永久链接格式清晰（/${slug}）。`,
      weight: 10,
      earned: 10,
    });
  }

  // 4. Body substance check (16 pts)
  const minUnits = isPoetry ? 20 : 120;
  const totalUnits = metrics.cjkChars + metrics.latinWords;
  if (totalUnits === 0) {
    checks.push({
      id: "substance",
      label: "正文篇幅",
      severity: "fail",
      detail: "正文尚无有效文字内容。",
      recommendation: "添加正文段落或诗行后再进行发稿。",
      weight: 16,
      earned: 0,
    });
  } else if (totalUnits < minUnits) {
    checks.push({
      id: "substance",
      label: "正文篇幅",
      severity: "warn",
      detail: `当前正文规模偏短（约 ${totalUnits} 词/字，低于常规建议 ${minUnits}）。`,
      recommendation: isPoetry
        ? "确认是否为短诗定稿；若是草稿可继续补全诗节。"
        : "若为短评或随笔可忽略；长文建议补充展开段落。",
      weight: 16,
      earned: 9,
    });
  } else {
    checks.push({
      id: "substance",
      label: "正文篇幅",
      severity: "pass",
      detail: `正文充实（约 ${metrics.totalChars} 字，预计阅读 ${metrics.estimatedReadingMinutes} 分钟）。`,
      weight: 16,
      earned: 16,
    });
  }

  // 5. Empty/orphan blocks check (10 pts)
  if (metrics.emptyBlockCount > 0) {
    checks.push({
      id: "empty-blocks",
      label: "空白块清理",
      severity: "warn",
      detail: `检测到 ${metrics.emptyBlockCount} 个空白或缺少源地址的内容块。`,
      recommendation:
        "发稿前清理多余空段落与未配置图片块，避免阅读器出现异常留白。",
      weight: 10,
      earned: Math.max(2, 10 - metrics.emptyBlockCount * 3),
    });
  } else {
    checks.push({
      id: "empty-blocks",
      label: "空白块清理",
      severity: "pass",
      detail: "未发现多余空白块或失效占位块。",
      weight: 10,
      earned: 10,
    });
  }

  // 6. Heading hierarchy check (8 pts)
  const headingAudit = checkHeadingHierarchy(work.contentBlocks);
  if (!headingAudit.ok) {
    checks.push({
      id: "heading-hierarchy",
      label: "标题层级结构",
      severity: "warn",
      detail: headingAudit.skippedJump
        ? "检测到跳级小标题（如 H2 直接跳到 H4），可能影响目录大纲与读屏导航。"
        : "存在空标题块。",
      recommendation: "按 H2 → H3 → H4 顺序组织章节标题。",
      weight: 8,
      earned: 4,
    });
  } else {
    checks.push({
      id: "heading-hierarchy",
      label: "标题层级结构",
      severity: "pass",
      detail:
        metrics.headingCount > 0
          ? `共 ${metrics.headingCount} 处小标题，层级连续无跳级。`
          : "无跳级标题（短篇或连续叙述体裁）。",
      weight: 8,
      earned: 8,
    });
  }

  // 7. Paragraph rhythm check (10 pts)
  if (
    metrics.paragraphCount === 0 &&
    metrics.quoteCount === 0 &&
    metrics.listBlockCount === 0
  ) {
    checks.push({
      id: "paragraph-rhythm",
      label: "段落呼吸感",
      severity: "fail",
      detail: "缺少可测量的正文段落。",
      recommendation: "至少包含一个正文段落。",
      weight: 10,
      earned: 0,
    });
  } else if (!isPoetry && metrics.longestParagraphChars > 480) {
    checks.push({
      id: "paragraph-rhythm",
      label: "段落呼吸感",
      severity: "warn",
      detail: `最长单段达 ${metrics.longestParagraphChars} 字，在移动端屏幕上可能形成视觉压迫。`,
      recommendation: "在不破坏文气的前提下，考虑在自然转折处拆分超长段落。",
      weight: 10,
      earned: 6,
    });
  } else {
    checks.push({
      id: "paragraph-rhythm",
      label: "段落呼吸感",
      severity: "pass",
      detail: `共 ${metrics.paragraphCount} 段，最长单段 ${metrics.longestParagraphChars} 字，排版舒展。`,
      weight: 10,
      earned: 10,
    });
  }

  // 8. Sentence cadence check (8 pts)
  if (metrics.sentenceCount === 0) {
    checks.push({
      id: "sentence-cadence",
      label: "句读与停顿节奏",
      severity: "warn",
      detail: "未检测到常规句末标点，无法计算平均句长。",
      recommendation: isPoetry
        ? "诗歌体裁可忽略此提示。"
        : "核对标点是否完整。",
      weight: 8,
      earned: isPoetry ? 8 : 4,
    });
  } else if (!isPoetry && metrics.avgSentenceLength > 68) {
    checks.push({
      id: "sentence-cadence",
      label: "句读与停顿节奏",
      severity: "warn",
      detail: `平均句长达 ${metrics.avgSentenceLength} 字/句，长句密集。`,
      recommendation:
        "可适度穿插短句调节阅读气口，或进入「标点与节奏」工坊细查。",
      weight: 8,
      earned: 5,
    });
  } else {
    checks.push({
      id: "sentence-cadence",
      label: "句读与停顿节奏",
      severity: "pass",
      detail: `共 ${metrics.sentenceCount} 句，平均句长 ${metrics.avgSentenceLength} 字/句。`,
      weight: 8,
      earned: 8,
    });
  }

  // 9. Image alt-text accessibility check (6 pts)
  const missingAlts = countMissingImageAlts(work.contentBlocks);
  if (missingAlts > 0) {
    checks.push({
      id: "image-alt",
      label: "插图替代文本",
      severity: "warn",
      detail: `有 ${missingAlts} 张插图缺少替代文本（alt），不利于无障碍阅读与 SEO。`,
      recommendation: "为每张插图补充简洁的画面描述。",
      weight: 6,
      earned: 2,
    });
  } else {
    checks.push({
      id: "image-alt",
      label: "插图替代文本",
      severity: "pass",
      detail:
        metrics.imageCount > 0
          ? `全部 ${metrics.imageCount} 张插图均已配备替代文本。`
          : "正文无缺省插图描述。",
      weight: 6,
      earned: 6,
    });
  }

  // 10. Duplicate paragraph check (8 pts)
  const duplicates = findDuplicateParagraphs(work.contentBlocks);
  if (duplicates > 0) {
    checks.push({
      id: "duplicate-paragraphs",
      label: "重复段落排查",
      severity: "warn",
      detail: `发现 ${duplicates} 处完全相同的较长段落，可能是粘贴或修订残留。`,
      recommendation: "核对是否为刻意复沓修辞，否则删除重复段落。",
      weight: 8,
      earned: 3,
    });
  } else {
    checks.push({
      id: "duplicate-paragraphs",
      label: "重复段落排查",
      severity: "pass",
      detail: "未检测到意外重复的长段落。",
      weight: 8,
      earned: 8,
    });
  }

  const totalWeight = checks.reduce((sum, item) => sum + item.weight, 0);
  const earnedWeight = checks.reduce((sum, item) => sum + item.earned, 0);
  const score =
    totalWeight > 0 ? Math.round((earnedWeight / totalWeight) * 100) : 0;
  const passedCount = checks.filter((item) => item.severity === "pass").length;
  const warnCount = checks.filter((item) => item.severity === "warn").length;
  const failCount = checks.filter((item) => item.severity === "fail").length;
  const grade: EditorialReadinessReport["grade"] =
    failCount === 0 && score >= 82 ? "ready" : score >= 55 ? "review" : "draft";

  return {
    articleId: work.id,
    locale: work.locale,
    title: title || slug || work.id,
    score,
    grade,
    passedCount,
    warnCount,
    failCount,
    totalChecks: checks.length,
    metrics,
    checks,
  };
}
