import { Fragment } from 'react';
import { COLOPHON_COPY, PROOF_PREVIEW_COPY } from '@/lib/creator-desk-copy.ts';
import {
  licenseLabel,
  originalityLabel,
  type CreatorRightsDraft,
} from '@/lib/creator-rights.ts';
import type { ProofBlock, ProofInlineRun } from '@/lib/writing-outline.ts';
import type { Locale } from '@/lib/content.ts';

export interface ManuscriptProofPreviewProps {
  readonly title: string;
  readonly summary: string;
  readonly authorDisplayName: string;
  readonly workTypeLabel: string;
  readonly isPoetry: boolean;
  readonly proseIndent: boolean;
  readonly locale: Locale;
  readonly status: 'draft' | 'published' | null;
  readonly words: number;
  readonly readingMinutes: number;
  readonly blocks: readonly ProofBlock[];
  readonly rightsDraft: CreatorRightsDraft;
  readonly onClose: () => void;
}

function renderInlineRuns(runs: readonly ProofInlineRun[]) {
  return runs.map((run, idx) => {
    if (run.text === '\n') {
      return <br key={idx} />;
    }
    let content: React.ReactNode = run.text;
    if (run.code) content = <code>{content}</code>;
    if (run.bold) content = <strong>{content}</strong>;
    if (run.italic) content = <em>{content}</em>;
    if (run.underline) content = <u>{content}</u>;
    if (run.strikethrough) content = <s>{content}</s>;
    if (run.href) {
      content = (
        <a href={run.href} target="_blank" rel="noopener noreferrer">
          {content}
        </a>
      );
    }
    return <Fragment key={idx}>{content}</Fragment>;
  });
}

/**
 * Live book-style Reading Proof Preview ("成稿清样预览") rendered inside the
 * Writer's Desk so authors can experience their manuscript as a finished printed
 * page — including typography, stanza rhythm, and book-style copyright colophon
 * — before publishing.
 */
export function ManuscriptProofPreview({
  title,
  summary,
  authorDisplayName,
  workTypeLabel,
  isPoetry,
  proseIndent,
  locale,
  status,
  words,
  readingMinutes,
  blocks,
  rightsDraft,
  onClose,
}: ManuscriptProofPreviewProps) {
  const isEn = locale === 'en';
  const displayAuthor = authorDisplayName.trim() || PROOF_PREVIEW_COPY.anonymousAuthor;
  const origText = originalityLabel(rightsDraft.originalityKind, locale);
  const licText = licenseLabel(rightsDraft.licenseCode, locale);

  return (
    <section
      className="nw-proof-sheet"
      aria-label={PROOF_PREVIEW_COPY.ariaSection}
    >
      <div className="nw-proof-banner">
        <div>
          <span className="nw-proof-kicker">{PROOF_PREVIEW_COPY.kicker}</span>
          <p className="nw-m">{PROOF_PREVIEW_COPY.subtitle}</p>
        </div>
        <button type="button" className="nw-btn" onClick={onClose}>
          {PROOF_PREVIEW_COPY.backToWriting}
        </button>
      </div>

      <article
        className="nw-proof-article"
        data-form={isPoetry ? 'poem' : 'prose'}
        data-indent={!isPoetry && proseIndent ? 'true' : undefined}
      >
        <header className="nw-proof-header">
          <p className="nw-proof-meta-line">
            <span>{workTypeLabel}</span>
            <span>·</span>
            <span>{status === 'published' ? PROOF_PREVIEW_COPY.publishedBadge : PROOF_PREVIEW_COPY.draftBadge}</span>
            <span>·</span>
            <span>
              {words.toLocaleString()} 字
              {readingMinutes > 0 ? ` · 约 ${readingMinutes} 分钟阅读` : ''}
            </span>
          </p>
          <h1 className="nw-proof-title">{title.trim() || PROOF_PREVIEW_COPY.untitled}</h1>
          <p className="nw-proof-byline">{displayAuthor}</p>
          {summary.trim() ? <p className="nw-proof-standfirst">{summary.trim()}</p> : null}
        </header>

        <div className="nw-proof-body">
          {blocks.length === 0 ? (
            <p className="nw-m nw-proof-empty">{PROOF_PREVIEW_COPY.emptyBody}</p>
          ) : (
            blocks.map((block, index) => {
              switch (block.kind) {
                case 'heading': {
                  if (block.level === 2) return <h2 key={index}>{renderInlineRuns(block.runs)}</h2>;
                  if (block.level === 3) return <h3 key={index}>{renderInlineRuns(block.runs)}</h3>;
                  return <h4 key={index}>{renderInlineRuns(block.runs)}</h4>;
                }
                case 'paragraph':
                  return (
                    <p key={index} className="nw-proof-paragraph">
                      {renderInlineRuns(block.runs)}
                    </p>
                  );
                case 'quote':
                  return <blockquote key={index}>{renderInlineRuns(block.runs)}</blockquote>;
                case 'list': {
                  const Tag = block.ordered ? 'ol' : 'ul';
                  return (
                    <Tag key={index}>
                      {block.items.map((itemRuns, itemIdx) => (
                        <li key={itemIdx}>{renderInlineRuns(itemRuns)}</li>
                      ))}
                    </Tag>
                  );
                }
                case 'code':
                  return (
                    <pre key={index}>
                      <code>{block.text}</code>
                    </pre>
                  );
                case 'image':
                  return (
                    <figure key={index} className="nw-proof-figure">
                      <img src={block.src} alt={block.alt} />
                      {block.caption ? <figcaption>{block.caption}</figcaption> : null}
                    </figure>
                  );
              }
            })
          )}
        </div>

        <footer className="nw-rights-colophon nw-proof-colophon">
          <div className="nw-rights-colophon-head">
            <span className="nw-rights-colophon-badge">{origText}</span>
            <span className="nw-m">
              {isEn
                ? COLOPHON_COPY.copyrightEn(displayAuthor, licText)
                : COLOPHON_COPY.copyrightZh(displayAuthor, licText)}
            </span>
          </div>
          <p className="nw-m nw-rights-colophon-rules">
            {rightsDraft.allowReprint
              ? isEn
                ? COLOPHON_COPY.reprintAllowedEn
                : COLOPHON_COPY.reprintAllowedZh
              : isEn
                ? COLOPHON_COPY.reprintDeniedEn
                : COLOPHON_COPY.reprintDeniedZh}
            {!rightsDraft.allowAiTraining
              ? isEn
                ? COLOPHON_COPY.aiOptOutEn
                : COLOPHON_COPY.aiOptOutZh
              : ''}
          </p>
          {rightsDraft.firstPublishedNote ? (
            <p className="nw-m">{rightsDraft.firstPublishedNote}</p>
          ) : null}
          {rightsDraft.sourceAttribution ? (
            <p className="nw-m">{rightsDraft.sourceAttribution}</p>
          ) : null}
          {rightsDraft.rightsStatement ? (
            <p className="nw-m">{rightsDraft.rightsStatement}</p>
          ) : null}
          <p className="nw-m nw-proof-colophon-hint">{PROOF_PREVIEW_COPY.colophonDraftHint}</p>
        </footer>
      </article>
    </section>
  );
}
