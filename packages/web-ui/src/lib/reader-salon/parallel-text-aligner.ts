/**
 * Bilingual Parallel-Text Aligner & TMX 1.4b Exporter.
 *
 * Aligns Chinese (CJK) and English literary paragraphs using a Gale-Church style
 * dynamic programming alignment model supporting 1:1, 1:2, 2:1, 1:0, and 0:1
 * alignment beads, normalized for CJK-to-English character expansion ratio (~2.8x).
 * Also exports aligned pairs to standard TMX 1.4b Translation Memory XML.
 */

export type AlignmentBeadKind = '1:1' | '1:2' | '2:1' | '1:0' | '0:1';

export interface AlignedParagraphPair {
  index: number;
  kind: AlignmentBeadKind;
  sourceParagraphs: string[];
  targetParagraphs: string[];
  sourceLength: number;
  targetLength: number;
  alignmentCost: number;
  driftWarning: boolean;
}

export interface ParallelAlignmentResult {
  pairs: AlignedParagraphPair[];
  totalCost: number;
  driftCount: number;
  sourceCount: number;
  targetCount: number;
}

const DEFAULT_EN_PER_ZH_RATIO = 2.8;

function effectiveLength(text: string): number {
  return text.replace(/\s+/g, '').length;
}

function pairCost(srcLen: number, tgtLen: number, expectedRatio: number): number {
  if (srcLen === 0 && tgtLen === 0) return 0;
  if (srcLen === 0 || tgtLen === 0) return 3.2;
  const expectedTgt = srcLen * expectedRatio;
  const diff = Math.abs(tgtLen - expectedTgt);
  const scale = Math.max(12, Math.sqrt(expectedTgt * expectedRatio));
  return diff / scale;
}

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function splitLiteraryParagraphs(text: string): string[] {
  return text
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
}

/**
 * Aligns source (zh) and target (en) paragraphs via dynamic programming.
 */
export function alignParallelParagraphs(
  sourceParagraphs: string[],
  targetParagraphs: string[],
  expectedTargetToSourceRatio = DEFAULT_EN_PER_ZH_RATIO,
): ParallelAlignmentResult {
  const m = sourceParagraphs.length;
  const n = targetParagraphs.length;

  const srcLens = sourceParagraphs.map(effectiveLength);
  const tgtLens = targetParagraphs.map(effectiveLength);

  const INF = 1e9;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(INF));
  const back: Array<Array<{ di: number; dj: number; kind: AlignmentBeadKind; stepCost: number } | null>> =
    Array.from({ length: m + 1 }, () => new Array(n + 1).fill(null));

  dp[0][0] = 0;

  for (let i = 0; i <= m; i += 1) {
    for (let j = 0; j <= n; j += 1) {
      if (dp[i][j] >= INF) continue;

      // 1:1
      if (i + 1 <= m && j + 1 <= n) {
        const c = pairCost(srcLens[i], tgtLens[j], expectedTargetToSourceRatio);
        if (dp[i][j] + c < dp[i + 1][j + 1]) {
          dp[i + 1][j + 1] = dp[i][j] + c;
          back[i + 1][j + 1] = { di: 1, dj: 1, kind: '1:1', stepCost: c };
        }
      }
      // 1:2 (one source paragraph split into two target paragraphs)
      if (i + 1 <= m && j + 2 <= n) {
        const c = pairCost(srcLens[i], tgtLens[j] + tgtLens[j + 1], expectedTargetToSourceRatio) + 0.45;
        if (dp[i][j] + c < dp[i + 1][j + 2]) {
          dp[i + 1][j + 2] = dp[i][j] + c;
          back[i + 1][j + 2] = { di: 1, dj: 2, kind: '1:2', stepCost: c };
        }
      }
      // 2:1 (two source paragraphs merged into one target paragraph)
      if (i + 2 <= m && j + 1 <= n) {
        const c = pairCost(srcLens[i] + srcLens[i + 1], tgtLens[j], expectedTargetToSourceRatio) + 0.45;
        if (dp[i][j] + c < dp[i + 2][j + 1]) {
          dp[i + 2][j + 1] = dp[i][j] + c;
          back[i + 2][j + 1] = { di: 2, dj: 1, kind: '2:1', stepCost: c };
        }
      }
      // 1:0 (untranslated source paragraph)
      if (i + 1 <= m) {
        const c = 3.2;
        if (dp[i][j] + c < dp[i + 1][j]) {
          dp[i + 1][j] = dp[i][j] + c;
          back[i + 1][j] = { di: 1, dj: 0, kind: '1:0', stepCost: c };
        }
      }
      // 0:1 (extra target paragraph)
      if (j + 1 <= n) {
        const c = 3.2;
        if (dp[i][j] + c < dp[i][j + 1]) {
          dp[i][j + 1] = dp[i][j] + c;
          back[i][j + 1] = { di: 0, dj: 1, kind: '0:1', stepCost: c };
        }
      }
    }
  }

  const rawPairs: Array<Omit<AlignedParagraphPair, 'index'>> = [];
  let ci = m;
  let cj = n;
  while (ci > 0 || cj > 0) {
    const step = back[ci][cj];
    if (!step) break;
    const sSlice = sourceParagraphs.slice(ci - step.di, ci);
    const tSlice = targetParagraphs.slice(cj - step.dj, cj);
    const sLen = sSlice.reduce((sum, p) => sum + effectiveLength(p), 0);
    const tLen = tSlice.reduce((sum, p) => sum + effectiveLength(p), 0);
    rawPairs.push({
      kind: step.kind,
      sourceParagraphs: sSlice,
      targetParagraphs: tSlice,
      sourceLength: sLen,
      targetLength: tLen,
      alignmentCost: Number(step.stepCost.toFixed(3)),
      driftWarning: step.kind === '1:0' || step.kind === '0:1' || step.stepCost >= 2.2,
    });
    ci -= step.di;
    cj -= step.dj;
  }

  rawPairs.reverse();
  const pairs: AlignedParagraphPair[] = rawPairs.map((p, idx) => ({
    index: idx + 1,
    ...p,
  }));

  return {
    pairs,
    totalCost: Number((dp[m][n] >= INF ? 0 : dp[m][n]).toFixed(3)),
    driftCount: pairs.filter((p) => p.driftWarning).length,
    sourceCount: m,
    targetCount: n,
  };
}

/**
 * Exports aligned parallel paragraphs to standard TMX 1.4b XML.
 */
export function exportAlignedPairsToTmx(
  result: ParallelAlignmentResult,
  options?: { srcLang?: string; tgtLang?: string; creationTool?: string },
): string {
  const srcLang = options?.srcLang ?? 'zh-CN';
  const tgtLang = options?.tgtLang ?? 'en-US';
  const tool = options?.creationTool ?? 'NoWave-ParallelAligner';

  const units = result.pairs
    .filter((p) => p.sourceParagraphs.length > 0 && p.targetParagraphs.length > 0)
    .map(
      (p) =>
        `    <tu tuid="tu-${p.index}">\n` +
        `      <tuv xml:lang="${escapeXml(srcLang)}"><seg>${escapeXml(p.sourceParagraphs.join('\n'))}</seg></tuv>\n` +
        `      <tuv xml:lang="${escapeXml(tgtLang)}"><seg>${escapeXml(p.targetParagraphs.join('\n'))}</seg></tuv>\n` +
        `    </tu>`,
    )
    .join('\n');

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<tmx version="1.4">',
    `  <header creationtool="${escapeXml(tool)}" creationtoolversion="1.0" datatype="PlainText" segtype="paragraph" adminlang="en" srclang="${escapeXml(srcLang)}" o-tmf="NoWave"/>`,
    '  <body>',
    units,
    '  </body>',
    '</tmx>',
    '',
  ].join('\n');
}
