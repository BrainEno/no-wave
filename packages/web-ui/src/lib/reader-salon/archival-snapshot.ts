/**
 * Offline-First Literary Archival Snapshot & Annotation Backup Merger.
 *
 * Provides readers with true long-term ownership of their library and highlights:
 * - Deterministic FNV-1a 64-bit content fingerprint for archival verification
 * - Self-contained, print-ready offline HTML reader snapshot with zero external scripts
 * - Last-Write-Wins (LWW) reader annotation backup merger with explicit conflict records
 */

export interface ReaderHighlightRecord {
  id: string;
  workSlug: string;
  quote: string;
  note: string;
  color: 'amber' | 'vermilion' | 'ink';
  updatedAtIso: string;
  deleted?: boolean;
}

export interface ArchivalWorkSnapshot {
  slug: string;
  title: string;
  authorName: string;
  publishedAtIso: string;
  language: 'zh-CN' | 'en';
  canonicalUrl: string;
  paragraphs: string[];
  highlights: ReaderHighlightRecord[];
}

export interface AnnotationMergeConflict {
  id: string;
  localUpdatedAt: string;
  remoteUpdatedAt: string;
  winner: 'local' | 'remote';
}

export interface AnnotationMergeResult {
  merged: ReaderHighlightRecord[];
  addedFromRemote: number;
  updatedFromRemote: number;
  conflicts: AnnotationMergeConflict[];
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Deterministic 64-bit FNV-1a hex digest (browser & Node compatible, zero deps).
 */
export function computeArchivalDigestHex(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, '0');
}

/**
 * Builds a self-contained, script-free archival HTML snapshot of a literary work
 * and the reader's personal margin highlights.
 */
export function buildOfflineArchivalHtml(work: ArchivalWorkSnapshot): {
  html: string;
  contentDigest: string;
} {
  const canonicalText = `${work.title}\n${work.authorName}\n${work.paragraphs.join('\n\n')}`;
  const contentDigest = computeArchivalDigestHex(canonicalText);

  const paragraphsHtml = work.paragraphs
    .map((p) => `      <p>${escapeHtml(p)}</p>`)
    .join('\n');

  const activeHighlights = work.highlights.filter((h) => !h.deleted);
  const highlightsHtml =
    activeHighlights.length > 0
      ? [
          '    <section class="archive-notes">',
          `      <h2>${work.language === 'zh-CN' ? '读者批注摘录' : 'Reader Margin Notes'}</h2>`,
          '      <ol>',
          ...activeHighlights.map(
            (h) =>
              `        <li><blockquote>${escapeHtml(h.quote)}</blockquote>${h.note ? `<p>${escapeHtml(h.note)}</p>` : ''}</li>`,
          ),
          '      </ol>',
          '    </section>',
        ].join('\n')
      : '';

  const html = [
    '<!DOCTYPE html>',
    `<html lang="${work.language}">`,
    '<head>',
    '  <meta charset="utf-8" />',
    `  <meta name="nowave:digest" content="fnv1a64:${contentDigest}" />`,
    `  <title>${escapeHtml(work.title)} — ${escapeHtml(work.authorName)}</title>`,
    '  <style>',
    '    body { margin: 0 auto; max-width: 42rem; padding: 3rem 1.5rem; background: #f8f5ef; color: #141414; font-family: Georgia, "Noto Serif SC", serif; line-height: 1.85; }',
    '    header { border-bottom: 1px solid #d5cfc5; padding-bottom: 1.25rem; margin-bottom: 2rem; }',
    '    h1 { font-size: 2rem; line-height: 1.25; margin: 0 0 0.5rem 0; }',
    '    .meta { font-size: 0.9rem; color: #5f5a52; }',
    '    p { margin: 0 0 1.2rem 0; text-align: justify; }',
    '    .archive-notes { margin-top: 3rem; padding-top: 1.5rem; border-top: 1px solid #d5cfc5; }',
    '    blockquote { margin: 0 0 0.5rem 0; padding-left: 1rem; border-left: 2px solid #b83227; color: #3a3733; }',
    '    footer { margin-top: 3rem; font-size: 0.8rem; color: #6f6a61; border-top: 1px solid #d5cfc5; padding-top: 1rem; }',
    '  </style>',
    '</head>',
    '<body>',
    '  <article>',
    '    <header>',
    `      <h1>${escapeHtml(work.title)}</h1>`,
    `      <div class="meta">${escapeHtml(work.authorName)} · ${escapeHtml(work.publishedAtIso.slice(0, 10))}</div>`,
    '    </header>',
    '    <main>',
    paragraphsHtml,
    '    </main>',
    highlightsHtml,
    '    <footer>',
    `      <span>Archive digest: fnv1a64:${contentDigest}</span> · <span>Source: ${escapeHtml(work.canonicalUrl)}</span>`,
    '    </footer>',
    '  </article>',
    '</body>',
    '</html>',
    '',
  ]
    .filter(Boolean)
    .join('\n');

  return { html, contentDigest };
}

/**
 * Merges two sets of reader highlight backups using deterministic LWW timestamps.
 */
export function mergeReaderHighlightBackups(
  local: ReaderHighlightRecord[],
  remote: ReaderHighlightRecord[],
): AnnotationMergeResult {
  const map = new Map<string, ReaderHighlightRecord>();
  for (const item of local) {
    map.set(item.id, item);
  }

  let addedFromRemote = 0;
  let updatedFromRemote = 0;
  const conflicts: AnnotationMergeConflict[] = [];

  for (const rem of remote) {
    const existing = map.get(rem.id);
    if (!existing) {
      map.set(rem.id, rem);
      addedFromRemote += 1;
      continue;
    }

    const sameContent =
      existing.note === rem.note &&
      existing.quote === rem.quote &&
      existing.color === rem.color &&
      Boolean(existing.deleted) === Boolean(rem.deleted);
    if (sameContent) continue;

    const localMs = Date.parse(existing.updatedAtIso);
    const remoteMs = Date.parse(rem.updatedAtIso);
    const remoteWins =
      (Number.isFinite(remoteMs) && !Number.isFinite(localMs)) ||
      (Number.isFinite(remoteMs) && Number.isFinite(localMs) && remoteMs > localMs);

    conflicts.push({
      id: rem.id,
      localUpdatedAt: existing.updatedAtIso,
      remoteUpdatedAt: rem.updatedAtIso,
      winner: remoteWins ? 'remote' : 'local',
    });

    if (remoteWins) {
      map.set(rem.id, rem);
      updatedFromRemote += 1;
    }
  }

  const merged = Array.from(map.values()).sort((a, b) => a.updatedAtIso.localeCompare(b.updatedAtIso));
  return { merged, addedFromRemote, updatedFromRemote, conflicts };
}
