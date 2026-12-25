/**
 * EPUB 3.3 OCF Binary & Structural Conformance Validator.
 *
 * Inspects a generated or uploaded `.epub` archive (Uint8Array) using the
 * zero-dependency ZIP reader and verifies:
 * 1. OCF 3.3 `mimetype` entry is first, uncompressed (method 0), exact ASCII
 *    `application/epub+zip` with no trailing newline.
 * 2. `META-INF/container.xml` exists and points to a valid OPF package path.
 * 3. OPF package contains required Dublin Core metadata (`dc:identifier`,
 *    `dc:title`, `dc:language`, `dcterms:modified`).
 * 4. Every manifest `href` resolves to an entry present in the ZIP archive.
 * 5. Every spine `itemref` references a declared manifest `id`.
 * 6. A Navigation Document (`properties="nav"`) exists with `epub:type="toc"`.
 * 7. Security hygiene: no `<script>` elements or `javascript:` URLs in XHTML.
 */

import { parseZipStoreArchive, type ParsedZipEntry } from './zip-store.ts';

export type EpubDiagnosticSeverity = 'error' | 'warning';

export interface EpubValidationIssue {
  code: string;
  severity: EpubDiagnosticSeverity;
  path?: string;
  message: string;
}

export interface EpubValidationReport {
  valid: boolean;
  entryCount: number;
  rootfilePath: string | null;
  manifestItemCount: number;
  spineItemCount: number;
  hasNavDocument: boolean;
  issues: EpubValidationIssue[];
}

function resolveRelativePath(baseFile: string, relativeHref: string): string {
  const cleanHref = relativeHref.split('#')[0].split('?')[0];
  const baseParts = baseFile.split('/').slice(0, -1);
  const relParts = cleanHref.split('/');
  const stack = [...baseParts];
  for (const part of relParts) {
    if (!part || part === '.') continue;
    if (part === '..') stack.pop();
    else stack.push(part);
  }
  return stack.join('/');
}

function extractAttr(tag: string, attrName: string): string | null {
  const re = new RegExp(`\\b${attrName}\\s*=\\s*"([^"]*)"`, 'i');
  const m = re.exec(tag);
  return m ? m[1] : null;
}

export function validateEpubArchive(bytes: Uint8Array): EpubValidationReport {
  const issues: EpubValidationIssue[] = [];
  let entries: ParsedZipEntry[];

  try {
    entries = parseZipStoreArchive(bytes);
  } catch (err) {
    return {
      valid: false,
      entryCount: 0,
      rootfilePath: null,
      manifestItemCount: 0,
      spineItemCount: 0,
      hasNavDocument: false,
      issues: [
        {
          code: 'ZIP_PARSE_ERROR',
          severity: 'error',
          message: err instanceof Error ? err.message : 'Failed to parse ZIP archive.',
        },
      ],
    };
  }

  const decoder = new TextDecoder('utf-8');
  const entryMap = new Map<string, Uint8Array>();
  for (const entry of entries) {
    entryMap.set(entry.path, entry.data);
  }

  // 1. OCF mimetype check
  if (entries.length === 0 || entries[0].path !== 'mimetype') {
    issues.push({
      code: 'OCF_MIMETYPE_NOT_FIRST',
      severity: 'error',
      path: 'mimetype',
      message: 'First ZIP entry must be "mimetype".',
    });
  } else {
    if (entries[0].compressionMethod !== 0) {
      issues.push({
        code: 'OCF_MIMETYPE_COMPRESSED',
        severity: 'error',
        path: 'mimetype',
        message: '"mimetype" entry must be stored uncompressed (method 0).',
      });
    }
    const mimeText = decoder.decode(entries[0].data);
    if (mimeText !== 'application/epub+zip') {
      issues.push({
        code: 'OCF_MIMETYPE_INVALID_CONTENT',
        severity: 'error',
        path: 'mimetype',
        message: `Expected exact "application/epub+zip", got ${JSON.stringify(mimeText)}.`,
      });
    }
  }

  // 2. META-INF/container.xml
  const containerBytes = entryMap.get('META-INF/container.xml');
  if (!containerBytes) {
    issues.push({
      code: 'OCF_MISSING_CONTAINER',
      severity: 'error',
      path: 'META-INF/container.xml',
      message: 'Missing META-INF/container.xml.',
    });
    return {
      valid: false,
      entryCount: entries.length,
      rootfilePath: null,
      manifestItemCount: 0,
      spineItemCount: 0,
      hasNavDocument: false,
      issues,
    };
  }

  const containerXml = decoder.decode(containerBytes);
  const rootfileMatch = /<rootfile\b[^>]*>/i.exec(containerXml);
  const rootfilePath = rootfileMatch ? extractAttr(rootfileMatch[0], 'full-path') : null;
  if (!rootfilePath || !entryMap.has(rootfilePath)) {
    issues.push({
      code: 'OPF_ROOTFILE_MISSING',
      severity: 'error',
      path: rootfilePath ?? 'META-INF/container.xml',
      message: 'OPF rootfile declared in container.xml was not found in archive.',
    });
    return {
      valid: false,
      entryCount: entries.length,
      rootfilePath,
      manifestItemCount: 0,
      spineItemCount: 0,
      hasNavDocument: false,
      issues,
    };
  }

  // 3. OPF metadata & manifest/spine checks
  const opfXml = decoder.decode(entryMap.get(rootfilePath)!);
  if (!/<dc:identifier\b[^>]*>[^<]+<\/dc:identifier>/i.test(opfXml)) {
    issues.push({ code: 'OPF_MISSING_IDENTIFIER', severity: 'error', path: rootfilePath, message: 'Missing dc:identifier.' });
  }
  if (!/<dc:title\b[^>]*>[^<]+<\/dc:title>/i.test(opfXml)) {
    issues.push({ code: 'OPF_MISSING_TITLE', severity: 'error', path: rootfilePath, message: 'Missing dc:title.' });
  }
  if (!/<dc:language\b[^>]*>[^<]+<\/dc:language>/i.test(opfXml)) {
    issues.push({ code: 'OPF_MISSING_LANGUAGE', severity: 'error', path: rootfilePath, message: 'Missing dc:language.' });
  }
  if (!/property="dcterms:modified"/i.test(opfXml)) {
    issues.push({ code: 'OPF_MISSING_MODIFIED', severity: 'warning', path: rootfilePath, message: 'Missing dcterms:modified timestamp.' });
  }

  const manifestItems = new Map<string, { href: string; properties: string }>();
  const itemRe = /<item\b[^>]*>/gi;
  let itemMatch: RegExpExecArray | null;
  let navResolvedPath: string | null = null;

  while ((itemMatch = itemRe.exec(opfXml)) !== null) {
    const tag = itemMatch[0];
    const id = extractAttr(tag, 'id');
    const href = extractAttr(tag, 'href');
    const properties = extractAttr(tag, 'properties') ?? '';
    if (!id || !href) {
      issues.push({ code: 'OPF_MALFORMED_ITEM', severity: 'error', path: rootfilePath, message: 'Manifest <item> missing id or href.' });
      continue;
    }
    const resolved = resolveRelativePath(rootfilePath, href);
    manifestItems.set(id, { href: resolved, properties });
    if (!entryMap.has(resolved)) {
      issues.push({
        code: 'MANIFEST_FILE_MISSING',
        severity: 'error',
        path: resolved,
        message: `Manifest item "${id}" points to missing archive file "${resolved}".`,
      });
    }
    if (properties.split(/\s+/).includes('nav')) {
      navResolvedPath = resolved;
    }
  }

  // Spine checks
  const spineRe = /<itemref\b[^>]*>/gi;
  let spineMatch: RegExpExecArray | null;
  let spineItemCount = 0;
  while ((spineMatch = spineRe.exec(opfXml)) !== null) {
    spineItemCount += 1;
    const idref = extractAttr(spineMatch[0], 'idref');
    if (!idref || !manifestItems.has(idref)) {
      issues.push({
        code: 'SPINE_DANGLING_IDREF',
        severity: 'error',
        path: rootfilePath,
        message: `Spine <itemref> references unknown manifest id "${idref ?? ''}".`,
      });
    }
  }

  if (spineItemCount === 0) {
    issues.push({
      code: 'SPINE_EMPTY',
      severity: 'error',
      path: rootfilePath,
      message: 'OPF <spine> contains zero reading-order items.',
    });
  }

  // 6. Nav document verification
  let hasNavDocument = false;
  if (!navResolvedPath || !entryMap.has(navResolvedPath)) {
    issues.push({
      code: 'NAV_DOCUMENT_MISSING',
      severity: 'error',
      path: rootfilePath,
      message: 'EPUB 3 requires a manifest item with properties="nav".',
    });
  } else {
    const navXml = decoder.decode(entryMap.get(navResolvedPath)!);
    if (/epub:type\s*=\s*"toc"/i.test(navXml)) {
      hasNavDocument = true;
    } else {
      issues.push({
        code: 'NAV_TOC_LANDMARK_MISSING',
        severity: 'error',
        path: navResolvedPath,
        message: 'Navigation document must include a <nav epub:type="toc"> element.',
      });
    }
  }

  // 7. Security hygiene across XHTML documents
  for (const [name, data] of entryMap.entries()) {
    if (!name.endsWith('.xhtml') && !name.endsWith('.html')) continue;
    const content = decoder.decode(data);
    if (/<script\b/i.test(content)) {
      issues.push({
        code: 'XHTML_DISALLOWED_SCRIPT',
        severity: 'error',
        path: name,
        message: 'Active <script> tags are disallowed in No Wave archival EPUBs.',
      });
    }
    if (/href\s*=\s*"\s*javascript:/i.test(content)) {
      issues.push({
        code: 'XHTML_UNSAFE_JAVASCRIPT_HREF',
        severity: 'error',
        path: name,
        message: 'Unsafe javascript: link detected in XHTML content.',
      });
    }
  }

  return {
    valid: !issues.some((i) => i.severity === 'error'),
    entryCount: entries.length,
    rootfilePath,
    manifestItemCount: manifestItems.size,
    spineItemCount,
    hasNavDocument,
    issues,
  };
}
