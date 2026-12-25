/**
 * Bilingual Literary Stylometry & Reading Rhythm Analyzer.
 *
 * Computes quantitative craft diagnostics for serious literary prose & essays:
 * - CJK vs. Latin character composition & effective word/character count
 * - Sentence length distribution (mean, median, p90, burstiness/variance index)
 * - Moving-Average Type-Token Ratio (MATTR) for length-independent lexical richness
 * - Dialogue ratio across CJK quotes (「」『』“”) and English quotes ("...")
 * - Paragraph pacing profile & literary cadence classification
 */

export interface StylometryReport {
  totalChars: number;
  cjkChars: number;
  latinWords: number;
  effectiveUnits: number; // cjkChars + latinWords
  cjkShare: number;
  paragraphCount: number;
  sentenceCount: number;
  sentenceLengthMean: number;
  sentenceLengthMedian: number;
  sentenceLengthP90: number;
  cadenceBurstiness: number; // coefficient of variation (stdDev / mean)
  lexicalDiversityMattr: number; // 0..1
  dialogueRatio: number; // 0..1
  punctuationPer100Units: number;
  estimatedReadingMinutes: number;
  cadenceProfile: 'staccato' | 'balanced' | 'flowing' | 'polyphonic';
}

function isCjkChar(ch: string): boolean {
  const cp = ch.codePointAt(0) ?? 0;
  return (cp >= 0x4e00 && cp <= 0x9fff) || (cp >= 0x3400 && cp <= 0x4dbf);
}

function splitSentences(text: string): string[] {
  return text
    .replace(/\r\n/g, '\n')
    .split(/(?<=[。！？!?\.])\s+|\n{2,}/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function countUnits(text: string): { cjk: number; latinWords: number; tokens: string[] } {
  let cjk = 0;
  const tokens: string[] = [];
  let latinBuf = '';

  const flushLatin = (): void => {
    if (!latinBuf) return;
    tokens.push(latinBuf.toLowerCase());
    latinBuf = '';
  };

  for (const ch of text) {
    if (isCjkChar(ch)) {
      flushLatin();
      cjk += 1;
      tokens.push(ch);
    } else if (/[A-Za-z0-9']/.test(ch)) {
      latinBuf += ch;
    } else {
      flushLatin();
    }
  }
  flushLatin();

  const latinWords = tokens.length - cjk;
  return { cjk, latinWords, tokens };
}

/**
 * Moving-Average Type-Token Ratio (MATTR) over a sliding window of size W.
 * Unlike raw TTR, MATTR remains comparable between a 500-word sketch and a 12,000-word novella.
 */
export function computeMattr(tokens: string[], windowSize = 50): number {
  if (tokens.length === 0) return 0;
  if (tokens.length <= windowSize) {
    return Number((new Set(tokens).size / tokens.length).toFixed(4));
  }

  const freq = new Map<string, number>();
  let unique = 0;
  for (let i = 0; i < windowSize; i += 1) {
    const t = tokens[i];
    const c = freq.get(t) ?? 0;
    if (c === 0) unique += 1;
    freq.set(t, c + 1);
  }

  let sumTtr = unique / windowSize;
  const windows = tokens.length - windowSize + 1;

  for (let i = windowSize; i < tokens.length; i += 1) {
    const outTok = tokens[i - windowSize];
    const outCount = (freq.get(outTok) ?? 1) - 1;
    if (outCount <= 0) {
      freq.delete(outTok);
      unique -= 1;
    } else {
      freq.set(outTok, outCount);
    }

    const inTok = tokens[i];
    const inCount = freq.get(inTok) ?? 0;
    if (inCount === 0) unique += 1;
    freq.set(inTok, inCount + 1);

    sumTtr += unique / windowSize;
  }

  return Number((sumTtr / windows).toFixed(4));
}

function measureDialogueChars(text: string): number {
  let quoted = 0;
  const patterns = [
    /「[^」\n]{1,400}」/g,
    /『[^』\n]{1,400}』/g,
    /“[^”\n]{1,400}”/g,
    /"[^"\n]{1,400}"/g,
  ];
  for (const re of patterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      quoted += m[0].length;
    }
  }
  return Math.min(text.length, quoted);
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p));
  return sorted[idx];
}

export function analyzeLiteraryStylometry(text: string): StylometryReport {
  const cleaned = text.trim();
  if (!cleaned) {
    return {
      totalChars: 0,
      cjkChars: 0,
      latinWords: 0,
      effectiveUnits: 0,
      cjkShare: 0,
      paragraphCount: 0,
      sentenceCount: 0,
      sentenceLengthMean: 0,
      sentenceLengthMedian: 0,
      sentenceLengthP90: 0,
      cadenceBurstiness: 0,
      lexicalDiversityMattr: 0,
      dialogueRatio: 0,
      punctuationPer100Units: 0,
      estimatedReadingMinutes: 0,
      cadenceProfile: 'balanced',
    };
  }

  const paragraphs = cleaned
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  const sentences = splitSentences(cleaned);
  const { cjk, latinWords, tokens } = countUnits(cleaned);
  const effectiveUnits = cjk + latinWords;

  const sentenceLengths = sentences
    .map((s) => {
      const u = countUnits(s);
      return u.cjk + u.latinWords;
    })
    .filter((len) => len > 0)
    .sort((a, b) => a - b);

  const mean =
    sentenceLengths.length > 0
      ? sentenceLengths.reduce((acc, n) => acc + n, 0) / sentenceLengths.length
      : 0;
  const variance =
    sentenceLengths.length > 0
      ? sentenceLengths.reduce((acc, n) => acc + (n - mean) * (n - mean), 0) / sentenceLengths.length
      : 0;
  const stdDev = Math.sqrt(variance);
  const burstiness = mean > 0 ? stdDev / mean : 0;

  const punctMatches = cleaned.match(/[，。、；：！？—…,.!?;:()（）《》「」“”"]/g);
  const punctCount = punctMatches ? punctMatches.length : 0;

  const dialogueChars = measureDialogueChars(cleaned);
  const nonWsChars = cleaned.replace(/\s+/g, '').length;
  const dialogueRatio = nonWsChars > 0 ? Math.min(1, dialogueChars / nonWsChars) : 0;

  // Literary reading speeds: ~360 CJK chars/min, ~220 English words/min
  const readingMinutes = Math.max(1, Math.ceil(cjk / 360 + latinWords / 220));

  let cadenceProfile: StylometryReport['cadenceProfile'] = 'balanced';
  if (burstiness >= 0.65) {
    cadenceProfile = 'polyphonic';
  } else if (mean < 12) {
    cadenceProfile = 'staccato';
  } else if (mean > 26) {
    cadenceProfile = 'flowing';
  }

  return {
    totalChars: cleaned.length,
    cjkChars: cjk,
    latinWords,
    effectiveUnits,
    cjkShare: effectiveUnits > 0 ? Number((cjk / effectiveUnits).toFixed(4)) : 0,
    paragraphCount: paragraphs.length,
    sentenceCount: sentenceLengths.length,
    sentenceLengthMean: Number(mean.toFixed(2)),
    sentenceLengthMedian: percentile(sentenceLengths, 0.5),
    sentenceLengthP90: percentile(sentenceLengths, 0.9),
    cadenceBurstiness: Number(burstiness.toFixed(4)),
    lexicalDiversityMattr: computeMattr(tokens, 50),
    dialogueRatio: Number(dialogueRatio.toFixed(4)),
    punctuationPer100Units: effectiveUnits > 0 ? Number(((punctCount / effectiveUnits) * 100).toFixed(2)) : 0,
    estimatedReadingMinutes: readingMinutes,
    cadenceProfile,
  };
}
