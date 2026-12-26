import { useEffect, useState } from 'react';
import { COLOPHON_COPY } from '@/lib/creator-desk-copy.ts';
import {
  licenseLabel,
  originalityLabel,
  type ArticleRightsDeclaration,
  type AuthorshipAttestation,
} from '@/lib/creator-rights.ts';
import type { Locale } from '@/lib/content.ts';

export interface ArticleRightsColophonProps {
  readonly slug: string;
  readonly authorName: string;
  readonly locale: Locale;
}

/**
 * Understated book-colophon originality & copyright card rendered at the end of
 * a published work whenever the author has saved a rights declaration.
 */
export function ArticleRightsColophon({
  slug,
  authorName,
  locale,
}: ArticleRightsColophonProps) {
  const [rights, setRights] = useState<ArticleRightsDeclaration | null>(null);
  const [attestation, setAttestation] = useState<AuthorshipAttestation | null>(null);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const response = await fetch(`/api/articles/${encodeURIComponent(slug)}/rights`, {
          headers: { accept: 'application/json' },
        });
        if (!active || !response.ok) return;
        const payload = (await response.json()) as {
          data?: {
            declared?: boolean;
            rights?: ArticleRightsDeclaration | null;
            latestAttestation?: AuthorshipAttestation | null;
          };
        };
        if (!active || !payload.data?.declared || !payload.data.rights) return;
        setRights(payload.data.rights);
        setAttestation(payload.data.latestAttestation ?? null);
      } catch {
        // Optional progressive enhancement; never disrupts reading.
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [slug]);

  useEffect(() => {
    if (!rights || rights.allowAiTraining) return;
    const existing = document.head.querySelector('meta[name="robots"][data-nw-rights="noai"]');
    if (existing) return;
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noai, noimageai';
    meta.setAttribute('data-nw-rights', 'noai');
    document.head.append(meta);
    return () => {
      meta.remove();
    };
  }, [rights]);

  if (!rights) return null;

  const isEn = locale === 'en';
  const origText = originalityLabel(rights.originalityKind, locale);
  const licText = licenseLabel(rights.licenseCode, locale);

  return (
    <section
      className="nw-rights-colophon"
      aria-label={isEn ? COLOPHON_COPY.ariaEn : COLOPHON_COPY.ariaZh}
    >
      <div className="nw-rights-colophon-head">
        <span className="nw-rights-colophon-badge">{origText}</span>
        <span className="nw-m">
          {isEn
            ? COLOPHON_COPY.copyrightEn(authorName, licText)
            : COLOPHON_COPY.copyrightZh(authorName, licText)}
        </span>
      </div>
      <p className="nw-m nw-rights-colophon-rules">
        {rights.allowReprint
          ? isEn
            ? COLOPHON_COPY.reprintAllowedEn
            : COLOPHON_COPY.reprintAllowedZh
          : isEn
            ? COLOPHON_COPY.reprintDeniedEn
            : COLOPHON_COPY.reprintDeniedZh}
        {!rights.allowAiTraining
          ? isEn
            ? COLOPHON_COPY.aiOptOutEn
            : COLOPHON_COPY.aiOptOutZh
          : ''}
      </p>
      {rights.firstPublishedNote ? (
        <p className="nw-m">{rights.firstPublishedNote}</p>
      ) : null}
      {rights.sourceAttribution ? (
        <p className="nw-m">{rights.sourceAttribution}</p>
      ) : null}
      {rights.rightsStatement ? (
        <p className="nw-m">{rights.rightsStatement}</p>
      ) : null}
      {attestation ? (
        <p className="nw-m nw-rights-colophon-proof">
          {isEn ? COLOPHON_COPY.certificateEn : COLOPHON_COPY.certificateZh}
          <code>{attestation.certificateCode}</code> · SHA-256{' '}
          <code>{attestation.contentSha256.slice(0, 12)}……</code> ·{' '}
          {new Date(attestation.issuedAtIso).toLocaleDateString(isEn ? 'en-US' : 'zh-CN')}
        </p>
      ) : null}
    </section>
  );
}
