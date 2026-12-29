import {
  analyzeLiteraryStylometry,
  type StylometryReport,
} from "./stylometry-analyzer.ts";
import { polishLiteraryTypography } from "./typography-polisher.ts";

/**
 * Real-time literary craft diagnostics engine for the Writing Desk.
 * Combines stylometry, sentence-length rhythm distribution, filler/crutch-word
 * hotspots, paragraph wall-of-text density, and typography cleanliness into an
 * actionable, non-intrusive craft report.
 */

export type RhythmBucketId = "short" | "medium" | "long" | "marathon";

export interface RhythmBucket {
  readonly id: RhythmBucketId;
  readonly count: number;
  readonly share: number; // 0..1
}

export interface FillerHotspot {
  readonly term: string;
  readonly count: number;
  readonly perThousandUnits: number;
  readonly paragraphIndices: readonly number[];
}

export interface ParagraphDensityWarning {
  readonly paragraphIndex: number;
  readonly unitCount: number;
  readonly sentenceCount: number;
  readonly preview: string;
}

export type CraftSuggestionSeverity = "info" | "attention";

export type CraftSuggestionKind =
  | "dense-paragraph"
  | "marathon-sentences"
  | "monotone-rhythm"
  | "filler-overuse"
  | "typography-polish"
  | "dialogue-imbalance";

export interface CraftSuggestion {
  readonly id: string;
  readonly kind: CraftSuggestionKind;
  readonly severity: CraftSuggestionSeverity;
  readonly paragraphIndex?: number;
  readonly metricValue: number;
  readonly detailTerm?: string;
}

export interface CraftHealthScores {
  readonly overall: number; // 0..100
  readonly rhythm: number;
  readonly conciseness: number;
  readonly structure: number;
  readonly typography: number;
}

export interface LiveCraftDiagnosticsReport {
  readonly stylometry: StylometryReport;
  readonly paragraphCount: number;
  readonly rhythmBuckets: readonly RhythmBucket[];
  readonly fillerHotspots: readonly FillerHotspot[];
  readonly totalFillerCount: number;
  readonly denseParagraphs: readonly ParagraphDensityWarning[];
  readonly typographyIssueCount: number;
  readonly scores: CraftHealthScores;
  readonly suggestions: readonly CraftSuggestion[];
}

const ZH_FILLER_TERMS: readonly string[] = [
  "其实",
  "基本上",
  "某种程度上",
  "可以说",
  "不得不说",
  "非常",
  "十分",
  "然后",
  "就是说",
  "有点",
  "似乎",
  "好像",
  "应该说",
  "某种意义上",
];

const EN_FILLER_TERMS: readonly string[] = [
  "actually",
  "basically",
  "literally",
  "really",
  "very",
  "just",
  "simply",
  "somewhat",
  "perhaps",
  "suddenly",
];

const CJK_UNIT_RE = /[\u4e00-\u9fff\u3400-\u4dbf]/g;
const LATIN_WORD_RE = /[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g;

function countEffectiveUnits(text: string): number {
  const cjk = text.match(CJK_UNIT_RE)?.length ?? 0;
  const latin = text.match(LATIN_WORD_RE)?.length ?? 0;
  return cjk + latin;
}

function splitSentences(text: string): readonly string[] {
  return text
    .split(/[。！？!?；;\n]+/)
    .map((s) => s.trim())
    .filter((s) => countEffectiveUnits(s) > 0);
}

function classifySentenceBucket(units: number): RhythmBucketId {
  if (units <= 12) return "short";
  if (units <= 30) return "medium";
  if (units <= 55) return "long";
  return "marathon";
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function clampScore(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

/**
 * Produces a complete live literary craft report from raw manuscript text.
 */
export function analyzeLiveCraftDiagnostics(
  manuscriptText: string,
  options: { readonly isPoetry?: boolean } = {},
): LiveCraftDiagnosticsReport {
  const isPoetry = options.isPoetry ?? false;
  const stylometry = analyzeLiteraryStylometry(manuscriptText);
  const paragraphs = manuscriptText
    .split(/\n+/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);

  // 1. Sentence length rhythm buckets
  const sentences = splitSentences(manuscriptText);
  const bucketCounts: Record<RhythmBucketId, number> = {
    short: 0,
    medium: 0,
    long: 0,
    marathon: 0,
  };
  for (const sentence of sentences) {
    const units = countEffectiveUnits(sentence);
    bucketCounts[classifySentenceBucket(units)] += 1;
  }
  const totalSentences = Math.max(1, sentences.length);
  const rhythmBuckets: RhythmBucket[] = (
    ["short", "medium", "long", "marathon"] as const
  ).map((id) => ({
    id,
    count: bucketCounts[id],
    share:
      sentences.length === 0
        ? 0
        : Number((bucketCounts[id] / totalSentences).toFixed(3)),
  }));

  // 2. Dense paragraph ("wall of text") audit — skipped for poetry
  const denseParagraphs: ParagraphDensityWarning[] = [];
  if (!isPoetry) {
    paragraphs.forEach((paragraph, index) => {
      const units = countEffectiveUnits(paragraph);
      const pSentences = splitSentences(paragraph).length;
      if (units >= 280) {
        denseParagraphs.push({
          paragraphIndex: index,
          unitCount: units,
          sentenceCount: pSentences,
          preview:
            paragraph.length > 48 ? `${paragraph.slice(0, 48)}…` : paragraph,
        });
      }
    });
  }

  // 3. Filler / crutch-word hotspot analysis
  const fillerHotspots: FillerHotspot[] = [];
  const effectiveDenominator = Math.max(1, stylometry.effectiveUnits);

  for (const term of ZH_FILLER_TERMS) {
    const re = new RegExp(escapeRegExp(term), "g");
    const paragraphIndices: number[] = [];
    let count = 0;
    paragraphs.forEach((p, idx) => {
      const hits = p.match(re)?.length ?? 0;
      if (hits > 0) {
        count += hits;
        paragraphIndices.push(idx);
      }
    });
    if (count > 0) {
      fillerHotspots.push({
        term,
        count,
        perThousandUnits: Number(
          ((count / effectiveDenominator) * 1000).toFixed(1),
        ),
        paragraphIndices,
      });
    }
  }

  for (const term of EN_FILLER_TERMS) {
    const re = new RegExp(`\\b${escapeRegExp(term)}\\b`, "gi");
    const paragraphIndices: number[] = [];
    let count = 0;
    paragraphs.forEach((p, idx) => {
      const hits = p.match(re)?.length ?? 0;
      if (hits > 0) {
        count += hits;
        paragraphIndices.push(idx);
      }
    });
    if (count > 0) {
      fillerHotspots.push({
        term,
        count,
        perThousandUnits: Number(
          ((count / effectiveDenominator) * 1000).toFixed(1),
        ),
        paragraphIndices,
      });
    }
  }

  fillerHotspots.sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    return a.term.localeCompare(b.term);
  });

  const totalFillerCount = fillerHotspots.reduce(
    (sum, item) => sum + item.count,
    0,
  );

  // 4. Typography cleanliness check
  const typographyReport = polishLiteraryTypography(manuscriptText, {
    preserveLeadingIndent: isPoetry,
  });
  const typographyIssueCount = typographyReport.totalChanges;

  // 5. Transparent sub-scores (0..100)
  const hasMeaningfulText = stylometry.effectiveUnits >= 20;

  let rhythmScore = 100;
  if (hasMeaningfulText) {
    const marathonShare = bucketCounts.marathon / totalSentences;
    rhythmScore -= marathonShare * 55;
    if (
      sentences.length >= 6 &&
      stylometry.cadenceBurstiness < 0.25 &&
      !isPoetry
    ) {
      rhythmScore -= 16;
    }
  }
  rhythmScore = clampScore(rhythmScore);

  const fillerPerThousand = (totalFillerCount / effectiveDenominator) * 1000;
  const concisenessScore = hasMeaningfulText
    ? clampScore(100 - Math.max(0, fillerPerThousand - 6) * 2.8)
    : 100;

  const structureScore = hasMeaningfulText
    ? clampScore(100 - denseParagraphs.length * 14)
    : 100;

  const typoPerThousand = (typographyIssueCount / effectiveDenominator) * 1000;
  const typographyScore = hasMeaningfulText
    ? clampScore(100 - Math.min(60, typoPerThousand * 1.8))
    : typographyIssueCount === 0
      ? 100
      : clampScore(100 - typographyIssueCount * 6);

  const overall = clampScore(
    rhythmScore * 0.3 +
      concisenessScore * 0.25 +
      structureScore * 0.2 +
      typographyScore * 0.25,
  );

  // 6. Prioritized, actionable suggestions
  const suggestions: CraftSuggestion[] = [];

  if (typographyIssueCount > 0) {
    suggestions.push({
      id: "suggest:typography",
      kind: "typography-polish",
      severity: typographyIssueCount >= 5 ? "attention" : "info",
      metricValue: typographyIssueCount,
    });
  }

  for (const dense of denseParagraphs.slice(0, 3)) {
    suggestions.push({
      id: `suggest:dense:${dense.paragraphIndex}`,
      kind: "dense-paragraph",
      severity: dense.unitCount >= 380 ? "attention" : "info",
      paragraphIndex: dense.paragraphIndex,
      metricValue: dense.unitCount,
    });
  }

  if (bucketCounts.marathon > 0) {
    suggestions.push({
      id: "suggest:marathon",
      kind: "marathon-sentences",
      severity: bucketCounts.marathon >= 3 ? "attention" : "info",
      metricValue: bucketCounts.marathon,
    });
  }

  if (
    hasMeaningfulText &&
    sentences.length >= 6 &&
    stylometry.cadenceBurstiness < 0.25 &&
    !isPoetry
  ) {
    suggestions.push({
      id: "suggest:monotone",
      kind: "monotone-rhythm",
      severity: "info",
      metricValue: Math.round(stylometry.cadenceBurstiness * 100),
    });
  }

  const topFiller = fillerHotspots[0];
  if (topFiller && topFiller.count >= 3 && topFiller.perThousandUnits >= 4) {
    suggestions.push({
      id: `suggest:filler:${topFiller.term}`,
      kind: "filler-overuse",
      severity: topFiller.count >= 6 ? "attention" : "info",
      metricValue: topFiller.count,
      detailTerm: topFiller.term,
      paragraphIndex: topFiller.paragraphIndices[0],
    });
  }

  return {
    stylometry,
    paragraphCount: paragraphs.length,
    rhythmBuckets,
    fillerHotspots: fillerHotspots.slice(0, 8),
    totalFillerCount,
    denseParagraphs,
    typographyIssueCount,
    scores: {
      overall,
      rhythm: rhythmScore,
      conciseness: concisenessScore,
      structure: structureScore,
      typography: typographyScore,
    },
    suggestions,
  };
}
