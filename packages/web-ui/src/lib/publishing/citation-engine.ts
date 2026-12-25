/**
 * Academic & Literary Citation Engine.
 *
 * Formats works and anthology articles into:
 * - Chicago 17th Edition (Bibliography & Notes)
 * - MLA 9th Edition
 * - GB/T 7714-2015 (Chinese National Standard for Bibliographic References)
 * - BibTeX (.bib)
 * - RIS (.ris)
 * - CSL-JSON (Citation Style Language JSON for Zotero / Pandoc / Juris-M)
 */

export type CitationStyle = 'chicago' | 'mla' | 'gbt7714' | 'bibtex' | 'ris' | 'csl-json';

export interface CitationContributor {
  familyName: string;
  givenName?: string;
  displayName?: string; // Preferred for CJK names (e.g. "林晚照")
  role: 'author' | 'translator' | 'editor';
}

export interface CitableWork {
  id: string;
  title: string;
  subtitle?: string;
  containerTitle: string; // Journal or anthology title
  contributors: CitationContributor[];
  publishedDate: string; // YYYY-MM-DD or YYYY
  volume?: string;
  issue?: string;
  pages?: string;
  publisher?: string;
  place?: string;
  doi?: string;
  isbn?: string;
  issn?: string;
  url?: string;
  accessedDate?: string;
  language: 'zh-CN' | 'zh-TW' | 'en';
}

function isCjkName(person: CitationContributor): boolean {
  const sample = person.displayName ?? `${person.familyName}${person.givenName ?? ''}`;
  return /[\u4e00-\u9fff]/.test(sample);
}

function formatNameNatural(person: CitationContributor): string {
  if (person.displayName) return person.displayName;
  if (isCjkName(person)) return `${person.familyName}${person.givenName ?? ''}`;
  return person.givenName ? `${person.givenName} ${person.familyName}` : person.familyName;
}

function formatNameInverted(person: CitationContributor): string {
  if (isCjkName(person)) return person.displayName ?? `${person.familyName}${person.givenName ?? ''}`;
  return person.givenName ? `${person.familyName}, ${person.givenName}` : person.familyName;
}

function extractYear(iso: string): string {
  const m = /(\d{4})/.exec(iso);
  return m ? m[1] : 'n.d.';
}

function fullTitle(work: CitableWork): string {
  return work.subtitle ? `${work.title}: ${work.subtitle}` : work.title;
}

function escapeBibTeX(value: string): string {
  return value.replace(/[\\{}%&]/g, (ch) => {
    switch (ch) {
      case '\\':
        return '\\textbackslash{}';
      case '{':
      case '}':
        return '';
      case '%':
        return '\\%';
      case '&':
        return '\\&';
      default:
        return ch;
    }
  });
}

function buildCitationKey(work: CitableWork): string {
  const firstAuthor = work.contributors.find((c) => c.role === 'author') ?? work.contributors[0];
  const rawFamily = (firstAuthor?.familyName ?? work.id)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]/g, '')
    .toLowerCase();
  const year = extractYear(work.publishedDate);
  const slugWord = work.id.replace(/[^A-Za-z0-9]/g, '').toLowerCase().slice(0, 12);
  return `${rawFamily || 'nowave'}${year}${slugWord || 'work'}`;
}

export function formatChicagoCitation(work: CitableWork): string {
  const authors = work.contributors.filter((c) => c.role === 'author');
  const translators = work.contributors.filter((c) => c.role === 'translator');

  const authorText =
    authors.length === 0
      ? ''
      : authors.length === 1
        ? formatNameInverted(authors[0])
        : `${formatNameInverted(authors[0])}, and ${authors.slice(1).map(formatNameNatural).join(', ')}`;

  const year = extractYear(work.publishedDate);
  const volIssue = [work.volume, work.issue ? `no. ${work.issue}` : ''].filter(Boolean).join(', ');
  const transPart =
    translators.length > 0 ? ` Translated by ${translators.map(formatNameNatural).join(', ')}.` : '';
  const pagesPart = work.pages ? `: ${work.pages}` : '';
  const locator = work.doi ? ` https://doi.org/${work.doi}.` : work.url ? ` ${work.url}.` : '.';

  const parts = [
    authorText ? `${authorText}.` : '',
    `"${fullTitle(work)}."`,
    `${work.containerTitle}${volIssue ? ` ${volIssue}` : ''} (${year})${pagesPart}.${transPart}${locator}`,
  ].filter(Boolean);

  return parts.join(' ').replace(/\.\./g, '.');
}

export function formatMlaCitation(work: CitableWork): string {
  const authors = work.contributors.filter((c) => c.role === 'author');
  const translators = work.contributors.filter((c) => c.role === 'translator');

  const authorText =
    authors.length === 0
      ? ''
      : authors.length === 1
        ? `${formatNameInverted(authors[0])}.`
        : authors.length === 2
          ? `${formatNameInverted(authors[0])}, and ${formatNameNatural(authors[1])}.`
          : `${formatNameInverted(authors[0])}, et al.`;

  const details: string[] = [work.containerTitle];
  if (translators.length > 0) details.push(`translated by ${translators.map(formatNameNatural).join(', ')}`);
  if (work.volume) details.push(`vol. ${work.volume}`);
  if (work.issue) details.push(`no. ${work.issue}`);
  details.push(extractYear(work.publishedDate));
  if (work.pages) details.push(`pp. ${work.pages}`);
  if (work.doi) details.push(`https://doi.org/${work.doi}`);
  else if (work.url) details.push(work.url);

  return [authorText, `"${fullTitle(work)}."`, `${details.join(', ')}.`].filter(Boolean).join(' ');
}

/**
 * Formats a reference strictly per GB/T 7714-2015 (Information and documentation
 * — Rules for bibliographic references and citations to information resources).
 */
export function formatGbt7714Citation(work: CitableWork): string {
  const authors = work.contributors.filter((c) => c.role === 'author');
  const translators = work.contributors.filter((c) => c.role === 'translator');

  const authorList =
    authors.length <= 3
      ? authors.map(formatNameNatural).join(', ')
      : `${authors.slice(0, 3).map(formatNameNatural).join(', ')}, ${work.language === 'en' ? 'et al' : '等'}`;

  const docType = work.url ? '[J/OL]' : '[J]';
  const year = extractYear(work.publishedDate);
  const volPart = work.volume ? `, ${work.volume}` : '';
  const issuePart = work.issue ? `(${work.issue})` : '';
  const pagePart = work.pages ? `: ${work.pages}` : '';
  const transPart =
    translators.length > 0
      ? `. ${translators.map(formatNameNatural).join(', ')}, ${work.language === 'en' ? 'trans' : '译'}`
      : '';
  const accessed = work.accessedDate ? `[${work.accessedDate}]` : '';
  const tail = work.doi ? `. DOI:${work.doi}.` : work.url ? `. ${work.url}.` : '.';

  return `${authorList}. ${fullTitle(work)}${docType}${transPart}. ${work.containerTitle}, ${year}${volPart}${issuePart}${pagePart}${accessed}${tail}`;
}

export function formatBibTeXCitation(work: CitableWork): string {
  const key = buildCitationKey(work);
  const authors = work.contributors
    .filter((c) => c.role === 'author')
    .map(formatNameInverted)
    .join(' and ');
  const fields: Array<[string, string | undefined]> = [
    ['author', authors || undefined],
    ['title', fullTitle(work)],
    ['journal', work.containerTitle],
    ['year', extractYear(work.publishedDate)],
    ['volume', work.volume],
    ['number', work.issue],
    ['pages', work.pages],
    ['publisher', work.publisher],
    ['doi', work.doi],
    ['issn', work.issn],
    ['isbn', work.isbn],
    ['url', work.url],
  ];

  const body = fields
    .filter(([, val]) => Boolean(val))
    .map(([k, val]) => `  ${k} = {${escapeBibTeX(val!)}}`)
    .join(',\n');

  return `@article{${key},\n${body}\n}`;
}

export function formatRisCitation(work: CitableWork): string {
  const lines: string[] = ['TY  - JOUR'];
  for (const c of work.contributors) {
    if (c.role === 'author') lines.push(`AU  - ${formatNameInverted(c)}`);
    else if (c.role === 'editor') lines.push(`ED  - ${formatNameInverted(c)}`);
  }
  lines.push(`TI  - ${fullTitle(work)}`);
  lines.push(`JO  - ${work.containerTitle}`);
  lines.push(`PY  - ${extractYear(work.publishedDate)}`);
  if (work.volume) lines.push(`VL  - ${work.volume}`);
  if (work.issue) lines.push(`IS  - ${work.issue}`);
  if (work.pages) {
    const [sp, ep] = work.pages.split(/[-–]/);
    if (sp) lines.push(`SP  - ${sp.trim()}`);
    if (ep) lines.push(`EP  - ${ep.trim()}`);
  }
  if (work.publisher) lines.push(`PB  - ${work.publisher}`);
  if (work.doi) lines.push(`DO  - ${work.doi}`);
  if (work.issn) lines.push(`SN  - ${work.issn}`);
  if (work.url) lines.push(`UR  - ${work.url}`);
  lines.push('ER  -');
  return `${lines.join('\r\n')}\r\n`;
}

export function buildCslJsonItem(work: CitableWork): Record<string, unknown> {
  const yearNum = Number.parseInt(extractYear(work.publishedDate), 10);
  const mapPeople = (role: CitationContributor['role']) =>
    work.contributors
      .filter((c) => c.role === role)
      .map((c) =>
        isCjkName(c)
          ? { literal: formatNameNatural(c) }
          : { family: c.familyName, given: c.givenName ?? '' },
      );

  const item: Record<string, unknown> = {
    id: buildCitationKey(work),
    type: 'article-journal',
    title: fullTitle(work),
    'container-title': work.containerTitle,
    language: work.language,
    author: mapPeople('author'),
  };

  const translators = mapPeople('translator');
  if (translators.length > 0) item.translator = translators;
  if (Number.isInteger(yearNum)) item.issued = { 'date-parts': [[yearNum]] };
  if (work.volume) item.volume = work.volume;
  if (work.issue) item.issue = work.issue;
  if (work.pages) item.page = work.pages;
  if (work.publisher) item.publisher = work.publisher;
  if (work.doi) item.DOI = work.doi;
  if (work.issn) item.ISSN = work.issn;
  if (work.isbn) item.ISBN = work.isbn;
  if (work.url) item.URL = work.url;
  return item;
}

export function formatCitation(work: CitableWork, style: CitationStyle): string {
  switch (style) {
    case 'chicago':
      return formatChicagoCitation(work);
    case 'mla':
      return formatMlaCitation(work);
    case 'gbt7714':
      return formatGbt7714Citation(work);
    case 'bibtex':
      return formatBibTeXCitation(work);
    case 'ris':
      return formatRisCitation(work);
    case 'csl-json':
      return JSON.stringify(buildCslJsonItem(work), null, 2);
  }
}

export function formatBibliography(works: CitableWork[], style: CitationStyle): string {
  const sorted = [...works].sort((a, b) => {
    const aAuth = a.contributors[0]?.familyName ?? a.title;
    const bAuth = b.contributors[0]?.familyName ?? b.title;
    return aAuth.localeCompare(bAuth) || a.publishedDate.localeCompare(b.publishedDate);
  });

  if (style === 'csl-json') {
    return JSON.stringify(sorted.map(buildCslJsonItem), null, 2);
  }
  return sorted.map((w) => formatCitation(w, style)).join('\n\n');
}
