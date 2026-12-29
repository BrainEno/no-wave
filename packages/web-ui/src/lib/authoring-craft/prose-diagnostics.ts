import {
  CJK_STOP_WORDS,
  CJK_TRANSLATIONESE_PATTERNS,
  EN_ADVERB_WHITELIST,
  EN_CLICHES,
  EN_FILTER_WORDS,
  EN_STOP_WORDS,
  getProseDiagnosticsCopy,
  type DiagnosticCategory,
  type DiagnosticSeverity,
} from "./prose-diagnostics-copy.ts";
import { countLiteraryWords, stripHtmlComments, type CraftLocale } from "./storage.ts";

export interface ProseDiagnosticFinding {
  readonly id: string;
  readonly category: DiagnosticCategory;
  readonly severity: DiagnosticSeverity;
  readonly paragraphIndex: number;
  readonly sentenceIndex: number | null;
  readonly excerpt: string;
  readonly matchedText: string;
  readonly message: string;
  readonly advice: string;
}

export interface LexicalEchoHit {
  readonly id: string;
  readonly term: string;
  readonly firstParagraph: number;
  readonly secondParagraph: number;
  readonly distanceWords: number;
  readonly occurrencesInWindow: number;
  readonly excerpt: string;
}

export interface ParagraphRhythmProfile {
  readonly index: number;
  readonly wordCount: number;
  readonly sentenceCount: number;
  readonly avgSentenceLength: number;
  readonly dialogueRatio: number;
  readonly pacing: "staccato" | "balanced" | "expansive" | "dense";
  readonly preview: string;
}

export interface LengthBucket {
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly count: number;
}

export interface ProseDiagnosticsOptions {
  readonly locale?: CraftLocale;
  readonly echoWindowWords?: number;
  readonly marathonThresholdWords?: number;
  readonly narrationWallWords?: number;
  readonly monotonyRunLength?: number;
  readonly ignoredTerms?: readonly string[];
}

export interface ProseDiagnosticsReport {
  readonly analyzedAt: string;
  readonly totalWords: number;
  readonly totalParagraphs: number;
  readonly totalSentences: number;
  readonly avgSentenceLength: number;
  readonly sentenceLengthStdDev: number;
  readonly sentenceLengthCv: number;
  readonly dialogueRatio: number;
  readonly overallScore: number;
  readonly rhythmScore: number;
  readonly freshnessScore: number;
  readonly economyScore: number;
  readonly dialogueScore: number;
  readonly lengthHistogram: readonly LengthBucket[];
  readonly paragraphs: readonly ParagraphRhythmProfile[];
  readonly echoes: readonly LexicalEchoHit[];
  readonly findings: readonly ProseDiagnosticFinding[];
}

interface ParsedSentence {
  readonly paragraphIndex: number;
  readonly sentenceIndex: number;
  readonly text: string;
  readonly wordCount: number;
  readonly opener: string;
  readonly isCjkDominant: boolean;
}

interface TokenOccurrence {
  readonly normalized: string;
  readonly display: string;
  readonly wordOffset: number;
  readonly paragraphIndex: number;
  readonly sentenceText: string;
}

const EN_ABBREVIATIONS = /\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|No|vs|etc|e\.g|i\.e)\./gi;
const DIALOGUE_SPAN_RE = /“[^”\n]{1,400}”|「[^」\n]{1,400}」|『[^』\n]{1,400}』|"[^"\n]{1,400}"/g;
const PASSIVE_VOICE_RE =
  /\b(?:was|were|is|are|been|being|be)\s+(?:[a-z]+ly\s+)?([a-z]{3,}(?:ed|en|wn|nt|ht|pt|ld|lt|st))\b/gi;
const NON_PASSIVE_PARTICIPLES = new Set([
  "been",
  "open",
  "even",
  "often",
  "then",
  "when",
  "down",
  "own",
  "fast",
  "last",
  "past",
  "next",
  "best",
  "most",
  "just",
  "cold",
  "old",
  "wild",
  "mild",
  "gold",
  "bold",
  "tired",
  "excited",
  "interested",
  "surprised",
  "worried",
  "confused",
  "scared",
  "bored",
  "pleased",
  "relieved",
  "ashamed",
  "determined",
  "married",
  "drunk",
  "awake",
  "asleep",
  "present",
  "silent",
  "different",
  "distant",
  "absent",
  "patient",
  "violent",
  "recent",
  "urgent",
  "ancient",
]);

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function makeExcerpt(text: string, maxLen = 78): string {
  const compact = text.replace(/\s+/g, " ").trim();
  if (compact.length <= maxLen) return compact;
  return `${compact.slice(0, maxLen - 1)}…`;
}

function isCjkDominantText(text: string): boolean {
  const cjk = (text.match(/[\u4E00-\u9FFF\u3400-\u4DBF]/g) ?? []).length;
  const latin = (text.match(/[A-Za-z]/g) ?? []).length;
  return cjk >= latin * 0.45 && cjk > 0;
}

function stripMarkdownDecorators(text: string): string {
  return stripHtmlComments(text)
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^>\s?/gm, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1");
}

/**
 * Splits raw manuscript text into clean prose paragraphs, omitting scene dividers.
 */
export function splitProseParagraphs(markdown: string): string[] {
  const cleaned = stripMarkdownDecorators(markdown.replace(/\r\n?/g, "\n"));
  return cleaned
    .split(/\n{2,}/)
    .map((block) => block.replace(/\n+/g, " ").trim())
    .filter((block) => {
      if (!block) return false;
      if (/^(?:\*{3,}|-{3,}|_{3,}|—{2,}|§)$/.test(block)) return false;
      return countLiteraryWords(block) > 0;
    });
}

/**
 * Bilingual sentence splitter supporting CJK terminal punctuation and English abbreviations.
 */
export function splitProseSentences(paragraph: string): string[] {
  const trimmed = paragraph.trim();
  if (!trimmed) return [];

  // Temporarily shield English abbreviations so dots don't prematurely split sentences.
  const shielded = trimmed.replace(EN_ABBREVIATIONS, (match) => match.replace(/\./g, "\uE000"));
  const rawParts: string[] = [];
  let buffer = "";

  for (let i = 0; i < shielded.length; i += 1) {
    const ch = shielded[i]!;
    buffer += ch;

    const next = shielded[i + 1] ?? "";
    const isCjkEnd = ch === "。" || ch === "！" || ch === "？";
    const isLatinEnd =
      (ch === "." || ch === "!" || ch === "?") &&
      (next === "" || /[\s"'”’」』\)\]]/.test(next)) &&
      shielded[i - 1] !== ".";

    if (isCjkEnd || isLatinEnd) {
      // Consume trailing closing quotes or repeated punctuation.
      while (i + 1 < shielded.length && /[”’"'」』）\)\]\!\?！？。…]/.test(shielded[i + 1]!)) {
        i += 1;
        buffer += shielded[i]!;
      }
      const restored = buffer.replace(/\uE000/g, ".").trim();
      if (restored.length > 0) {
        rawParts.push(restored);
      }
      buffer = "";
    }
  }

  const tail = buffer.replace(/\uE000/g, ".").trim();
  if (tail.length > 0) {
    rawParts.push(tail);
  }
  return rawParts;
}

function extractSentenceOpener(sentence: string, isCjk: boolean): string {
  const stripped = sentence.replace(/^[“"'「『（(\[\s—–-]+/, "").trim();
  if (!stripped) return "";
  if (isCjk) {
    const match = stripped.match(/^[\u4E00-\u9FFF]{1,2}/);
    return match ? match[0] : stripped.slice(0, 2);
  }
  const match = stripped.match(/^[A-Za-z]+(?:'[A-Za-z]+)?/);
  return match ? match[0].toLowerCase() : "";
}

function computeDialogueRatio(text: string): number {
  const total = countLiteraryWords(text);
  if (total === 0) return 0;
  let dialogueWords = 0;
  const matches = text.match(DIALOGUE_SPAN_RE) ?? [];
  for (const span of matches) {
    dialogueWords += countLiteraryWords(span);
  }
  return clamp(dialogueWords / total, 0, 1);
}

function classifyParagraphPacing(
  wordCount: number,
  avgSentenceLength: number,
  narrationWallWords: number,
): ParagraphRhythmProfile["pacing"] {
  if (wordCount >= narrationWallWords) return "dense";
  if (avgSentenceLength <= 11) return "staccato";
  if (avgSentenceLength >= 28) return "expansive";
  return "balanced";
}

function extractContentTokens(
  sentences: readonly ParsedSentence[],
  ignoredTerms: Set<string>,
): TokenOccurrence[] {
  const tokens: TokenOccurrence[] = [];
  let cursorWords = 0;

  for (const sentence of sentences) {
    // 1. English content words (length >= 4, not stop words).
    const enMatches = sentence.text.matchAll(/\b[A-Za-z]{4,}(?:'[A-Za-z]+)?\b/g);
    let localOffset = 0;
    for (const match of enMatches) {
      const display = match[0];
      const normalized = display.toLowerCase();
      localOffset += 1;
      if (EN_STOP_WORDS.has(normalized) || ignoredTerms.has(normalized)) continue;
      tokens.push({
        normalized,
        display,
        wordOffset: cursorWords + localOffset,
        paragraphIndex: sentence.paragraphIndex,
        sentenceText: sentence.text,
      });
    }

    // 2. CJK content bigrams from contiguous ideograph runs (avoiding stop words & single-char particles).
    const cjkRuns = sentence.text.match(/[\u4E00-\u9FFF]{2,}/g) ?? [];
    for (const run of cjkRuns) {
      // Sample non-overlapping / strided 2-char lexical units to prevent overlapping false echoes inside one word.
      for (let i = 0; i + 2 <= run.length; i += 2) {
        const gram = run.slice(i, i + 2);
        localOffset += 1;
        if (CJK_STOP_WORDS.has(gram) || ignoredTerms.has(gram)) continue;
        if (gram[0] === gram[1]) continue; // Skip reduplicatives like 慢慢 / 轻轻
        tokens.push({
          normalized: gram,
          display: gram,
          wordOffset: cursorWords + localOffset,
          paragraphIndex: sentence.paragraphIndex,
          sentenceText: sentence.text,
        });
      }
    }

    cursorWords += Math.max(1, sentence.wordCount);
  }

  return tokens;
}

function detectLexicalEchoes(
  tokens: readonly TokenOccurrence[],
  windowWords: number,
): LexicalEchoHit[] {
  const lastSeenByTerm = new Map<string, TokenOccurrence>();
  const windowCountByTerm = new Map<string, number>();
  const echoes: LexicalEchoHit[] = [];
  const emittedPairs = new Set<string>();

  for (const token of tokens) {
    const prev = lastSeenByTerm.get(token.normalized);
    if (prev) {
      const distance = token.wordOffset - prev.wordOffset;
      if (distance > 1 && distance <= windowWords) {
        const pairKey = `${token.normalized}:${prev.paragraphIndex}:${token.paragraphIndex}`;
        const count = (windowCountByTerm.get(token.normalized) ?? 1) + 1;
        windowCountByTerm.set(token.normalized, count);
        if (!emittedPairs.has(pairKey)) {
          emittedPairs.add(pairKey);
          echoes.push({
            id: `echo-${echoes.length + 1}`,
            term: token.display,
            firstParagraph: prev.paragraphIndex,
            secondParagraph: token.paragraphIndex,
            distanceWords: distance,
            occurrencesInWindow: count,
            excerpt: makeExcerpt(token.sentenceText),
          });
        }
      } else {
        windowCountByTerm.set(token.normalized, 1);
      }
    } else {
      windowCountByTerm.set(token.normalized, 1);
    }
    lastSeenByTerm.set(token.normalized, token);
  }

  return echoes.sort((a, b) => a.distanceWords - b.distanceWords).slice(0, 40);
}

function buildLengthHistogram(sentences: readonly ParsedSentence[]): LengthBucket[] {
  const buckets = [
    { label: "1–8", min: 1, max: 8, count: 0 },
    { label: "9–16", min: 9, max: 16, count: 0 },
    { label: "17–28", min: 17, max: 28, count: 0 },
    { label: "29–45", min: 29, max: 45, count: 0 },
    { label: "46+", min: 46, max: Number.POSITIVE_INFINITY, count: 0 },
  ];

  for (const s of sentences) {
    const bucket = buckets.find((b) => s.wordCount >= b.min && s.wordCount <= b.max);
    if (bucket) bucket.count += 1;
  }

  return buckets;
}

/**
 * Runs a complete literary craft and prose cadence analysis on a manuscript.
 */
export function analyzeProseCraft(
  markdown: string,
  options: ProseDiagnosticsOptions = {},
): ProseDiagnosticsReport {
  const locale: CraftLocale = options.locale ?? "zh-CN";
  const copy = getProseDiagnosticsCopy(locale);
  const echoWindowWords = options.echoWindowWords ?? 45;
  const marathonThreshold = options.marathonThresholdWords ?? 62;
  const narrationWallWords = options.narrationWallWords ?? 190;
  const monotonyRunLength = options.monotonyRunLength ?? 4;
  const ignoredTerms = new Set((options.ignoredTerms ?? []).map((t) => t.trim().toLowerCase()));

  const rawParagraphs = splitProseParagraphs(markdown);
  const sentences: ParsedSentence[] = [];
  const paragraphProfiles: ParagraphRhythmProfile[] = [];
  const findings: ProseDiagnosticFinding[] = [];
  let findingSeq = 0;

  const pushFinding = (item: Omit<ProseDiagnosticFinding, "id">) => {
    findingSeq += 1;
    findings.push({ id: `diag-${findingSeq}`, ...item });
  };

  let totalWords = 0;
  let totalDialogueWords = 0;

  rawParagraphs.forEach((paragraph, pIdx) => {
    const paragraphSentences = splitProseSentences(paragraph);
    const pWords = countLiteraryWords(paragraph);
    const pDialogueRatio = computeDialogueRatio(paragraph);
    totalWords += pWords;
    totalDialogueWords += Math.round(pWords * pDialogueRatio);

    const parsedInParagraph: ParsedSentence[] = paragraphSentences.map((sText, sIdx) => {
      const wCount = countLiteraryWords(sText);
      const isCjk = isCjkDominantText(sText);
      return {
        paragraphIndex: pIdx,
        sentenceIndex: sIdx,
        text: sText,
        wordCount: wCount,
        opener: extractSentenceOpener(sText, isCjk),
        isCjkDominant: isCjk,
      };
    });

    sentences.push(...parsedInParagraph);

    const avgLen =
      parsedInParagraph.length > 0
        ? Number(
            (
              parsedInParagraph.reduce((sum, s) => sum + s.wordCount, 0) / parsedInParagraph.length
            ).toFixed(1),
          )
        : pWords;

    const pacing = classifyParagraphPacing(pWords, avgLen, narrationWallWords);
    paragraphProfiles.push({
      index: pIdx,
      wordCount: pWords,
      sentenceCount: parsedInParagraph.length,
      avgSentenceLength: avgLen,
      dialogueRatio: Number(pDialogueRatio.toFixed(2)),
      pacing,
      preview: makeExcerpt(paragraph, 64),
    });

    if (pWords >= narrationWallWords && pDialogueRatio < 0.08) {
      pushFinding({
        category: "narration_wall",
        severity: "medium",
        paragraphIndex: pIdx,
        sentenceIndex: null,
        excerpt: makeExcerpt(paragraph),
        matchedText: `${pWords}`,
        message: copy.ruleMessages.narrationWall(pWords),
        advice: copy.ruleMessages.narrationWallAdvice,
      });
    }
  });

  // Per-sentence literary craft checks
  for (const s of sentences) {
    const effectiveMarathon = s.isCjkDominant ? Math.round(marathonThreshold * 1.25) : marathonThreshold;
    if (s.wordCount >= effectiveMarathon) {
      pushFinding({
        category: "marathon_sentence",
        severity: s.wordCount >= effectiveMarathon * 1.35 ? "high" : "medium",
        paragraphIndex: s.paragraphIndex,
        sentenceIndex: s.sentenceIndex,
        excerpt: makeExcerpt(s.text),
        matchedText: `${s.wordCount}`,
        message: copy.ruleMessages.marathonSentence(s.wordCount),
        advice: copy.ruleMessages.marathonSentenceAdvice,
      });
    }

    // CJK triple-"的" modifier chain
    if (s.isCjkDominant) {
      const deCount = (s.text.match(/的/g) ?? []).length;
      if (deCount >= 4 && s.wordCount <= 60) {
        pushFinding({
          category: "de_chain",
          severity: deCount >= 6 ? "high" : "medium",
          paragraphIndex: s.paragraphIndex,
          sentenceIndex: s.sentenceIndex,
          excerpt: makeExcerpt(s.text),
          matchedText: "的".repeat(Math.min(deCount, 6)),
          message: copy.ruleMessages.deChain(deCount),
          advice: copy.ruleMessages.deChainAdvice,
        });
      }

      for (const rule of CJK_TRANSLATIONESE_PATTERNS) {
        rule.pattern.lastIndex = 0;
        const match = rule.pattern.exec(s.text);
        if (match) {
          pushFinding({
            category: "translationese",
            severity: rule.severity,
            paragraphIndex: s.paragraphIndex,
            sentenceIndex: s.sentenceIndex,
            excerpt: makeExcerpt(s.text),
            matchedText: match[0],
            message: copy.ruleMessages.translationese(match[0]),
            advice: locale === "en" ? rule.suggestionEn : rule.suggestionZh,
          });
        }
      }
    } else {
      // English filter words
      const wordMatches = s.text.matchAll(/\b([A-Za-z]+)\b/g);
      let foundFilterInSentence = false;
      let foundAdverbInSentence = false;
      for (const wm of wordMatches) {
        const raw = wm[1]!;
        const lower = raw.toLowerCase();
        if (!foundFilterInSentence && EN_FILTER_WORDS.has(lower)) {
          foundFilterInSentence = true;
          pushFinding({
            category: "filter_word",
            severity: "low",
            paragraphIndex: s.paragraphIndex,
            sentenceIndex: s.sentenceIndex,
            excerpt: makeExcerpt(s.text),
            matchedText: raw,
            message: copy.ruleMessages.filterWord(raw),
            advice: copy.ruleMessages.filterWordAdvice,
          });
        }
        if (
          !foundAdverbInSentence &&
          lower.length >= 6 &&
          lower.endsWith("ly") &&
          !EN_ADVERB_WHITELIST.has(lower)
        ) {
          foundAdverbInSentence = true;
          pushFinding({
            category: "weak_adverb",
            severity: "low",
            paragraphIndex: s.paragraphIndex,
            sentenceIndex: s.sentenceIndex,
            excerpt: makeExcerpt(s.text),
            matchedText: raw,
            message: copy.ruleMessages.weakAdverb(raw),
            advice: copy.ruleMessages.weakAdverbAdvice,
          });
        }
      }

      // Passive voice check
      PASSIVE_VOICE_RE.lastIndex = 0;
      const passiveMatch = PASSIVE_VOICE_RE.exec(s.text);
      if (passiveMatch && !NON_PASSIVE_PARTICIPLES.has(passiveMatch[1]!.toLowerCase())) {
        pushFinding({
          category: "passive_voice",
          severity: "low",
          paragraphIndex: s.paragraphIndex,
          sentenceIndex: s.sentenceIndex,
          excerpt: makeExcerpt(s.text),
          matchedText: passiveMatch[0],
          message: copy.ruleMessages.passiveVoice(passiveMatch[0]),
          advice: copy.ruleMessages.passiveVoiceAdvice,
        });
      }

      // Cliché check
      const lowerSentence = s.text.toLowerCase();
      for (const cliche of EN_CLICHES) {
        if (lowerSentence.includes(cliche)) {
          pushFinding({
            category: "cliche",
            severity: "medium",
            paragraphIndex: s.paragraphIndex,
            sentenceIndex: s.sentenceIndex,
            excerpt: makeExcerpt(s.text),
            matchedText: cliche,
            message: copy.ruleMessages.cliche(cliche),
            advice: copy.ruleMessages.clicheAdvice,
          });
        }
      }
    }
  }

  // Cadence monotony runs (consecutive sentences clustered in a narrow length band)
  let runStart = 0;
  while (runStart < sentences.length) {
    let runEnd = runStart;
    let minLen = sentences[runStart]!.wordCount;
    let maxLen = minLen;
    while (runEnd + 1 < sentences.length) {
      const nextLen = sentences[runEnd + 1]!.wordCount;
      const candMin = Math.min(minLen, nextLen);
      const candMax = Math.max(maxLen, nextLen);
      if (candMax - candMin <= 5 && candMin >= 5) {
        minLen = candMin;
        maxLen = candMax;
        runEnd += 1;
      } else {
        break;
      }
    }
    const runLen = runEnd - runStart + 1;
    if (runLen >= monotonyRunLength) {
      const anchor = sentences[runStart]!;
      pushFinding({
        category: "cadence_monotony",
        severity: runLen >= monotonyRunLength + 2 ? "high" : "medium",
        paragraphIndex: anchor.paragraphIndex,
        sentenceIndex: anchor.sentenceIndex,
        excerpt: makeExcerpt(anchor.text),
        matchedText: `${minLen}-${maxLen}`,
        message: copy.ruleMessages.cadenceMonotony(runLen, minLen, maxLen),
        advice: copy.ruleMessages.cadenceMonotonyAdvice,
      });
      runStart = runEnd + 1;
    } else {
      runStart += 1;
    }
  }

  // Consecutive identical sentence openers (3+ in a row)
  let opStart = 0;
  while (opStart < sentences.length) {
    const opener = sentences[opStart]!.opener;
    if (!opener) {
      opStart += 1;
      continue;
    }
    let opEnd = opStart;
    while (opEnd + 1 < sentences.length && sentences[opEnd + 1]!.opener === opener) {
      opEnd += 1;
    }
    const count = opEnd - opStart + 1;
    if (count >= 3) {
      const anchor = sentences[opStart]!;
      pushFinding({
        category: "opener_repeat",
        severity: "medium",
        paragraphIndex: anchor.paragraphIndex,
        sentenceIndex: anchor.sentenceIndex,
        excerpt: makeExcerpt(anchor.text),
        matchedText: opener,
        message: copy.ruleMessages.openerRepeat(opener, count),
        advice: copy.ruleMessages.openerRepeatAdvice,
      });
      opStart = opEnd + 1;
    } else {
      opStart += 1;
    }
  }

  // Proximity lexical echoes
  const tokens = extractContentTokens(sentences, ignoredTerms);
  const echoes = detectLexicalEchoes(tokens, echoWindowWords);
  for (const echo of echoes.slice(0, 12)) {
    pushFinding({
      category: "lexical_echo",
      severity: echo.distanceWords <= 18 ? "high" : "medium",
      paragraphIndex: echo.secondParagraph,
      sentenceIndex: null,
      excerpt: echo.excerpt,
      matchedText: echo.term,
      message: copy.ruleMessages.lexicalEcho(echo.term, echo.distanceWords),
      advice: copy.ruleMessages.lexicalEchoAdvice,
    });
  }

  // Aggregate rhythm statistics
  const avgSentenceLength =
    sentences.length > 0
      ? Number((sentences.reduce((sum, s) => sum + s.wordCount, 0) / sentences.length).toFixed(1))
      : 0;

  const variance =
    sentences.length > 1
      ? sentences.reduce((sum, s) => sum + (s.wordCount - avgSentenceLength) ** 2, 0) /
        sentences.length
      : 0;
  const stdDev = Number(Math.sqrt(variance).toFixed(2));
  const cv = avgSentenceLength > 0 ? Number((stdDev / avgSentenceLength).toFixed(2)) : 0;
  const dialogueRatio = totalWords > 0 ? Number((totalDialogueWords / totalWords).toFixed(2)) : 0;

  // Compute sub-scores (0-100)
  const monotonyFindings = findings.filter(
    (f) => f.category === "cadence_monotony" || f.category === "opener_repeat",
  ).length;
  const marathonFindings = findings.filter((f) => f.category === "marathon_sentence").length;
  const economyFindings = findings.filter(
    (f) =>
      f.category === "translationese" ||
      f.category === "de_chain" ||
      f.category === "filter_word" ||
      f.category === "weak_adverb" ||
      f.category === "passive_voice" ||
      f.category === "cliche",
  ).length;
  const wallFindings = findings.filter((f) => f.category === "narration_wall").length;

  const cvBonus = cv >= 0.35 && cv <= 0.85 ? 8 : cv < 0.2 && sentences.length >= 4 ? -12 : 0;
  const rhythmScore =
    sentences.length === 0
      ? 100
      : clamp(100 - monotonyFindings * 14 - marathonFindings * 8 + cvBonus, 20, 100);
  const freshnessScore =
    totalWords === 0 ? 100 : clamp(100 - echoes.length * 7, 25, 100);
  const economyScore =
    sentences.length === 0
      ? 100
      : clamp(100 - Math.round((economyFindings / Math.max(1, sentences.length)) * 120), 25, 100);
  const dialogueScore =
    rawParagraphs.length === 0 ? 100 : clamp(100 - wallFindings * 15, 35, 100);

  const overallScore = Math.round(
    rhythmScore * 0.32 + freshnessScore * 0.24 + economyScore * 0.28 + dialogueScore * 0.16,
  );

  const severityWeight: Record<DiagnosticSeverity, number> = { high: 0, medium: 1, low: 2 };
  const sortedFindings = [...findings].sort(
    (a, b) =>
      severityWeight[a.severity] - severityWeight[b.severity] ||
      a.paragraphIndex - b.paragraphIndex,
  );

  return {
    analyzedAt: new Date().toISOString(),
    totalWords,
    totalParagraphs: rawParagraphs.length,
    totalSentences: sentences.length,
    avgSentenceLength,
    sentenceLengthStdDev: stdDev,
    sentenceLengthCv: cv,
    dialogueRatio,
    overallScore,
    rhythmScore,
    freshnessScore,
    economyScore,
    dialogueScore,
    lengthHistogram: buildLengthHistogram(sentences),
    paragraphs: paragraphProfiles,
    echoes,
    findings: sortedFindings,
  };
}

/**
 * Exports a prose diagnostics report as clean Markdown for editorial archiving or revision checklists.
 */
export function exportProseDiagnosticsMarkdown(
  report: ProseDiagnosticsReport,
  locale: CraftLocale = "zh-CN",
): string {
  const copy = getProseDiagnosticsCopy(locale);
  const lines: string[] = [
    `# ${copy.reportTitle}`,
    "",
    `## ${copy.summaryHeading}`,
    `- **${copy.craftScoreLabel}**: ${report.overallScore} / 100`,
    `- **${copy.rhythmScoreLabel}**: ${report.rhythmScore} / 100`,
    `- **${copy.freshnessScoreLabel}**: ${report.freshnessScore} / 100`,
    `- **${copy.economyScoreLabel}**: ${report.economyScore} / 100`,
    `- **${copy.dialogueScoreLabel}**: ${report.dialogueScore} / 100`,
    "",
    `## ${copy.metricsHeading}`,
    `- ${copy.wordCountLabel}: ${report.totalWords}`,
    `- ${copy.sentenceCountLabel}: ${report.totalSentences}`,
    `- ${copy.avgSentenceLengthLabel}: ${report.avgSentenceLength}`,
    `- ${copy.lengthVarianceLabel}: ${report.sentenceLengthCv}`,
    `- ${copy.dialogueRatioLabel}: ${Math.round(report.dialogueRatio * 100)}%`,
    "",
    `## ${copy.findingsHeading}`,
  ];

  if (report.findings.length === 0) {
    lines.push(`- ${copy.noFindings}`);
  } else {
    for (const f of report.findings) {
      lines.push(
        `- [${copy.severityLabels[f.severity]} · ${copy.categoryLabels[f.category]}] P${f.paragraphIndex + 1}: ${f.message}`,
      );
      lines.push(`  - > ${f.excerpt}`);
      lines.push(`  - ${f.advice}`);
    }
  }

  lines.push("", `## ${copy.echoesHeading}`);
  if (report.echoes.length === 0) {
    lines.push(`- ${copy.noEchoes}`);
  } else {
    for (const e of report.echoes) {
      lines.push(
        `- **${e.term}** (P${e.firstParagraph + 1} → P${e.secondParagraph + 1}, Δ${e.distanceWords}): ${e.excerpt}`,
      );
    }
  }

  lines.push("");
  return lines.join("\n");
}
