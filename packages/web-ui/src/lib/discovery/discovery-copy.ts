/**
 * Bilingual UI copy for the Literary Discovery, Search & Reading Trails Workbench.
 * English strings must contain zero Han characters.
 */

export type DiscoveryLocale = 'zh' | 'en';

export interface DiscoveryCopy {
  kicker: string;
  heading: string;
  subtitle: string;
  searchPlaceholder: string;
  searchButton: string;
  clearButton: string;
  sortLabel: string;
  sortRelevance: string;
  sortNewest: string;
  sortOldest: string;
  sortLongest: string;
  sortShortest: string;
  resultsCountLabel: string;
  tookMsLabel: string;
  noResultsTitle: string;
  noResultsHint: string;
  didYouMeanLabel: string;
  facetsHeading: string;
  facetLanguage: string;
  facetCategory: string;
  facetAuthor: string;
  facetTags: string;
  facetYears: string;
  relatedHeading: string;
  relatedEmpty: string;
  trailsHeading: string;
  trailProgressLabel: string;
  trailRemainingMinutes: string;
  trailNextStopLabel: string;
  trailExportMarkdown: string;
  trailExportOpml: string;
  trailMarkDone: string;
  trailCompletedBadge: string;
  trailLockedBadge: string;
  syntaxHint: string;
  wordsUnit: string;
  minutesUnit: string;
  reasonLabels: {
    bilingual_edition: string;
    shared_issue: string;
    same_author: string;
    shared_tags: string;
    lexical_affinity: string;
    same_category: string;
    reading_pace_match: string;
  };
}

const ZH_COPY: DiscoveryCopy = {
  kicker: '无浪潮 · 文学检索引擎与阅读路径',
  heading: '文学发现与深度检索台',
  subtitle: '支持中英双语全文 BM25+ 排序、精确短语、排除词与分面筛选，并结合主题阅读路径探索关联作品。',
  searchPlaceholder: '输入关键词、"精确短语"、-排除词，或 author: / tag: / lang: / year:',
  searchButton: '检索',
  clearButton: '清空',
  sortLabel: '排序方式',
  sortRelevance: '相关度优先',
  sortNewest: '最新发布',
  sortOldest: '最早发布',
  sortLongest: '篇幅最长',
  sortShortest: '篇幅最短',
  resultsCountLabel: '篇匹配作品',
  tookMsLabel: '毫秒',
  noResultsTitle: '未找到匹配的作品',
  noResultsHint: '尝试减少分面限定或放宽精确短语条件。',
  didYouMeanLabel: '您是否在找：',
  facetsHeading: '分面筛选',
  facetLanguage: '语言',
  facetCategory: '体裁栏目',
  facetAuthor: '作者',
  facetTags: '主题标签',
  facetYears: '年份',
  relatedHeading: '关联延伸阅读',
  relatedEmpty: '点击任意检索结果查看基于语义与主题图谱的延伸阅读。',
  trailsHeading: '策展阅读路径',
  trailProgressLabel: '阅读进度',
  trailRemainingMinutes: '预计剩余',
  trailNextStopLabel: '下一推荐站',
  trailExportMarkdown: '导出 Markdown 书单',
  trailExportOpml: '导出 OPML 2.0',
  trailMarkDone: '标记已读',
  trailCompletedBadge: '已读',
  trailLockedBadge: '需先完成前置篇目',
  syntaxHint: '检索语法示例："城市雨夜" author:lin lang:zh -草稿 min-words:1200',
  wordsUnit: '字',
  minutesUnit: '分钟',
  reasonLabels: {
    bilingual_edition: '双语对照版本',
    shared_issue: '同期刊收录',
    same_author: '同一作者',
    shared_tags: '共同主题标签',
    lexical_affinity: '文本语义相近',
    same_category: '同类文学体裁',
    reading_pace_match: '阅读节奏相近',
  },
};

const EN_COPY: DiscoveryCopy = {
  kicker: 'NO WAVE · LITERARY DISCOVERY & READING TRAILS',
  heading: 'Literary Discovery & Search Desk',
  subtitle:
    'Bilingual BM25+ full-text search with exact phrases, exclusions, and facet filters paired with curated thematic reading trails.',
  searchPlaceholder: 'Search keywords, "exact phrase", -exclude, or author: / tag: / lang: / year:',
  searchButton: 'Search',
  clearButton: 'Clear',
  sortLabel: 'Sort by',
  sortRelevance: 'Relevance',
  sortNewest: 'Newest first',
  sortOldest: 'Oldest first',
  sortLongest: 'Longest works',
  sortShortest: 'Shortest works',
  resultsCountLabel: 'matching works',
  tookMsLabel: 'ms',
  noResultsTitle: 'No matching works found',
  noResultsHint: 'Try relaxing a facet constraint or removing exact phrase quotes.',
  didYouMeanLabel: 'Did you mean:',
  facetsHeading: 'Refine Results',
  facetLanguage: 'Language',
  facetCategory: 'Category',
  facetAuthor: 'Author',
  facetTags: 'Tags',
  facetYears: 'Year',
  relatedHeading: 'Related Reading',
  relatedEmpty: 'Select any search result to inspect semantic and thematic recommendations.',
  trailsHeading: 'Curated Reading Trails',
  trailProgressLabel: 'Progress',
  trailRemainingMinutes: 'Remaining',
  trailNextStopLabel: 'Next unlocked stop',
  trailExportMarkdown: 'Export Markdown Syllabus',
  trailExportOpml: 'Export OPML 2.0',
  trailMarkDone: 'Mark read',
  trailCompletedBadge: 'Completed',
  trailLockedBadge: 'Complete prerequisite first',
  syntaxHint: 'Query syntax: "night rain" author:lin lang:en -draft min-words:1200',
  wordsUnit: 'words',
  minutesUnit: 'min',
  reasonLabels: {
    bilingual_edition: 'Bilingual edition',
    shared_issue: 'Same anthology issue',
    same_author: 'Same author',
    shared_tags: 'Shared tags',
    lexical_affinity: 'Lexical affinity',
    same_category: 'Same genre',
    reading_pace_match: 'Similar reading pace',
  },
};

export function getDiscoveryCopy(locale: DiscoveryLocale): DiscoveryCopy {
  return locale === 'en' ? EN_COPY : ZH_COPY;
}
