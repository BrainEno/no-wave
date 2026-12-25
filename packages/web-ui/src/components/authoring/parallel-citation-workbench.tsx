'use client';

import { useMemo, useState } from 'react';
import {
  auditMarkdownFootnotes,
  auditManuscriptGlossary,
  renumberMarkdownFootnotes,
  type GlossaryEntry,
} from '../../lib/editorial/bilingual-glossary.ts';
import { analyzeLiteraryStylometry } from '../../lib/editorial/stylometry-analyzer.ts';
import {
  formatCitation,
  type CitableWork,
  type CitationStyle,
} from '../../lib/publishing/citation-engine.ts';
import {
  alignParallelParagraphs,
  exportAlignedPairsToTmx,
  splitLiteraryParagraphs,
} from '../../lib/reader-salon/parallel-text-aligner.ts';
import {
  getSalonStudioCopy,
  type SalonLocale,
} from '../../lib/reader-salon/salon-copy.ts';

export type SalonWorkbenchTab = 'parallel' | 'glossary' | 'stylometry' | 'citation';

export interface ParallelCitationWorkbenchProps {
  locale?: SalonLocale;
  initialSourceText: string;
  initialTargetText: string;
  initialGlossary: GlossaryEntry[];
  initialFootnoteDraft: string;
  initialWork: CitableWork;
}

const CITATION_STYLES: CitationStyle[] = [
  'chicago',
  'mla',
  'gbt7714',
  'bibtex',
  'ris',
  'csl-json',
];

const GLOSSARY_CATEGORIES: GlossaryEntry['category'][] = [
  'proper_noun',
  'literary_concept',
  'historical',
  'place',
  'stylistic',
];

export function ParallelCitationWorkbench({
  locale = 'zh',
  initialSourceText,
  initialTargetText,
  initialGlossary,
  initialFootnoteDraft,
  initialWork,
}: ParallelCitationWorkbenchProps) {
  const copy = getSalonStudioCopy(locale);

  const [activeTab, setActiveTab] = useState<SalonWorkbenchTab>('parallel');
  const [sourceText, setSourceText] = useState(initialSourceText);
  const [targetText, setTargetText] = useState(initialTargetText);
  const [ratio, setRatio] = useState(2.8);
  const [tmxPreview, setTmxPreview] = useState<string>('');
  const [tmxCopied, setTmxCopied] = useState(false);

  const [glossary, setGlossary] = useState<GlossaryEntry[]>(initialGlossary);
  const [newZhTerm, setNewZhTerm] = useState('');
  const [newEnTerm, setNewEnTerm] = useState('');
  const [newForbidden, setNewForbidden] = useState('');
  const [newCategory, setNewCategory] = useState<GlossaryEntry['category']>('literary_concept');
  const [footnoteDraft, setFootnoteDraft] = useState(initialFootnoteDraft);

  const [stylometryDraft, setStylometryDraft] = useState(initialSourceText);

  const [citationStyle, setCitationStyle] = useState<CitationStyle>('gbt7714');
  const [work, setWork] = useState<CitableWork>(initialWork);
  const [citationCopied, setCitationCopied] = useState(false);

  const alignment = useMemo(() => {
    const srcParas = splitLiteraryParagraphs(sourceText);
    const tgtParas = splitLiteraryParagraphs(targetText);
    return alignParallelParagraphs(srcParas, tgtParas, ratio);
  }, [sourceText, targetText, ratio]);

  const glossaryViolations = useMemo(
    () => auditManuscriptGlossary(sourceText, targetText, glossary),
    [sourceText, targetText, glossary],
  );

  const footnoteAudit = useMemo(
    () => auditMarkdownFootnotes(footnoteDraft),
    [footnoteDraft],
  );

  const stylometry = useMemo(
    () => analyzeLiteraryStylometry(stylometryDraft),
    [stylometryDraft],
  );

  const formattedCitation = useMemo(
    () => formatCitation(work, citationStyle),
    [work, citationStyle],
  );

  const handleExportTmx = () => {
    const xml = exportAlignedPairsToTmx(alignment, {
      srcLang: 'zh-CN',
      tgtLang: 'en-US',
      creationTool: 'NoWave-ParallelStudio',
    });
    setTmxPreview(xml);
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(xml).then(() => {
        setTmxCopied(true);
        setTimeout(() => setTmxCopied(false), 2000);
      });
    }
  };

  const handleAddGlossaryEntry = () => {
    const zh = newZhTerm.trim();
    const en = newEnTerm.trim();
    if (!zh || !en) return;
    const forbidden = newForbidden
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const entry: GlossaryEntry = {
      id: `term-${Date.now().toString(36)}`,
      zhTerm: zh,
      enTerm: en,
      forbiddenTranslations: forbidden.length > 0 ? forbidden : undefined,
      category: newCategory,
    };
    setGlossary((prev) => [...prev, entry]);
    setNewZhTerm('');
    setNewEnTerm('');
    setNewForbidden('');
  };

  const handleRemoveGlossaryEntry = (id: string) => {
    setGlossary((prev) => prev.filter((item) => item.id !== id));
  };

  const handleRenumberFootnotes = () => {
    const result = renumberMarkdownFootnotes(footnoteDraft);
    setFootnoteDraft(result.markdown);
  };

  const handleCopyCitation = () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(formattedCitation).then(() => {
        setCitationCopied(true);
        setTimeout(() => setCitationCopied(false), 2000);
      });
    }
  };

  const updatePrimaryAuthor = (field: 'familyName' | 'givenName', value: string) => {
    setWork((prev) => {
      const existing = [...prev.contributors];
      const authorIdx = existing.findIndex((c) => c.role === 'author');
      if (authorIdx === -1) {
        existing.unshift({
          familyName: field === 'familyName' ? value : '',
          givenName: field === 'givenName' ? value : undefined,
          role: 'author',
        });
      } else {
        existing[authorIdx] = {
          ...existing[authorIdx],
          [field]: value || undefined,
          displayName: undefined,
        };
      }
      return { ...prev, contributors: existing };
    });
  };

  const updateTranslator = (value: string) => {
    setWork((prev) => {
      const rest = prev.contributors.filter((c) => c.role !== 'translator');
      const trimmed = value.trim();
      if (!trimmed) {
        return { ...prev, contributors: rest };
      }
      return {
        ...prev,
        contributors: [
          ...rest,
          { familyName: trimmed, displayName: trimmed, role: 'translator' },
        ],
      };
    });
  };

  const primaryAuthor = work.contributors.find((c) => c.role === 'author');
  const primaryTranslator = work.contributors.find((c) => c.role === 'translator');

  return (
    <section className="nw-salon" aria-label={copy.title}>
      <header className="nw-salon-head">
        <p className="nw-salon-eyebrow">{copy.eyebrow}</p>
        <h1 className="nw-salon-title">{copy.title}</h1>
        <p className="nw-salon-subtitle">{copy.subtitle}</p>

        <div className="nw-salon-tabs" role="tablist">
          {(['parallel', 'glossary', 'stylometry', 'citation'] as const).map((tabId) => (
            <button
              key={tabId}
              type="button"
              role="tab"
              aria-selected={activeTab === tabId}
              className={
                activeTab === tabId
                  ? 'nw-salon-tab nw-salon-tab--active'
                  : 'nw-salon-tab'
              }
              onClick={() => setActiveTab(tabId)}
            >
              {copy.tabs[tabId]}
            </button>
          ))}
        </div>
      </header>

      {activeTab === 'parallel' ? (
        <div className="nw-salon-panel" role="tabpanel">
          <div className="nw-salon-metrics">
            <article className="nw-salon-metric">
              <span className="nw-salon-metric-label">{copy.parallel.metrics.sourceParagraphs}</span>
              <strong className="nw-salon-metric-value">{alignment.sourceCount}</strong>
            </article>
            <article className="nw-salon-metric">
              <span className="nw-salon-metric-label">{copy.parallel.metrics.targetParagraphs}</span>
              <strong className="nw-salon-metric-value">{alignment.targetCount}</strong>
            </article>
            <article className="nw-salon-metric">
              <span className="nw-salon-metric-label">{copy.parallel.metrics.alignedPairs}</span>
              <strong className="nw-salon-metric-value">{alignment.pairs.length}</strong>
            </article>
            <article className="nw-salon-metric">
              <span className="nw-salon-metric-label">{copy.parallel.metrics.driftWarnings}</span>
              <strong className="nw-salon-metric-value">{alignment.driftCount}</strong>
            </article>
            <article className="nw-salon-metric">
              <span className="nw-salon-metric-label">{copy.parallel.metrics.totalCost}</span>
              <strong className="nw-salon-metric-value">{alignment.totalCost}</strong>
            </article>
          </div>

          <div className="nw-salon-controls">
            <label className="nw-salon-field nw-salon-field--inline">
              <span className="nw-salon-label">{copy.parallel.ratioLabel}</span>
              <input
                type="number"
                step="0.1"
                min="0.5"
                max="6.0"
                className="nw-salon-input nw-salon-input--compact"
                value={ratio}
                onChange={(e) => {
                  const next = Number(e.target.value);
                  if (Number.isFinite(next) && next > 0) setRatio(next);
                }}
              />
              <span className="nw-salon-hint">{copy.parallel.ratioHint}</span>
            </label>

            <button
              type="button"
              className="nw-salon-btn nw-salon-btn--primary"
              onClick={handleExportTmx}
            >
              {tmxCopied ? copy.parallel.tmxCopied : copy.parallel.exportTmxButton}
            </button>
          </div>

          <div className="nw-salon-dual-editor">
            <label className="nw-salon-field">
              <span className="nw-salon-label">{copy.parallel.sourceLabel}</span>
              <textarea
                className="nw-salon-textarea"
                rows={8}
                value={sourceText}
                onChange={(e) => setSourceText(e.target.value)}
              />
            </label>

            <label className="nw-salon-field">
              <span className="nw-salon-label">{copy.parallel.targetLabel}</span>
              <textarea
                className="nw-salon-textarea"
                rows={8}
                value={targetText}
                onChange={(e) => setTargetText(e.target.value)}
              />
            </label>
          </div>

          {alignment.pairs.length === 0 ? (
            <p className="nw-salon-empty">{copy.parallel.emptyState}</p>
          ) : (
            <div className="nw-salon-beads">
              {alignment.pairs.map((pair) => (
                <article
                  key={pair.index}
                  className={
                    pair.driftWarning
                      ? 'nw-salon-bead nw-salon-bead--drift'
                      : 'nw-salon-bead'
                  }
                >
                  <div className="nw-salon-bead-meta">
                    <span className="nw-salon-bead-index">#{pair.index}</span>
                    <span className="nw-salon-pill">{copy.parallel.beadLabels[pair.kind]}</span>
                    {pair.driftWarning ? (
                      <span className="nw-salon-pill nw-salon-pill--warn">
                        {copy.parallel.driftBadge}
                      </span>
                    ) : null}
                  </div>
                  <div className="nw-salon-bead-cols">
                    <div className="nw-salon-bead-col">
                      {pair.sourceParagraphs.map((p, idx) => (
                        <p key={idx} className="nw-salon-para">
                          {p}
                        </p>
                      ))}
                    </div>
                    <div className="nw-salon-bead-col">
                      {pair.targetParagraphs.map((p, idx) => (
                        <p key={idx} className="nw-salon-para">
                          {p}
                        </p>
                      ))}
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}

          {tmxPreview ? (
            <div className="nw-salon-code-box">
              <h2 className="nw-salon-section-title">{copy.parallel.tmxPreviewTitle}</h2>
              <pre className="nw-salon-pre">{tmxPreview}</pre>
            </div>
          ) : null}
        </div>
      ) : null}

      {activeTab === 'glossary' ? (
        <div className="nw-salon-panel" role="tabpanel">
          <div className="nw-salon-split">
            <div className="nw-salon-card">
              <h2 className="nw-salon-section-title">{copy.glossary.heading}</h2>

              <div className="nw-salon-term-list">
                {glossary.map((entry) => (
                  <div key={entry.id} className="nw-salon-term-row">
                    <div className="nw-salon-term-main">
                      <strong>{entry.zhTerm}</strong>
                      <span className="nw-salon-term-arrow">→</span>
                      <span>{entry.enTerm}</span>
                      <span className="nw-salon-pill">
                        {copy.glossary.categories[entry.category]}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="nw-salon-btn nw-salon-btn--ghost"
                      onClick={() => handleRemoveGlossaryEntry(entry.id)}
                    >
                      {copy.glossary.removeTermButton}
                    </button>
                  </div>
                ))}
              </div>

              <h3 className="nw-salon-subsection-title">{copy.glossary.addTermHeading}</h3>
              <div className="nw-salon-form-grid">
                <label className="nw-salon-field">
                  <span className="nw-salon-label">{copy.glossary.zhTermLabel}</span>
                  <input
                    type="text"
                    className="nw-salon-input"
                    value={newZhTerm}
                    onChange={(e) => setNewZhTerm(e.target.value)}
                  />
                </label>
                <label className="nw-salon-field">
                  <span className="nw-salon-label">{copy.glossary.enTermLabel}</span>
                  <input
                    type="text"
                    className="nw-salon-input"
                    value={newEnTerm}
                    onChange={(e) => setNewEnTerm(e.target.value)}
                  />
                </label>
                <label className="nw-salon-field">
                  <span className="nw-salon-label">{copy.glossary.forbiddenLabel}</span>
                  <input
                    type="text"
                    className="nw-salon-input"
                    value={newForbidden}
                    onChange={(e) => setNewForbidden(e.target.value)}
                  />
                </label>
                <label className="nw-salon-field">
                  <span className="nw-salon-label">{copy.glossary.categoryLabel}</span>
                  <select
                    className="nw-salon-input"
                    value={newCategory}
                    onChange={(e) =>
                      setNewCategory(e.target.value as GlossaryEntry['category'])
                    }
                  >
                    {GLOSSARY_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {copy.glossary.categories[cat]}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <button
                type="button"
                className="nw-salon-btn nw-salon-btn--primary"
                onClick={handleAddGlossaryEntry}
              >
                {copy.glossary.addTermButton}
              </button>

              <h3 className="nw-salon-subsection-title">{copy.glossary.violationsHeading}</h3>
              {glossaryViolations.length === 0 ? (
                <p className="nw-salon-ok">{copy.glossary.noViolations}</p>
              ) : (
                <ul className="nw-salon-violations">
                  {glossaryViolations.map((v, idx) => (
                    <li key={`${v.entryId}-${idx}`} className="nw-salon-violation-item">
                      {v.message}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="nw-salon-card">
              <h2 className="nw-salon-section-title">{copy.glossary.footnoteHeading}</h2>
              <label className="nw-salon-field">
                <span className="nw-salon-label">{copy.glossary.footnoteTextareaLabel}</span>
                <textarea
                  className="nw-salon-textarea"
                  rows={10}
                  value={footnoteDraft}
                  onChange={(e) => setFootnoteDraft(e.target.value)}
                />
              </label>

              <div className="nw-salon-controls">
                <span
                  className={
                    footnoteAudit.valid ? 'nw-salon-ok' : 'nw-salon-warn-text'
                  }
                >
                  {footnoteAudit.valid
                    ? copy.glossary.footnoteValid
                    : copy.glossary.footnoteInvalid}
                </span>
                <button
                  type="button"
                  className="nw-salon-btn nw-salon-btn--primary"
                  onClick={handleRenumberFootnotes}
                >
                  {copy.glossary.renumberButton}
                </button>
              </div>

              <dl className="nw-salon-dl">
                <dt>{copy.glossary.missingDefsLabel}</dt>
                <dd>{footnoteAudit.missingDefinitions.join(', ') || '0'}</dd>
                <dt>{copy.glossary.unusedDefsLabel}</dt>
                <dd>{footnoteAudit.unusedDefinitions.join(', ') || '0'}</dd>
                <dt>{copy.glossary.duplicateDefsLabel}</dt>
                <dd>{footnoteAudit.duplicateDefinitions.join(', ') || '0'}</dd>
              </dl>
            </div>
          </div>
        </div>
      ) : null}

      {activeTab === 'stylometry' ? (
        <div className="nw-salon-panel" role="tabpanel">
          <h2 className="nw-salon-section-title">{copy.stylometry.heading}</h2>

          <label className="nw-salon-field">
            <span className="nw-salon-label">{copy.stylometry.manuscriptLabel}</span>
            <textarea
              className="nw-salon-textarea"
              rows={8}
              value={stylometryDraft}
              onChange={(e) => setStylometryDraft(e.target.value)}
            />
          </label>

          <div className="nw-salon-cadence-banner">
            <span className="nw-salon-metric-label">
              {copy.stylometry.cadenceProfileLabel}
            </span>
            <strong className="nw-salon-cadence-value">
              {copy.stylometry.cadenceProfiles[stylometry.cadenceProfile]}
            </strong>
          </div>

          <div className="nw-salon-metrics">
            <article className="nw-salon-metric">
              <span className="nw-salon-metric-label">{copy.stylometry.metrics.effectiveUnits}</span>
              <strong className="nw-salon-metric-value">{stylometry.effectiveUnits}</strong>
            </article>
            <article className="nw-salon-metric">
              <span className="nw-salon-metric-label">{copy.stylometry.metrics.cjkShare}</span>
              <strong className="nw-salon-metric-value">
                {`${Math.round(stylometry.cjkShare * 100)}%`}
              </strong>
            </article>
            <article className="nw-salon-metric">
              <span className="nw-salon-metric-label">{copy.stylometry.metrics.sentences}</span>
              <strong className="nw-salon-metric-value">{stylometry.sentenceCount}</strong>
            </article>
            <article className="nw-salon-metric">
              <span className="nw-salon-metric-label">{copy.stylometry.metrics.meanLength}</span>
              <strong className="nw-salon-metric-value">{stylometry.sentenceLengthMean}</strong>
            </article>
            <article className="nw-salon-metric">
              <span className="nw-salon-metric-label">{copy.stylometry.metrics.medianLength}</span>
              <strong className="nw-salon-metric-value">{stylometry.sentenceLengthMedian}</strong>
            </article>
            <article className="nw-salon-metric">
              <span className="nw-salon-metric-label">{copy.stylometry.metrics.p90Length}</span>
              <strong className="nw-salon-metric-value">{stylometry.sentenceLengthP90}</strong>
            </article>
            <article className="nw-salon-metric">
              <span className="nw-salon-metric-label">{copy.stylometry.metrics.burstiness}</span>
              <strong className="nw-salon-metric-value">{stylometry.cadenceBurstiness}</strong>
            </article>
            <article className="nw-salon-metric">
              <span className="nw-salon-metric-label">{copy.stylometry.metrics.mattr}</span>
              <strong className="nw-salon-metric-value">{stylometry.lexicalDiversityMattr}</strong>
            </article>
            <article className="nw-salon-metric">
              <span className="nw-salon-metric-label">{copy.stylometry.metrics.dialogueRatio}</span>
              <strong className="nw-salon-metric-value">
                {`${Math.round(stylometry.dialogueRatio * 100)}%`}
              </strong>
            </article>
            <article className="nw-salon-metric">
              <span className="nw-salon-metric-label">{copy.stylometry.metrics.readingMinutes}</span>
              <strong className="nw-salon-metric-value">
                {`${stylometry.estimatedReadingMinutes} ${copy.stylometry.minutesSuffix}`}
              </strong>
            </article>
          </div>
        </div>
      ) : null}

      {activeTab === 'citation' ? (
        <div className="nw-salon-panel" role="tabpanel">
          <h2 className="nw-salon-section-title">{copy.citation.heading}</h2>

          <div className="nw-salon-style-pills" role="group" aria-label={copy.citation.styleLabel}>
            {CITATION_STYLES.map((style) => (
              <button
                key={style}
                type="button"
                className={
                  citationStyle === style
                    ? 'nw-salon-tab nw-salon-tab--active'
                    : 'nw-salon-tab'
                }
                onClick={() => setCitationStyle(style)}
              >
                {copy.citation.styles[style]}
              </button>
            ))}
          </div>

          <div className="nw-salon-form-grid">
            <label className="nw-salon-field">
              <span className="nw-salon-label">{copy.citation.titleLabel}</span>
              <input
                type="text"
                className="nw-salon-input"
                value={work.title}
                onChange={(e) => setWork((prev) => ({ ...prev, title: e.target.value }))}
              />
            </label>
            <label className="nw-salon-field">
              <span className="nw-salon-label">{copy.citation.subtitleLabel}</span>
              <input
                type="text"
                className="nw-salon-input"
                value={work.subtitle ?? ''}
                onChange={(e) =>
                  setWork((prev) => ({
                    ...prev,
                    subtitle: e.target.value || undefined,
                  }))
                }
              />
            </label>
            <label className="nw-salon-field">
              <span className="nw-salon-label">{copy.citation.containerLabel}</span>
              <input
                type="text"
                className="nw-salon-input"
                value={work.containerTitle}
                onChange={(e) =>
                  setWork((prev) => ({ ...prev, containerTitle: e.target.value }))
                }
              />
            </label>
            <label className="nw-salon-field">
              <span className="nw-salon-label">{copy.citation.authorFamilyLabel}</span>
              <input
                type="text"
                className="nw-salon-input"
                value={primaryAuthor?.displayName ?? primaryAuthor?.familyName ?? ''}
                onChange={(e) => updatePrimaryAuthor('familyName', e.target.value)}
              />
            </label>
            <label className="nw-salon-field">
              <span className="nw-salon-label">{copy.citation.authorGivenLabel}</span>
              <input
                type="text"
                className="nw-salon-input"
                value={primaryAuthor?.givenName ?? ''}
                onChange={(e) => updatePrimaryAuthor('givenName', e.target.value)}
              />
            </label>
            <label className="nw-salon-field">
              <span className="nw-salon-label">{copy.citation.translatorLabel}</span>
              <input
                type="text"
                className="nw-salon-input"
                value={primaryTranslator?.displayName ?? primaryTranslator?.familyName ?? ''}
                onChange={(e) => updateTranslator(e.target.value)}
              />
            </label>
            <label className="nw-salon-field">
              <span className="nw-salon-label">{copy.citation.dateLabel}</span>
              <input
                type="text"
                className="nw-salon-input"
                value={work.publishedDate}
                onChange={(e) =>
                  setWork((prev) => ({ ...prev, publishedDate: e.target.value }))
                }
              />
            </label>
            <label className="nw-salon-field">
              <span className="nw-salon-label">{copy.citation.volumeLabel}</span>
              <input
                type="text"
                className="nw-salon-input"
                value={work.volume ?? ''}
                onChange={(e) =>
                  setWork((prev) => ({ ...prev, volume: e.target.value || undefined }))
                }
              />
            </label>
            <label className="nw-salon-field">
              <span className="nw-salon-label">{copy.citation.issueLabel}</span>
              <input
                type="text"
                className="nw-salon-input"
                value={work.issue ?? ''}
                onChange={(e) =>
                  setWork((prev) => ({ ...prev, issue: e.target.value || undefined }))
                }
              />
            </label>
            <label className="nw-salon-field">
              <span className="nw-salon-label">{copy.citation.pagesLabel}</span>
              <input
                type="text"
                className="nw-salon-input"
                value={work.pages ?? ''}
                onChange={(e) =>
                  setWork((prev) => ({ ...prev, pages: e.target.value || undefined }))
                }
              />
            </label>
            <label className="nw-salon-field">
              <span className="nw-salon-label">{copy.citation.doiLabel}</span>
              <input
                type="text"
                className="nw-salon-input"
                value={work.doi ?? ''}
                onChange={(e) =>
                  setWork((prev) => ({ ...prev, doi: e.target.value || undefined }))
                }
              />
            </label>
            <label className="nw-salon-field">
              <span className="nw-salon-label">{copy.citation.urlLabel}</span>
              <input
                type="text"
                className="nw-salon-input"
                value={work.url ?? ''}
                onChange={(e) =>
                  setWork((prev) => ({ ...prev, url: e.target.value || undefined }))
                }
              />
            </label>
          </div>

          <div className="nw-salon-code-box">
            <div className="nw-salon-controls">
              <h3 className="nw-salon-subsection-title">{copy.citation.previewHeading}</h3>
              <button
                type="button"
                className="nw-salon-btn nw-salon-btn--primary"
                onClick={handleCopyCitation}
              >
                {citationCopied ? copy.citation.copiedLabel : copy.citation.copyButton}
              </button>
            </div>
            <pre className="nw-salon-pre">{formattedCitation}</pre>
          </div>
        </div>
      ) : null}
    </section>
  );
}
