/**
 * Bilingual Copy Dictionary for the Parallel Translation, Glossary, Stylometry
 * & Academic Citation Studio.
 *
 * Keeps all user-facing strings localized and out of JSX components to comply
 * with `lint:inline-copy`.
 */

import type { CitationStyle } from '../publishing/citation-engine';
import type { AlignmentBeadKind } from './parallel-text-aligner';
import type { StylometryReport } from '../editorial/stylometry-analyzer';

export type SalonLocale = 'zh' | 'en';

export interface SalonStudioCopy {
  eyebrow: string;
  title: string;
  subtitle: string;
  tabs: {
    parallel: string;
    glossary: string;
    stylometry: string;
    citation: string;
  };
  parallel: {
    sourceLabel: string;
    targetLabel: string;
    ratioLabel: string;
    ratioHint: string;
    alignButton: string;
    exportTmxButton: string;
    tmxCopied: string;
    metrics: {
      sourceParagraphs: string;
      targetParagraphs: string;
      alignedPairs: string;
      driftWarnings: string;
      totalCost: string;
    };
    beadLabels: Record<AlignmentBeadKind, string>;
    driftBadge: string;
    emptyState: string;
    tmxPreviewTitle: string;
  };
  glossary: {
    heading: string;
    addTermHeading: string;
    zhTermLabel: string;
    enTermLabel: string;
    forbiddenLabel: string;
    categoryLabel: string;
    addTermButton: string;
    removeTermButton: string;
    violationsHeading: string;
    noViolations: string;
    footnoteHeading: string;
    footnoteTextareaLabel: string;
    renumberButton: string;
    footnoteValid: string;
    footnoteInvalid: string;
    missingDefsLabel: string;
    unusedDefsLabel: string;
    duplicateDefsLabel: string;
    categories: {
      proper_noun: string;
      literary_concept: string;
      historical: string;
      place: string;
      stylistic: string;
    };
  };
  stylometry: {
    heading: string;
    manuscriptLabel: string;
    cadenceProfileLabel: string;
    cadenceProfiles: Record<StylometryReport['cadenceProfile'], string>;
    metrics: {
      effectiveUnits: string;
      cjkShare: string;
      sentences: string;
      meanLength: string;
      medianLength: string;
      p90Length: string;
      burstiness: string;
      mattr: string;
      dialogueRatio: string;
      readingMinutes: string;
    };
    minutesSuffix: string;
  };
  citation: {
    heading: string;
    styleLabel: string;
    titleLabel: string;
    subtitleLabel: string;
    containerLabel: string;
    authorFamilyLabel: string;
    authorGivenLabel: string;
    translatorLabel: string;
    dateLabel: string;
    volumeLabel: string;
    issueLabel: string;
    pagesLabel: string;
    doiLabel: string;
    urlLabel: string;
    copyButton: string;
    copiedLabel: string;
    styles: Record<CitationStyle, string>;
    previewHeading: string;
  };
}

export const SALON_STUDIO_COPY: Record<SalonLocale, SalonStudioCopy> = {
  zh: {
    eyebrow: '双语译校与学术引文工作台',
    title: '平行译文、术语表与文体韵律工坊',
    subtitle: '支持中英 Gale-Church 段落对齐与 TMX 1.4b 导出、术语一致性与脚注编号审计、文体节奏诊断以及多标准学术引文生成。',
    tabs: {
      parallel: '双语平行对齐',
      glossary: '术语与脚注审计',
      stylometry: '文体与韵律分析',
      citation: '多标准引文生成',
    },
    parallel: {
      sourceLabel: '中文原稿（以空行分段）',
      targetLabel: '英文译稿（以空行分段）',
      ratioLabel: '目标/源语言字符膨胀比',
      ratioHint: '中文译为英文的常见膨胀系数约为 2.6–3.0',
      alignButton: '重新计算对齐',
      exportTmxButton: '生成 TMX 1.4b 翻译记忆',
      tmxCopied: '已复制 TMX 1.4b XML',
      metrics: {
        sourceParagraphs: '源段落数',
        targetParagraphs: '译段落数',
        alignedPairs: '对齐单元',
        driftWarnings: '长度漂移预警',
        totalCost: '对齐总代价',
      },
      beadLabels: {
        '1:1': '1:1 对应',
        '1:2': '1:2 拆分',
        '2:1': '2:1 合并',
        '1:0': '1:0 漏译',
        '0:1': '0:1 增译',
      },
      driftBadge: '长度偏差较大',
      emptyState: '请输入中文原稿与英文译稿以开始段落对齐。',
      tmxPreviewTitle: 'TMX 1.4b 导出预览',
    },
    glossary: {
      heading: '双语术语表一致性检查',
      addTermHeading: '新增规范术语',
      zhTermLabel: '中文术语',
      enTermLabel: '规范英文译名',
      forbiddenLabel: '禁用译法（逗号分隔）',
      categoryLabel: '术语分类',
      addTermButton: '添加术语',
      removeTermButton: '移除',
      violationsHeading: '术语冲突与漏译检出',
      noViolations: '未发现术语冲突或禁用译法，双语译稿术语一致。',
      footnoteHeading: 'Markdown 脚注交叉引用审计',
      footnoteTextareaLabel: '含脚注稿件（使用 [^1] 与 [^1]: 格式）',
      renumberButton: '按出现顺序重排脚注编号',
      footnoteValid: '全部脚注引用与定义完整匹配',
      footnoteInvalid: '检测到脚注引用或定义异常',
      missingDefsLabel: '缺失定义',
      unusedDefsLabel: '未引用定义',
      duplicateDefsLabel: '重复定义',
      categories: {
        proper_noun: '专有名词',
        literary_concept: '文学概念',
        historical: '历史事件',
        place: '地名风物',
        stylistic: '修辞意象',
      },
    },
    stylometry: {
      heading: '文学散文与长文文体韵律诊断',
      manuscriptLabel: '待诊断文稿（支持中英双语混排）',
      cadenceProfileLabel: '韵律类型判定',
      cadenceProfiles: {
        staccato: '短促顿挫型（Staccato）',
        balanced: '匀称叙事型（Balanced）',
        flowing: '绵长流淌型（Flowing）',
        polyphonic: '复调变奏型（Polyphonic）',
      },
      metrics: {
        effectiveUnits: '有效字词单元',
        cjkShare: '中文字符占比',
        sentences: '句数',
        meanLength: '平均句长',
        medianLength: '中位句长',
        p90Length: 'P90 长句阈值',
        burstiness: '节奏突发性（CV）',
        mattr: '词汇丰富度（MATTR）',
        dialogueRatio: '对话占比',
        readingMinutes: '预计精读时长',
      },
      minutesSuffix: '分钟',
    },
    citation: {
      heading: '文学与学术引文格式化',
      styleLabel: '引文规范',
      titleLabel: '篇名 / 书名',
      subtitleLabel: '副标题（可选）',
      containerLabel: '刊名 / 选集名',
      authorFamilyLabel: '作者姓 / 完整中文名',
      authorGivenLabel: '作者名（西文填写）',
      translatorLabel: '译者（可选）',
      dateLabel: '出版日期（YYYY-MM-DD）',
      volumeLabel: '卷号',
      issueLabel: '期号',
      pagesLabel: '页码范围',
      doiLabel: 'DOI（可选）',
      urlLabel: '永久链接 URL',
      copyButton: '复制引文',
      copiedLabel: '已复制到剪贴板',
      styles: {
        chicago: 'Chicago 第17版',
        mla: 'MLA 第9版',
        gbt7714: 'GB/T 7714-2015',
        bibtex: 'BibTeX (.bib)',
        ris: 'RIS (.ris)',
        'csl-json': 'CSL-JSON',
      },
      previewHeading: '格式化引文输出',
    },
  },
  en: {
    eyebrow: 'Bilingual Translation & Citation Studio',
    title: 'Parallel Text, Glossary & Stylometry Workbench',
    subtitle:
      'Align Chinese and English literary drafts with Gale-Church DP and TMX 1.4b export, audit glossaries and footnotes, diagnose prose cadence, and format scholarly citations.',
    tabs: {
      parallel: 'Parallel Alignment',
      glossary: 'Glossary & Footnotes',
      stylometry: 'Stylometry & Cadence',
      citation: 'Citation Formatter',
    },
    parallel: {
      sourceLabel: 'Source Manuscript (separate paragraphs with blank lines)',
      targetLabel: 'Target Translation (separate paragraphs with blank lines)',
      ratioLabel: 'Target/Source Length Ratio',
      ratioHint: 'Typical Chinese-to-English character expansion is ~2.6–3.0x',
      alignButton: 'Recalculate Alignment',
      exportTmxButton: 'Generate TMX 1.4b Memory',
      tmxCopied: 'Copied TMX 1.4b XML',
      metrics: {
        sourceParagraphs: 'Source Paragraphs',
        targetParagraphs: 'Target Paragraphs',
        alignedPairs: 'Aligned Beads',
        driftWarnings: 'Drift Warnings',
        totalCost: 'Alignment Cost',
      },
      beadLabels: {
        '1:1': '1:1 Match',
        '1:2': '1:2 Split',
        '2:1': '2:1 Merge',
        '1:0': '1:0 Omission',
        '0:1': '0:1 Addition',
      },
      driftBadge: 'Length drift',
      emptyState: 'Enter source and target paragraphs to run parallel alignment.',
      tmxPreviewTitle: 'TMX 1.4b Export Preview',
    },
    glossary: {
      heading: 'Bilingual Glossary Consistency Audit',
      addTermHeading: 'Add Canonical Term',
      zhTermLabel: 'Source Term (ZH)',
      enTermLabel: 'Canonical Target Term (EN)',
      forbiddenLabel: 'Forbidden Renderings (comma-separated)',
      categoryLabel: 'Category',
      addTermButton: 'Add Term',
      removeTermButton: 'Remove',
      violationsHeading: 'Detected Glossary Violations',
      noViolations: 'No forbidden renderings or missing canonical terms detected.',
      footnoteHeading: 'Markdown Footnote Integrity Audit',
      footnoteTextareaLabel: 'Annotated Manuscript (uses [^1] and [^1]: syntax)',
      renumberButton: 'Renumber Footnotes Sequentially',
      footnoteValid: 'All footnote references and definitions match cleanly',
      footnoteInvalid: 'Footnote reference or definition anomalies detected',
      missingDefsLabel: 'Missing Definitions',
      unusedDefsLabel: 'Unused Definitions',
      duplicateDefsLabel: 'Duplicate Definitions',
      categories: {
        proper_noun: 'Proper Noun',
        literary_concept: 'Literary Concept',
        historical: 'Historical',
        place: 'Place',
        stylistic: 'Stylistic',
      },
    },
    stylometry: {
      heading: 'Literary Prose Stylometry & Reading Cadence',
      manuscriptLabel: 'Manuscript to Analyze (CJK, Latin, or bilingual)',
      cadenceProfileLabel: 'Cadence Classification',
      cadenceProfiles: {
        staccato: 'Staccato',
        balanced: 'Balanced Narrative',
        flowing: 'Flowing Periodic',
        polyphonic: 'Polyphonic / High-Contrast',
      },
      metrics: {
        effectiveUnits: 'Effective Units',
        cjkShare: 'CJK Share',
        sentences: 'Sentences',
        meanLength: 'Mean Sentence Length',
        medianLength: 'Median Length',
        p90Length: 'P90 Length',
        burstiness: 'Cadence Burstiness (CV)',
        mattr: 'Lexical Richness (MATTR)',
        dialogueRatio: 'Dialogue Share',
        readingMinutes: 'Est. Reading Time',
      },
      minutesSuffix: 'min',
    },
    citation: {
      heading: 'Literary & Academic Citation Formatter',
      styleLabel: 'Citation Style',
      titleLabel: 'Work Title',
      subtitleLabel: 'Subtitle (optional)',
      containerLabel: 'Journal / Anthology',
      authorFamilyLabel: 'Author Family / Full CJK Name',
      authorGivenLabel: 'Author Given Name',
      translatorLabel: 'Translator (optional)',
      dateLabel: 'Publication Date (YYYY-MM-DD)',
      volumeLabel: 'Volume',
      issueLabel: 'Issue',
      pagesLabel: 'Page Range',
      doiLabel: 'DOI (optional)',
      urlLabel: 'Permalink URL',
      copyButton: 'Copy Citation',
      copiedLabel: 'Copied to clipboard',
      styles: {
        chicago: 'Chicago 17th',
        mla: 'MLA 9th',
        gbt7714: 'GB/T 7714-2015',
        bibtex: 'BibTeX (.bib)',
        ris: 'RIS (.ris)',
        'csl-json': 'CSL-JSON',
      },
      previewHeading: 'Formatted Citation Output',
    },
  },
};

export function getSalonStudioCopy(locale: SalonLocale): SalonStudioCopy {
  return locale === 'en' ? SALON_STUDIO_COPY.en : SALON_STUDIO_COPY.zh;
}
