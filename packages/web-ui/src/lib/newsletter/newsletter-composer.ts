/**
 * Literary Newsletter Digest Composer & Deliverability Pre-Flight Engine.
 *
 * Produces:
 * - Email-client-safe HTML digest (table-based layout, strict HTML escaping,
 *   URL allowlist blocking javascript:/data:/vbscript:)
 * - 72-character wrapped plain-text MIME fallback with numbered reference links
 * - RFC 8058 one-click List-Unsubscribe headers
 * - Pre-flight deliverability audit (Gmail 102KB clipping limit, subject/preheader
 *   length, unsubscribe link, alt text, link hygiene)
 */

export type NewsletterLocale = 'zh-CN' | 'en';

export interface NewsletterArticleItem {
  id: string;
  title: string;
  authorName: string;
  category: string;
  excerpt: string;
  url: string;
  readingMinutes: number;
  coverImageUrl?: string;
  coverImageAlt?: string;
}

export interface NewsletterDigestDraft {
  issueNumber: number;
  subject: string;
  preheader: string;
  locale: NewsletterLocale;
  publicationName: string;
  editorialIntro: string;
  editorName: string;
  sendDateIso: string;
  webViewUrl: string;
  unsubscribeUrl: string;
  unsubscribeMailto?: string;
  postalAddress: string;
  featured: NewsletterArticleItem[];
  briefNotes?: Array<{ heading: string; body: string; url?: string }>;
}

export interface RenderedNewsletterBundle {
  subject: string;
  preheader: string;
  headers: Record<string, string>;
  html: string;
  plainText: string;
  htmlByteLength: number;
  plainTextByteLength: number;
  preflight: NewsletterPreflightReport;
}

export type PreflightSeverity = 'error' | 'warning' | 'info';

export interface PreflightFinding {
  code: string;
  severity: PreflightSeverity;
  message: string;
}

export interface NewsletterPreflightReport {
  readyToSend: boolean;
  score: number;
  htmlSizeKb: number;
  gmailClipRisk: boolean;
  findings: PreflightFinding[];
}

const GMAIL_CLIP_BYTES = 102 * 1024;

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Validates and normalizes URLs for email links/images.
 * Rejects javascript:, data:, vbscript:, file:, and malformed URLs.
 */
export function sanitizeEmailUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'mailto:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Wraps plain-text paragraphs to maxWidth columns while preserving intentional
 * line breaks and avoiding mid-word breaks in Latin text.
 */
export function wrapPlainText(text: string, maxWidth = 72): string {
  const paragraphs = text.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];

  for (const para of paragraphs) {
    if (para.length <= maxWidth) {
      out.push(para);
      continue;
    }
    let remaining = para;
    while (remaining.length > maxWidth) {
      let splitAt = remaining.lastIndexOf(' ', maxWidth);
      if (splitAt <= Math.floor(maxWidth * 0.4)) {
        splitAt = maxWidth;
      }
      out.push(remaining.slice(0, splitAt).trimEnd());
      remaining = remaining.slice(splitAt).trimStart();
    }
    if (remaining.length > 0) {
      out.push(remaining);
    }
  }

  return out.join('\n');
}

/**
 * Builds RFC 8058 compliant List-Unsubscribe headers.
 */
export function buildNewsletterHeaders(draft: NewsletterDigestDraft): Record<string, string> {
  const headers: Record<string, string> = {
    'X-NoWave-Issue': String(draft.issueNumber),
    'Auto-Submitted': 'auto-generated',
    Precedence: 'bulk',
  };

  const unsubTargets: string[] = [];
  const safeMailto = sanitizeEmailUrl(draft.unsubscribeMailto);
  if (safeMailto && safeMailto.startsWith('mailto:')) {
    unsubTargets.push(`<${safeMailto}>`);
  }
  const safeUnsubUrl = sanitizeEmailUrl(draft.unsubscribeUrl);
  if (safeUnsubUrl && (safeUnsubUrl.startsWith('https://') || safeUnsubUrl.startsWith('http://'))) {
    unsubTargets.push(`<${safeUnsubUrl}>`);
    headers['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click';
  }
  if (unsubTargets.length > 0) {
    headers['List-Unsubscribe'] = unsubTargets.join(', ');
  }

  return headers;
}

/**
 * Audits a newsletter draft and its rendered HTML before dispatch.
 */
export function auditNewsletterPreflight(
  draft: NewsletterDigestDraft,
  htmlByteLength: number,
): NewsletterPreflightReport {
  const findings: PreflightFinding[] = [];
  let score = 100;

  const subjectLen = draft.subject.trim().length;
  if (subjectLen === 0) {
    findings.push({ code: 'MISSING_SUBJECT', severity: 'error', message: 'Subject line is empty.' });
    score -= 30;
  } else if (subjectLen > 78) {
    findings.push({
      code: 'LONG_SUBJECT',
      severity: 'warning',
      message: `Subject line (${subjectLen} chars) may truncate on mobile clients (> 78 chars).`,
    });
    score -= 8;
  }

  if (draft.preheader.trim().length < 12) {
    findings.push({
      code: 'SHORT_PREHEADER',
      severity: 'warning',
      message: 'Preheader text is missing or too short (< 12 chars).',
    });
    score -= 6;
  }

  const safeUnsub = sanitizeEmailUrl(draft.unsubscribeUrl);
  if (!safeUnsub || (!safeUnsub.startsWith('https://') && !safeUnsub.startsWith('http://'))) {
    findings.push({
      code: 'INVALID_UNSUBSCRIBE_URL',
      severity: 'error',
      message: 'Valid https:// unsubscribe URL is required for RFC 8058 compliance.',
    });
    score -= 35;
  }

  if (draft.postalAddress.trim().length < 8) {
    findings.push({
      code: 'MISSING_POSTAL_ADDRESS',
      severity: 'warning',
      message: 'Physical mailing address is recommended for CAN-SPAM / international compliance.',
    });
    score -= 10;
  }

  if (draft.featured.length === 0) {
    findings.push({
      code: 'NO_FEATURED_WORKS',
      severity: 'error',
      message: 'Digest must include at least one featured work.',
    });
    score -= 25;
  }

  for (const item of draft.featured) {
    if (!sanitizeEmailUrl(item.url)) {
      findings.push({
        code: 'UNSAFE_ARTICLE_URL',
        severity: 'error',
        message: `Article "${item.title}" has an invalid or unsafe URL.`,
      });
      score -= 20;
    }
    if (item.coverImageUrl) {
      if (!sanitizeEmailUrl(item.coverImageUrl)) {
        findings.push({
          code: 'UNSAFE_IMAGE_URL',
          severity: 'error',
          message: `Cover image for "${item.title}" uses a disallowed protocol.`,
        });
        score -= 15;
      }
      if (!item.coverImageAlt || item.coverImageAlt.trim().length < 4) {
        findings.push({
          code: 'MISSING_IMAGE_ALT',
          severity: 'warning',
          message: `Cover image for "${item.title}" is missing descriptive alt text.`,
        });
        score -= 5;
      }
    }
  }

  const htmlSizeKb = Number((htmlByteLength / 1024).toFixed(2));
  const gmailClipRisk = htmlByteLength >= GMAIL_CLIP_BYTES;
  if (gmailClipRisk) {
    findings.push({
      code: 'GMAIL_CLIP_RISK',
      severity: 'warning',
      message: `Rendered HTML is ${htmlSizeKb} KB (exceeds Gmail 102 KB clipping threshold).`,
    });
    score -= 12;
  }

  // Flag excessive exclamation marks or all-caps spammy subject patterns
  if (/!{3,}/.test(draft.subject) || (subjectLen >= 10 && draft.subject === draft.subject.toUpperCase() && /[A-Z]{6,}/.test(draft.subject))) {
    findings.push({
      code: 'SPAMMY_SUBJECT_PATTERN',
      severity: 'warning',
      message: 'Subject contains all-caps or repeated exclamation marks that may hurt deliverability.',
    });
    score -= 10;
  }

  const hasError = findings.some((f) => f.severity === 'error');
  return {
    readyToSend: !hasError,
    score: Math.max(0, score),
    htmlSizeKb,
    gmailClipRisk,
    findings,
  };
}

/**
 * Renders a complete email-safe HTML + 72-col plain-text MIME bundle + preflight report.
 */
export function renderNewsletterDigest(draft: NewsletterDigestDraft): RenderedNewsletterBundle {
  const isZh = draft.locale === 'zh-CN';
  const readMoreLabel = isZh ? '阅读全文 →' : 'Read full piece →';
  const minutesLabel = isZh ? '分钟阅读' : 'min read';
  const webViewLabel = isZh ? '在浏览器中查看' : 'View in browser';
  const unsubLabel = isZh ? '一键退订' : 'Unsubscribe';
  const briefHeading = isZh ? '编辑部短讯' : 'Editorial Notes';
  const issueLabel = isZh ? `第 ${draft.issueNumber} 期` : `Issue #${draft.issueNumber}`;

  const safeWebUrl = sanitizeEmailUrl(draft.webViewUrl) ?? '#';
  const safeUnsubUrl = sanitizeEmailUrl(draft.unsubscribeUrl) ?? '#';

  const articleCardsHtml = draft.featured
    .map((item) => {
      const safeUrl = sanitizeEmailUrl(item.url) ?? '#';
      const safeImg = sanitizeEmailUrl(item.coverImageUrl);
      const imgBlock = safeImg
        ? `<tr><td style="padding:0 0 12px 0;"><img src="${escapeHtml(safeImg)}" alt="${escapeHtml(item.coverImageAlt ?? item.title)}" width="560" style="display:block;width:100%;max-width:560px;height:auto;border:0;" /></td></tr>`
        : '';

      return [
        '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 24px 0;border-bottom:1px solid #d9d4cc;padding-bottom:20px;">',
        imgBlock,
        `<tr><td style="font-family:Georgia,'Noto Serif SC',serif;font-size:12px;letter-spacing:0.08em;text-transform:uppercase;color:#6f6a61;padding-bottom:4px;">${escapeHtml(item.category)} · ${item.readingMinutes} ${minutesLabel}</td></tr>`,
        `<tr><td style="font-family:Georgia,'Noto Serif SC',serif;font-size:21px;line-height:1.35;color:#141414;padding-bottom:6px;"><a href="${escapeHtml(safeUrl)}" style="color:#141414;text-decoration:none;">${escapeHtml(item.title)}</a></td></tr>`,
        `<tr><td style="font-family:Georgia,'Noto Serif SC',serif;font-size:13px;color:#524e47;padding-bottom:10px;">${escapeHtml(item.authorName)}</td></tr>`,
        `<tr><td style="font-family:Georgia,'Noto Serif SC',serif;font-size:15px;line-height:1.7;color:#2b2926;padding-bottom:12px;">${escapeHtml(item.excerpt)}</td></tr>`,
        `<tr><td><a href="${escapeHtml(safeUrl)}" style="font-family:Arial,sans-serif;font-size:13px;color:#b83227;text-decoration:underline;">${readMoreLabel}</a></td></tr>`,
        '</table>',
      ].join('\n');
    })
    .join('\n');

  const briefNotesHtml =
    draft.briefNotes && draft.briefNotes.length > 0
      ? [
          `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:8px 0 24px 0;background:#f3efe8;padding:16px;">`,
          `<tr><td style="font-family:Georgia,'Noto Serif SC',serif;font-size:16px;font-weight:bold;color:#141414;padding-bottom:10px;">${briefHeading}</td></tr>`,
          ...draft.briefNotes.map((note) => {
            const safeNoteUrl = sanitizeEmailUrl(note.url);
            const headingHtml = safeNoteUrl
              ? `<a href="${escapeHtml(safeNoteUrl)}" style="color:#141414;text-decoration:underline;">${escapeHtml(note.heading)}</a>`
              : escapeHtml(note.heading);
            return `<tr><td style="font-family:Georgia,'Noto Serif SC',serif;font-size:14px;line-height:1.65;color:#2b2926;padding-bottom:10px;"><strong>${headingHtml}</strong> — ${escapeHtml(note.body)}</td></tr>`;
          }),
          '</table>',
        ].join('\n')
      : '';

  const html = [
    '<!DOCTYPE html>',
    `<html lang="${draft.locale}">`,
    '<head>',
    '<meta charset="utf-8" />',
    '<meta name="viewport" content="width=device-width,initial-scale=1" />',
    `<title>${escapeHtml(draft.subject)}</title>`,
    '</head>',
    '<body style="margin:0;padding:0;background-color:#f8f5ef;color:#141414;">',
    `<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(draft.preheader)}</div>`,
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#f8f5ef;padding:24px 12px;">',
    '<tr><td align="center">',
    '<table role="presentation" width="600" cellspacing="0" cellpadding="0" border="0" style="max-width:600px;width:100%;background-color:#ffffff;border:1px solid #d9d4cc;padding:28px;">',
    `<tr><td style="font-family:Arial,sans-serif;font-size:11px;letter-spacing:0.12em;text-transform:uppercase;color:#6f6a61;padding-bottom:6px;">${escapeHtml(draft.publicationName)} · ${issueLabel} · ${escapeHtml(draft.sendDateIso.slice(0, 10))}</td></tr>`,
    `<tr><td style="font-family:Georgia,'Noto Serif SC',serif;font-size:26px;line-height:1.3;color:#141414;padding-bottom:14px;border-bottom:2px solid #141414;">${escapeHtml(draft.subject)}</td></tr>`,
    `<tr><td style="font-family:Georgia,'Noto Serif SC',serif;font-size:15px;line-height:1.75;color:#2b2926;padding:18px 0 22px 0;">${escapeHtml(draft.editorialIntro)}<br /><span style="color:#6f6a61;font-size:13px;">— ${escapeHtml(draft.editorName)}</span></td></tr>`,
    `<tr><td>${articleCardsHtml}</td></tr>`,
    briefNotesHtml ? `<tr><td>${briefNotesHtml}</td></tr>` : '',
    `<tr><td style="font-family:Arial,sans-serif;font-size:12px;line-height:1.6;color:#6f6a61;border-top:1px solid #d9d4cc;padding-top:16px;">`,
    `${escapeHtml(draft.postalAddress)}<br />`,
    `<a href="${escapeHtml(safeWebUrl)}" style="color:#6f6a61;">${webViewLabel}</a> · <a href="${escapeHtml(safeUnsubUrl)}" style="color:#6f6a61;">${unsubLabel}</a>`,
    '</td></tr>',
    '</table>',
    '</td></tr>',
    '</table>',
    '</body>',
    '</html>',
  ]
    .filter(Boolean)
    .join('\n');

  // Build plain-text MIME fallback with numbered footnote URLs
  const refs: string[] = [];
  const registerRef = (url: string): number => {
    const idx = refs.indexOf(url);
    if (idx !== -1) return idx + 1;
    refs.push(url);
    return refs.length;
  };

  const textLines: string[] = [
    `${draft.publicationName} — ${issueLabel} (${draft.sendDateIso.slice(0, 10)})`,
    '='.repeat(56),
    draft.subject,
    '',
    draft.editorialIntro,
    `— ${draft.editorName}`,
    '',
    '-'.repeat(56),
  ];

  for (const item of draft.featured) {
    const safeUrl = sanitizeEmailUrl(item.url);
    const refTag = safeUrl ? ` [${registerRef(safeUrl)}]` : '';
    textLines.push(`${item.title}${refTag}`);
    textLines.push(`${item.authorName} · ${item.category} · ${item.readingMinutes} ${minutesLabel}`);
    textLines.push(item.excerpt);
    textLines.push('');
  }

  if (draft.briefNotes && draft.briefNotes.length > 0) {
    textLines.push(briefHeading);
    textLines.push('-'.repeat(28));
    for (const note of draft.briefNotes) {
      const safeNoteUrl = sanitizeEmailUrl(note.url);
      const refTag = safeNoteUrl ? ` [${registerRef(safeNoteUrl)}]` : '';
      textLines.push(`* ${note.heading}${refTag}: ${note.body}`);
    }
    textLines.push('');
  }

  const webRef = safeWebUrl !== '#' ? registerRef(safeWebUrl) : 0;
  const unsubRef = safeUnsubUrl !== '#' ? registerRef(safeUnsubUrl) : 0;
  textLines.push('-'.repeat(56));
  textLines.push(`${draft.postalAddress}`);
  textLines.push(`${webViewLabel}${webRef ? ` [${webRef}]` : ''} | ${unsubLabel}${unsubRef ? ` [${unsubRef}]` : ''}`);

  if (refs.length > 0) {
    textLines.push('');
    for (let i = 0; i < refs.length; i += 1) {
      textLines.push(`[${i + 1}] ${refs[i]}`);
    }
  }

  const plainText = wrapPlainText(textLines.join('\n'), 72);
  const encoder = new TextEncoder();
  const htmlByteLength = encoder.encode(html).length;
  const plainTextByteLength = encoder.encode(plainText).length;
  const headers = buildNewsletterHeaders(draft);
  const preflight = auditNewsletterPreflight(draft, htmlByteLength);

  return {
    subject: draft.subject,
    preheader: draft.preheader,
    headers,
    html,
    plainText,
    htmlByteLength,
    plainTextByteLength,
    preflight,
  };
}
