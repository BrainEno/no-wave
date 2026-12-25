/**
 * Bilingual Literary Glossary & Footnote Cross-Reference Engine.
 *
 * Supports literary translation teams and long-form essay editors:
 * 1. Canonical glossary management (source term, preferred target term,
 *    aliases, forbidden translations, domain notes)
 * 2. Automated manuscript glossary consistency auditing (detects forbidden
 *    translations and missing canonical translations in bilingual pairs)
 * 3. Markdown footnote parser, cross-reference integrity checker (orphaned
 *    refs, unused definitions, duplicates), and sequential renumbering
 */

export interface GlossaryEntry {
  id: string;
  zhTerm: string;
  enTerm: string;
  aliases?: string[];
  forbiddenTranslations?: string[];
  category: 'proper_noun' | 'literary_concept' | 'historical' | 'place' | 'stylistic';
  note?: string;
}

export interface GlossaryViolation {
  entryId: string;
  kind: 'forbidden_translation' | 'missing_target_term';
  matchedText: string;
  expectedTerm: string;
  offset: number;
  message: string;
}

export interface FootnoteReference {
  id: string;
  offset: number;
  occurrenceIndex: number;
}

export interface FootnoteDefinition {
  id: string;
  body: string;
  lineNumber: number;
}

export interface FootnoteAuditReport {
  valid: boolean;
  references: FootnoteReference[];
  definitions: FootnoteDefinition[];
  missingDefinitions: string[];
  unusedDefinitions: string[];
  duplicateDefinitions: string[];
}

export function auditManuscriptGlossary(
  sourceZh: string,
  targetEn: string,
  glossary: GlossaryEntry[],
): GlossaryViolation[] {
  const violations: GlossaryViolation[] = [];
  const lowerTarget = targetEn.toLowerCase();

  for (const entry of glossary) {
    // Check forbidden translations in target text
    for (const forbidden of entry.forbiddenTranslations ?? []) {
      const needle = forbidden.toLowerCase();
      if (!needle) continue;
      let pos = 0;
      while (pos < lowerTarget.length) {
        const found = lowerTarget.indexOf(needle, pos);
        if (found === -1) break;
        violations.push({
          entryId: entry.id,
          kind: 'forbidden_translation',
          matchedText: targetEn.slice(found, found + forbidden.length),
          expectedTerm: entry.enTerm,
          offset: found,
          message: `Forbidden rendering "${forbidden}" used for "${entry.zhTerm}"; prefer "${entry.enTerm}".`,
        });
        pos = found + Math.max(1, needle.length);
      }
    }

    // Check if source contains zhTerm but target omits enTerm and all allowed aliases
    if (entry.zhTerm && sourceZh.includes(entry.zhTerm)) {
      const accepted = [entry.enTerm, ...(entry.aliases ?? [])]
        .map((s) => s.toLowerCase())
        .filter(Boolean);
      const foundAny = accepted.some((term) => lowerTarget.includes(term));
      if (!foundAny) {
        violations.push({
          entryId: entry.id,
          kind: 'missing_target_term',
          matchedText: entry.zhTerm,
          expectedTerm: entry.enTerm,
          offset: sourceZh.indexOf(entry.zhTerm),
          message: `Source uses "${entry.zhTerm}" but translation omits canonical "${entry.enTerm}".`,
        });
      }
    }
  }

  return violations.sort((a, b) => a.offset - b.offset);
}

/**
 * Parses Markdown footnote references (`[^id]`) and definitions (`[^id]: body`)
 * and audits cross-reference integrity.
 */
export function auditMarkdownFootnotes(markdown: string): FootnoteAuditReport {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const definitions: FootnoteDefinition[] = [];
  const defCounts = new Map<string, number>();

  const bodyLines: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const defMatch = /^\[\^([A-Za-z0-9_-]+)\]:\s*(.*)$/.exec(line);
    if (defMatch) {
      const id = defMatch[1];
      definitions.push({
        id,
        body: defMatch[2].trim(),
        lineNumber: i + 1,
      });
      defCounts.set(id, (defCounts.get(id) ?? 0) + 1);
    } else {
      bodyLines.push(line);
    }
  }

  const bodyText = bodyLines.join('\n');
  const refRe = /\[\^([A-Za-z0-9_-]+)\](?!:)/g;
  const references: FootnoteReference[] = [];
  const refIds = new Set<string>();
  let match: RegExpExecArray | null;
  let occ = 0;

  while ((match = refRe.exec(bodyText)) !== null) {
    occ += 1;
    references.push({
      id: match[1],
      offset: match.index,
      occurrenceIndex: occ,
    });
    refIds.add(match[1]);
  }

  const defIds = new Set(definitions.map((d) => d.id));
  const missingDefinitions = Array.from(refIds).filter((id) => !defIds.has(id));
  const unusedDefinitions = Array.from(defIds).filter((id) => !refIds.has(id));
  const duplicateDefinitions = Array.from(defCounts.entries())
    .filter(([, count]) => count > 1)
    .map(([id]) => id);

  return {
    valid:
      missingDefinitions.length === 0 &&
      unusedDefinitions.length === 0 &&
      duplicateDefinitions.length === 0,
    references,
    definitions,
    missingDefinitions,
    unusedDefinitions,
    duplicateDefinitions,
  };
}

/**
 * Renumbers all referenced footnotes sequentially (`[^1]`, `[^2]`, ...) in
 * order of first appearance and places definitions cleanly at the bottom.
 */
export function renumberMarkdownFootnotes(markdown: string): {
  markdown: string;
  idMap: Record<string, string>;
} {
  const audit = auditMarkdownFootnotes(markdown);
  const idMap: Record<string, string> = {};
  let nextNum = 1;

  for (const ref of audit.references) {
    if (!idMap[ref.id]) {
      idMap[ref.id] = String(nextNum);
      nextNum += 1;
    }
  }

  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const defById = new Map<string, string>();
  const keptLines: string[] = [];

  for (const line of lines) {
    const defMatch = /^\[\^([A-Za-z0-9_-]+)\]:\s*(.*)$/.exec(line);
    if (defMatch) {
      if (!defById.has(defMatch[1])) {
        defById.set(defMatch[1], defMatch[2].trim());
      }
    } else {
      keptLines.push(line);
    }
  }

  const rewrittenBody = keptLines
    .join('\n')
    .trimEnd()
    .replace(/\[\^([A-Za-z0-9_-]+)\](?!:)/g, (_full, oldId: string) => {
      const mapped = idMap[oldId] ?? oldId;
      return `[^${mapped}]`;
    });

  const orderedNewDefs: string[] = [];
  const entries = Object.entries(idMap).sort((a, b) => Number(a[1]) - Number(b[1]));
  for (const [oldId, newId] of entries) {
    const body = defById.get(oldId);
    if (body !== undefined) {
      orderedNewDefs.push(`[^${newId}]: ${body}`);
    }
  }

  const finalMarkdown =
    orderedNewDefs.length > 0 ? `${rewrittenBody}\n\n${orderedNewDefs.join('\n')}\n` : `${rewrittenBody}\n`;

  return { markdown: finalMarkdown, idMap };
}
